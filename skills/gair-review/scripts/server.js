// The room's page, and the listener that copies the user's words into the room.
// - Binds to 127.0.0.1 only, rejects any other Host or Origin, and answers only requests that carry the key.
// - Copies the user's own messages and pictures from the lead's transcript, without going through a model.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const L = require('./lib.js');

const key = L.key(), home = crypto.createHash('sha1').update(L.HOME).digest('hex'), started = Date.now(), base = L.settings().port;
const serverFile = path.join(L.HOME, 'server.json');
const live = new Map(); // room id -> { reader, clients, tail, who }
let port = 0, lastOpen = Date.now();

function note(m) {
  try {
    const f = path.join(L.HOME, 'server.log');
    if (fs.existsSync(f) && fs.statSync(f).size > 200e3) fs.truncateSync(f);
    fs.appendFileSync(f, new Date().toISOString() + ' ' + m + '\n');
  } catch {}
}
function slot(id) {
  if (!live.has(id)) { const reader = new L.Reader(L.room(id).log); reader.read(); live.set(id, { reader, clients: new Set(), tail: null, who: '' }); }
  return live.get(id);
}
const view = r => ({ id: r.id, name: r.name, open: r.open, close: r.close, roles: r.roles.map(o => o.name) });
const send = (res, ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);

// ---- Listening to the lead's conversation -----------------------------------
function listen(r, s, cur) {
  const bind = L.readJson(path.join(r.state, 'bind.json'), null);
  if (!bind || bind.m !== cur.m || !bind.file) { s.tail = null; return; }
  const key = [bind.m, bind.file, bind.offset].join('|');
  if (!s.tail || s.tail.key !== key) s.tail = { key, file: bind.file, pos: bind.offset, rest: Buffer.alloc(0), queue: [], tries: 0 };
  const t = s.tail;
  let size; try { size = fs.statSync(t.file).size; } catch { return; }
  if (size > t.pos) {
    const b = Buffer.alloc(Math.min(size - t.pos, 64e6)), fd = fs.openSync(t.file, 'r');
    let n = 0; try { n = fs.readSync(fd, b, 0, b.length, t.pos); } finally { fs.closeSync(fd); }
    t.pos += n;
    const { lines, rest } = L.splitLines(Buffer.concat([t.rest, b.subarray(0, n)]));
    t.rest = rest;
    for (const line of lines) { const h = L.humanMessage(line); if (h) t.queue.push(h); }
  }
  // If saving is briefly blocked, keep the message and try again on the next tick (src prevents duplicates).
  while (t.queue.length) {
    const h = t.queue[0];
    try {
      if (!h.photos.length && L.isPhrase(h.text, r.close)) { L.closeRoom(r, L.OWNER, h.text, h.src); t.queue = []; return; }
      if (h.photos.length || !L.isPhrase(h.text, r.open)) L.addSay(r, { ...h, via: 'chat' });
    } catch (e) { if (!(e instanceof L.Refused) && ++t.tries < 50) throw e; }
    t.queue.shift(); t.tries = 0;
  }
}

function tick() {
  for (const r of L.listRooms()) {
    try {
      const s = slot(r.id);
      let fresh = s.reader.read();
      const cur = L.meeting(s.reader.posts);
      if (cur.open) {
        lastOpen = Date.now();
        listen(r, s, cur);
        const last = s.reader.posts[s.reader.posts.length - 1];
        if (Date.now() - Math.max(Date.parse(last.at), started) > r.idleCloseHours * 3600e3) L.closeRoom(r, L.AUTO, `Closed after ${r.idleCloseHours} hours without messages.`);
        fresh = fresh.concat(s.reader.read());
      }
      if (fresh.length) for (const c of s.clients) send(c, { posts: fresh });
      const who = JSON.stringify(cur.open ? L.present(r) : []);
      if (who !== s.who) { s.who = who; for (const c of s.clients) send(c, { who: JSON.parse(who) }); }
    } catch (e) { note(r.id + ': ' + e.message); }
  }
  if (Date.now() - lastOpen > 30 * 60e3 && Date.now() - started > 60e3) { try { fs.rmSync(path.join(L.HOME, 'key')); } catch {} process.exit(0); } // nobody needs it. A page left open must not hand its key to whatever takes this port next
}

// ---- Page --------------------------------------------------------------------
const CSP = "default-src 'none'; connect-src 'self'; img-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
function body(req, max) {
  return new Promise((ok, no) => {
    let a = [], n = 0;
    // Read a request that is too large to the end, so that the page gets the answer instead of a broken connection.
    req.on('data', d => { n += d.length; if (n <= max) a.push(d); else { a = []; if (n > 8 * max) req.destroy(); } })
      .on('end', () => n > max ? no(new L.Refused('The pictures are too large. Keep them under 30 MB together.')) : ok(Buffer.concat(a))).on('error', no);
  });
}
function allowed(req) {
  const hosts = [`localhost:${port}`, `127.0.0.1:${port}`], { host, origin } = req.headers;
  // Another website may link to the page, but not load anything else from it.
  if (req.headers['sec-fetch-site'] === 'cross-site' && req.url.split('?')[0] !== '/') return false;
  return hosts.includes(host) && (!origin || origin === 'http://' + host);
}
const server = http.createServer(async (req, res) => {
  const reply = (code, v, type = 'application/json; charset=utf-8', h = {}) => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin', ...h });
    res.end(typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v));
  };
  try {
    if (!allowed(req)) return reply(403, { error: 'Not allowed.' });
    const url = new URL(req.url, 'http://' + req.headers.host), seg = url.pathname.split('/').filter(Boolean);
    if (req.method === 'GET' && !seg.length) {
      return reply(200, fs.readFileSync(path.join(__dirname, 'page.html')), 'text/html; charset=utf-8', { 'Content-Security-Policy': CSP });
    }
    if (req.method === 'GET' && seg[0] === 'ping') return reply(200, { app: L.APP, home, code: L.CODE });
    if ((req.headers['x-room-key'] || url.searchParams.get('k')) !== key) return reply(403, { error: 'Open the address that Claude gave you. It contains the key to this page.' });
    if (req.method === 'GET' && seg[0] === 'rooms') return reply(200, L.listRooms().map(view));
    if (req.method === 'GET' && seg[0] === 'photo' && seg.length === 3) {
      const r = L.room(seg[1]), m = /^\d+-\d+-\d+\.(png|jpg|webp|gif)$/.exec(seg[2]), f = m && path.join(r.photos, seg[2]);
      if (!f || !fs.existsSync(f)) return reply(404, { error: 'No such picture.' });
      return reply(200, fs.readFileSync(f), L.MIME[m[1]]);
    }
    if (req.method === 'GET' && seg[0] === 'events' && seg.length === 2) {
      const r = L.room(seg[1]), s = slot(r.id);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' });
      send(res, { room: view(r), all: s.reader.posts, who: JSON.parse(s.who || '[]') });
      s.clients.add(res); req.on('close', () => s.clients.delete(res));
      return;
    }
    if (req.method === 'POST' && seg[0] === 'say' && seg.length === 2) {
      const r = L.room(seg[1]), v = JSON.parse((await body(req, 45e6)).toString('utf8'));
      const photos = (v.photos || []).map(p => ({ type: p.type, data: Buffer.from(p.data, 'base64') }));
      const text = String(v.text || '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
      if (!photos.length && L.isPhrase(text, r.close)) { L.closeRoom(r, L.OWNER, text); return reply(200, { closed: true }); }
      return reply(200, L.addSay(r, { text, photos, via: 'page' }));
    }
    reply(404, { error: 'Not found.' });
  } catch (e) {
    if (!res.headersSent) reply(e instanceof L.Refused ? 409 : 500, { error: e instanceof L.Refused ? e.message : 'Something went wrong. See server.log.' });
    if (!(e instanceof L.Refused)) note(req.url.split('?')[0] + ' ' + e.message);
  }
});

const ping = p => new Promise(ok => {
  http.get({ host: '127.0.0.1', port: p, path: '/ping', headers: { host: 'localhost:' + p }, timeout: 1500 }, q => { let s = ''; q.on('data', d => s += d).on('end', () => { try { ok(JSON.parse(s)); } catch { ok(null); } }); })
    .on('error', () => ok(null)).on('timeout', function () { this.destroy(); ok(null); });
});
function beat() {
  const s = L.readJson(serverFile, null);
  if (s && s.pid !== process.pid && s.started > started && Date.now() - s.beat < 9000) process.exit(0); // a newer server took over
  try { L.writeJson(serverFile, { pid: process.pid, port, code: L.CODE, started, beat: Date.now() }); } catch {}
}
process.on('uncaughtException', e => note('error: ' + (e.stack || e)));
(async () => {
  for (port = base; port < base + 10; port++) {
    if (await new Promise(d => { server.once('error', () => d(false)); server.listen(port, '127.0.0.1', () => d(true)); })) break;
    const other = await ping(port);
    if (other && other.app === L.APP && other.home === home && other.code === L.CODE) process.exit(0); // already running
  }
  if (!server.listening) { note(`No free port between ${base} and ${base + 9}.`); process.exit(1); }
  beat(); setInterval(beat, 3000); setInterval(tick, 200); tick();
  setInterval(() => { for (const s of live.values()) for (const c of s.clients) c.write(': \n\n'); }, 20000);
})();
