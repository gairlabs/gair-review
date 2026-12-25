// Shared parts of the review room: settings, the post log (one JSON post per line), locking, transcript reading.
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');

// Data lives outside the skill folder so that updating the plugin never touches it.
const HOME = process.env.GAIR_REVIEW_HOME || path.join(os.homedir(), '.gair-review');
const ROOMS = path.join(HOME, 'rooms');
const APP = 'gair-review';
const OWNER = 'User', AUTO = 'auto';
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
// Changes whenever the code changes, so an updated skill replaces a page server that is still running the old code.
const CODE = crypto.createHash('sha1').update(['lib.js', 'server.js', 'page.html'].map(f => fs.readFileSync(path.join(__dirname, f))).join('\n')).digest('hex').slice(0, 12);

class Refused extends Error {}

const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return d; } };
function writeJson(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(v, null, 1));
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, f); return; }
    catch (e) { if (i > 40) { try { fs.unlinkSync(tmp); } catch {} throw e; } sleepSync(10); } // Windows: the file is briefly in use
  }
}

const settings = () => ({ port: 47610, ...readJson(path.join(HOME, 'config.json'), {}) });
const validId = id => /^[a-z0-9][a-z0-9-]{0,29}$/.test(id || '');

function room(id) {
  if (!validId(id)) throw new Refused(`Bad room id: ${id} (lowercase letters, digits and - only)`);
  const dir = path.join(ROOMS, id), cfg = readJson(path.join(dir, 'room.json'), null);
  if (!cfg) throw new Refused(`No such room: ${id}`);
  return {
    maxReplies: 2, replyMax: 400, settleSec: 6, digestMaxSec: 20, idleCloseHours: 3, ...cfg,
    id, dir, log: path.join(dir, 'log.jsonl'), photos: path.join(dir, 'photos'), state: path.join(dir, 'state'),
  };
}
function listRooms() {
  let ids = [];
  try { ids = fs.readdirSync(ROOMS); } catch {}
  return ids.filter(validId).map(id => { try { return room(id); } catch { return null; } }).filter(Boolean);
}

// ---- Reading posts ---------------------------------------------------------
function splitLines(buf) {
  const lines = []; let from = 0, i;
  while ((i = buf.indexOf(10, from)) >= 0) { if (i > from) lines.push(buf.subarray(from, i)); from = i + 1; }
  return { lines, rest: Buffer.from(buf.subarray(from)) };
}
class Reader {
  constructor(file) { this.file = file; this.pos = 0; this.rest = Buffer.alloc(0); this.posts = []; }
  read() {
    let size = 0;
    try { size = fs.statSync(this.file).size; } catch { return []; }
    if (size <= this.pos) return [];
    const b = Buffer.alloc(size - this.pos), fd = fs.openSync(this.file, 'r');
    let n = 0;
    try { n = fs.readSync(fd, b, 0, b.length, this.pos); } finally { fs.closeSync(fd); }
    this.pos += n;
    const { lines, rest } = splitLines(Buffer.concat([this.rest, b.subarray(0, n)]));
    this.rest = rest;
    const fresh = [];
    for (const l of lines) { try { fresh.push(JSON.parse(l.toString('utf8'))); } catch {} }
    this.posts.push(...fresh);
    return fresh;
  }
}
function readAll(r) { const x = new Reader(r.log); x.read(); return x.posts; }

// Posts of the current (or last) meeting only
function meeting(posts) {
  let i = posts.length - 1;
  while (i >= 0 && posts[i].kind !== 'open') i--;
  if (i < 0) return { m: 0, open: false, posts: [] };
  const own = posts.slice(i);
  return { m: own[0].m, open: !own.some(p => p.kind === 'close'), openSeq: own[0].seq, posts: own };
}

// ---- Writing posts (one process at a time) ---------------------------------
function withLock(r, fn) {
  fs.mkdirSync(r.state, { recursive: true });
  const lock = path.join(r.state, 'lock'), until = Date.now() + 10000;
  let fd;
  for (;;) {
    try { fd = fs.openSync(lock, 'wx'); break; }
    catch (e) {
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 8000) { // left behind by a process that died
          const dead = lock + '.' + process.pid; fs.renameSync(lock, dead); fs.unlinkSync(dead);
        }
      } catch {}
      if (Date.now() > until) throw new Error('The room is busy saving other posts. Run the command again.');
      sleepSync(5 + Math.random() * 20);
    }
  }
  try { return fn(); }
  finally {
    fs.closeSync(fd);
    for (let i = 0; i < 40; i++) { try { fs.unlinkSync(lock); break; } catch { sleepSync(5); } }
  }
}
function put(r, posts, p) {
  const last = posts[posts.length - 1];
  const post = { seq: (last ? last.seq : 0) + 1, at: new Date().toISOString(), ...p };
  fs.appendFileSync(r.log, JSON.stringify(post) + '\n');
  return post;
}

function openRoom(r, by) {
  return withLock(r, () => {
    const posts = readAll(r), cur = meeting(posts);
    if (cur.open) return { post: cur.posts[0], already: true };
    return { post: put(r, posts, { kind: 'open', m: cur.m + 1, by }), already: false };
  });
}
function closeRoom(r, by, text, src) {
  return withLock(r, () => {
    const posts = readAll(r), cur = meeting(posts);
    if (!cur.open) return null;
    return put(r, posts, { kind: 'close', m: cur.m, by, ...(text ? { text } : {}), ...(src ? { src } : {}) });
  });
}
// Something the user said. Text and pictures are stored exactly as received.
function addSay(r, { text, photos = [], via, src }) {
  if (!String(text || '').trim() && !photos.length) throw new Refused('Empty message.');
  return withLock(r, () => {
    const posts = readAll(r), cur = meeting(posts);
    if (!cur.open) throw new Refused('The room is closed.');
    if (src && cur.posts.some(p => p.src === src)) return null;
    const n = cur.posts.filter(p => p.kind === 'say').length + 1, files = [];
    photos.forEach((ph, i) => {
      const ext = EXT[ph.type];
      if (!ext) throw new Refused(`Unsupported picture type: ${ph.type}`);
      fs.mkdirSync(r.photos, { recursive: true });
      const name = `${cur.m}-${n}-${i + 1}.${ext}`;
      fs.writeFileSync(path.join(r.photos, name), ph.data);
      files.push(name);
    });
    return put(r, posts, { kind: 'say', m: cur.m, n, by: OWNER, text: text || '', ...(files.length ? { photos: files } : {}), via, ...(src ? { src } : {}) });
  });
}

// One message, one answer: the first role to answer owns the message. Exceptions: the lead,
// a role the user addressed ("Design, ..." or "@Design"), and messages to everyone.
const toAll = t => /\b(everyone|everybody|all of you|each of you|you all|whole team)\b/i.test(t || '');
function addressed(text, role) {
  const name = role.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])(@${name}(?![\\p{L}\\p{N}])|${name}\\s*[,:])`, 'iu').test(text || '');
}
function ownerOf(r, posts, say, role) {
  if (role === r.host || toAll(say.text) || addressed(say.text, role)) return null;
  const p = posts.find(x => x.kind === 'reply' && x.to === say.n && x.by !== r.host && !x.fix);
  return p && p.by !== role ? p.by : null;
}
function addReply(r, role, to, text, fix) {
  text = String(text || '').replace(/\r/g, '').trim();
  if (!text) throw new Refused('Empty answer.');
  if (text.length > r.replyMax) throw new Refused(`That is ${text.length} characters. Shorten it to ${r.replyMax} and post again.`);
  return withLock(r, () => {
    const posts = readAll(r), cur = meeting(posts);
    if (!cur.open) throw new Refused('The room is closed. The answer was not posted.');
    const says = cur.posts.filter(p => p.kind === 'say');
    if (!says.length) throw new Refused('The user has not said anything yet.');
    if (to == null) to = says[says.length - 1].n;
    const say = says.find(p => p.n === to);
    if (!say) throw new Refused(`No message number ${to}.`);
    const owner = ownerOf(r, cur.posts, say, role);
    if (owner && !fix) throw new Refused(`${owner} already answered message ${to}. Post again with --fix only if that answer is factually wrong. Otherwise stop here.`);
    const used = cur.posts.filter(p => p.kind === 'reply' && p.by === role && p.to === to).length;
    if (used >= r.maxReplies) throw new Refused(`You already answered message ${to} ${used} times. No more answers.`);
    return { ...put(r, posts, { kind: 'reply', m: cur.m, by: role, to, text, ...(owner ? { fix: true } : {}) }), used: used + 1 };
  });
}

// ---- Picking the user's own messages out of the lead's transcript -----------
const REMINDER = /<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder\b[^>]*>\s*/g;
function humanMessage(line) {
  if (line.indexOf('"kind":"human"') < 0) return null; // cheap check first: some lines are huge
  let j; try { j = JSON.parse(line.toString('utf8')); } catch { return null; }
  if (j.isSidechain) return null;
  let content, src;
  if (j.type === 'user' && !j.isMeta && j.origin && j.origin.kind === 'human' && j.message) { content = j.message.content; src = j.uuid; }
  else if (j.type === 'attachment' && j.attachment && j.attachment.type === 'queued_command' && j.attachment.origin && j.attachment.origin.kind === 'human') { content = j.attachment.prompt; src = j.attachment.source_uuid || j.uuid; }
  else return null;
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
  const texts = [], photos = [];
  for (const b of blocks) {
    if (b.type === 'text') { const t = String(b.text || '').replace(REMINDER, ''); if (t.trim()) texts.push(t); }
    else if (b.type === 'image' && b.source && b.source.type === 'base64' && EXT[b.source.media_type]) photos.push({ type: b.source.media_type, data: Buffer.from(b.source.data, 'base64') });
  }
  const text = texts.join('\n').replace(/^\s*\n|\s+$/g, '');
  if (/^<(command-|local-command|task-notification|cross-session)/.test(text) || (!text && !photos.length)) return null;
  return { text, photos, src, at: j.timestamp };
}
// "Start work", "OK, start work!" and "start work now" are the phrase. "Start work on the lid first" is not.
const plain = s => String(s || '').normalize('NFC').replace(/[\s.,!?~…"'“”‘’]/g, '').toLowerCase();
const isPhrase = (text, phrase) => {
  const p = plain(phrase), t = plain(text), i = p ? t.indexOf(p) : -1;
  return i >= 0 && /^(ok|okay|please|lets|alright|now)*$/.test(t.slice(0, i)) && /^(please|now|everyone|thanks)*$/.test(t.slice(i + p.length));
};

function transcriptOf(uuid) {
  const base = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  if (!/^[0-9a-f-]{36}$/.test(uuid || '')) return null;
  let dirs = []; try { dirs = fs.readdirSync(base); } catch {}
  for (const d of dirs) { const f = path.join(base, d, uuid + '.jsonl'); if (fs.existsSync(f)) return f; }
  return null;
}
// Where to start listening: the opening phrase, if the user typed it in the last 15 minutes; otherwise from now on.
// If the room had closed by itself, start from the first message after it closed.
function findStart(file, r, closed) {
  const after = closed && closed.at, resume = !!closed && closed.by === AUTO;
  const size = fs.statSync(file).size, from = Math.max(0, size - 24e6), b = Buffer.alloc(size - from), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, b, 0, b.length, from); } finally { fs.closeSync(fd); }
  let at = 0, i, found = size, first = -1;
  while ((i = b.indexOf(10, at)) >= 0) {
    const h = humanMessage(b.subarray(at, i));
    if (h && Date.now() - Date.parse(h.at) < 15 * 60e3 && !(after && h.at <= after)) {
      if (plain(h.text).includes(plain(r.open))) found = from + at;
      if (isPhrase(h.text, r.close)) { first = -1; found = size; } else if (first < 0) first = from + at;
    }
    at = i + 1;
  }
  return found === size && resume && first >= 0 ? first : found;
}

const roleBySession = (r, sid) => { const x = sid && r.roles.find(o => o.session === sid); return x ? x.name : null; };
const beatFile = (r, role) => path.join(r.state, 'who-' + r.roles.findIndex(o => o.name === role) + '.json');
const present = r => r.roles.filter(o => { const s = readJson(beatFile(r, o.name), null); return s && Date.now() - s.beat < 12000; }).map(o => o.name);

module.exports = { HOME, ROOMS, APP, OWNER, AUTO, EXT, MIME, CODE, Refused, readJson, writeJson, settings, validId, room, listRooms, Reader, splitLines, readAll, meeting, openRoom, closeRoom, addSay, addReply, toAll, addressed, humanMessage, isPhrase, transcriptOf, findStart, roleBySession, beatFile, present };
