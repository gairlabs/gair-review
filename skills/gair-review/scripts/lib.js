// Shared parts of the review room: settings, the post log (one JSON post per line), locking, transcript reading.
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { Refused, mkdir, readJson, writeJson, withLock } = require('./common.js');

// Data lives outside the skill folder so that updating the plugin never touches it.
const HOME = process.env.GAIR_REVIEW_HOME || path.join(os.homedir(), '.gair-review');
const ROOMS = path.join(HOME, 'rooms');
const APP = 'gair-review';
const OWNER = 'User', AUTO = 'auto';
const EVERYONE = ['everyone', 'everybody', 'all of you', 'each of you', 'you all', 'whole team'];
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
// Changes whenever the code changes, so an updated skill replaces a page server that is still running the old code.
const CODE = crypto.createHash('sha1').update(['common.js', 'lib.js', 'server.js', 'page.html'].map(f => fs.readFileSync(path.join(__dirname, f))).join('\n')).digest('hex').slice(0, 12);

// The page's address carries this key, so that other accounts on this computer cannot read the room.
function key() {
  const f = path.join(HOME, 'key'); mkdir(HOME);
  try { fs.writeFileSync(f, crypto.randomBytes(12).toString('hex'), { flag: 'wx', mode: 0o600 }); } catch {} // already there
  for (let i = 0; i < 50; i++) { // another process may be writing it right now
    try { const k = fs.readFileSync(f, 'utf8').trim(); if (/^[0-9a-f]{24}$/.test(k)) return k; } catch {}
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  throw new Refused(`The page key is damaged. Delete ${f} and try again.`);
}
const settings = () => ({ port: 47610, ...readJson(path.join(HOME, 'config.json'), {}) });
const validId = id => /^[a-z0-9][a-z0-9-]{0,29}$/.test(id || '');

function room(id) {
  if (!validId(id)) throw new Refused(`Bad room id: ${id} (lowercase letters, digits and - only)`);
  const dir = path.join(ROOMS, id), cfg = readJson(path.join(dir, 'room.json'), null);
  if (!cfg) throw new Refused(`No such room: ${id}`);
  return {
    maxReplies: 2, replyMax: 400, settleSec: 2, digestMaxSec: 60, idleCloseHours: 3, everyone: EVERYONE, ...cfg,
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
const locked = (r, fn) => withLock(path.join(r.state, 'lock'), fn);
// A crash or a full disk can leave half a line behind. The next post must not be glued to it.
function torn(file) {
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return false; }
  try { const { size } = fs.fstatSync(fd), b = Buffer.alloc(1); return size > 0 && fs.readSync(fd, b, 0, 1, size - 1) === 1 && b[0] !== 10; } finally { fs.closeSync(fd); }
}
function put(r, posts, p) {
  const last = posts[posts.length - 1];
  const post = { seq: (last ? last.seq : 0) + 1, at: new Date().toISOString(), ...p };
  fs.appendFileSync(r.log, (torn(r.log) ? '\n' : '') + JSON.stringify(post) + '\n');
  return post;
}

function openRoom(r, by) {
  return locked(r, () => {
    const posts = readAll(r), cur = meeting(posts);
    if (cur.open) return { post: cur.posts[0], already: true };
    return { post: put(r, posts, { kind: 'open', m: cur.m + 1, by }), already: false };
  });
}
function closeRoom(r, by, text, src) {
  return locked(r, () => {
    const posts = readAll(r), cur = meeting(posts);
    if (!cur.open) return null;
    return put(r, posts, { kind: 'close', m: cur.m, by, ...(text ? { text } : {}), ...(src ? { src } : {}) });
  });
}
// Something the user said. Text and pictures are stored exactly as received.
function addSay(r, { text, photos = [], via, src }) {
  if (!String(text || '').trim() && !photos.length) throw new Refused('Empty message.');
  return locked(r, () => {
    const posts = readAll(r), cur = meeting(posts);
    if (!cur.open) throw new Refused('The room is closed.');
    if (src && cur.posts.some(p => p.src === src)) return null;
    const n = cur.posts.filter(p => p.kind === 'say').length + 1, files = [];
    photos.forEach((ph, i) => {
      const ext = EXT[ph.type];
      if (!ext) throw new Refused(`Unsupported picture type: ${ph.type}`);
      mkdir(r.photos);
      const name = `${cur.m}-${n}-${i + 1}.${ext}`;
      fs.writeFileSync(path.join(r.photos, name), ph.data);
      files.push(name);
    });
    return put(r, posts, { kind: 'say', m: cur.m, n, by: OWNER, text: text || '', ...(files.length ? { photos: files } : {}), via, ...(src ? { src } : {}) });
  });
}

// The lead calls the role a message belongs to. Only that role is woken.
function addAsk(r, by, to, roles) {
  return locked(r, () => {
    const posts = readAll(r), cur = meeting(posts);
    if (!cur.open) throw new Refused('The room is closed.');
    for (const n of to) if (!cur.posts.some(p => p.kind === 'say' && p.n === n)) throw new Refused(`No message number ${n}.`);
    return put(r, posts, { kind: 'ask', m: cur.m, by, to, roles });
  });
}
const asked = (posts, n, role) => posts.some(p => p.kind === 'ask' && p.to.includes(n) && p.roles.includes(role));

// One message, one answer: the first role to answer owns the message. Exceptions: the lead, a role the lead asked,
// a role the user addressed ("Design, ...", "..., Design?" or "@Design"), and messages to everyone.
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), L_ = '(?<![\\p{L}\\p{N}])', R_ = '(?![\\p{L}\\p{N}])';
// English words must end where they end. In other languages an ending may follow, so only the start counts.
const toAll = (text, words = EVERYONE) => words.some(w => new RegExp(L_ + esc(w) + (/^[\x20-\x7e]+$/.test(w) ? R_ : ''), 'iu').test(text || ''));
function addressed(text, role, roles = [role]) {
  text = String(text || '');
  const ascii = x => /^[\x20-\x7e]+$/.test(x), alt = [...roles].sort((a, b) => b.length - a.length);
  // @Name anywhere. The longest name wins, and an ending may follow a name that is not English.
  const at = new RegExp(`@(${alt.map(x => esc(x) + (ascii(x) ? R_ : '')).join('|')})`, 'giu');
  if ([...text.matchAll(at)].some(m => m[1].toLowerCase() === role.toLowerCase())) return true;
  const n = `(?:${alt.map(esc).join('|')})${R_}`, and = '\\s*(?:,\\s*and\\b|,|&|\\band\\b)\\s*', names = `(${n}(?:${and}${n})*)`;
  return [
    `^\\s*(?:(?:hey|hi|ok|okay|and|so|but|please|now|then|thanks)[\\s,]+)*${names}\\s*[,:]`, // "Please Design, move it"
    `,\\s*${names}\\s*(?:[,:]|$)`, // "Good point, Design, but ..." and "What do you think, Reviewer?"
    `(?<!\\b(?:the|this|that|a|your|my|our|its|new|old)\\s+)${L_}${names}\\s*:`, // "Then ask Design: is it ok?"
  ].some(p => text.split(/[.!?\n]+/).some(s => [...s.matchAll(new RegExp(p, 'giu'))].some(m => new RegExp(L_ + esc(role) + R_, 'iu').test(m[1]))));
}
const named = (r, say, role) => addressed(say.text, role, r.roles.map(o => o.name)), calls = (r, say, role) => toAll(say.text, r.everyone) || named(r, say, role);
function ownerOf(r, posts, say, role) {
  if (role === r.host || asked(posts, say.n, role) || calls(r, say, role)) return null;
  const p = posts.find(x => x.kind === 'reply' && x.to === say.n && x.by !== r.host && !x.fix);
  return p && p.by !== role ? p.by : null;
}
function addReply(r, role, to, text, fix) {
  text = String(text || '').replace(/\r/g, '').trim();
  if (!text) throw new Refused('Empty answer.');
  if (text.length > r.replyMax) throw new Refused(`That is ${text.length} characters. Shorten it to ${r.replyMax} and post again.`);
  return locked(r, () => {
    const posts = readAll(r), cur = meeting(posts);
    if (!cur.open) throw new Refused('The room is closed. The answer was not posted.');
    const says = cur.posts.filter(p => p.kind === 'say');
    if (!says.length) throw new Refused('The user has not said anything yet.');
    if (to == null) to = says[says.length - 1].n;
    const say = says.find(p => p.n === to);
    if (!say) throw new Refused(`No message number ${to}.`);
    const owner = ownerOf(r, cur.posts, say, role);
    if (owner && !fix) throw new Refused(`${owner} already answered message ${to}. Post again with --fix only if that answer is factually wrong. Otherwise stop here.`);
    const called = cur.posts.filter(p => p.kind === 'ask' && p.to.includes(to)).flatMap(p => p.roles);
    if (!fix && role !== r.host && called.length && !called.includes(role) && !calls(r, say, role) && !cur.posts.some(p => p.kind === 'reply' && p.to === to && p.by === role)) throw new Refused(`Message ${to} is with ${[...new Set(called)].join(', ')}. Leave it to them.`);
    const used = cur.posts.filter(p => p.kind === 'reply' && p.by === role && p.to === to).length;
    if (used >= r.maxReplies) throw new Refused(`You already answered message ${to} ${used} times. No more answers.`);
    return { ...put(r, posts, { kind: 'reply', m: cur.m, by: role, to, text, ...(owner ? { fix: true } : {}) }), used: used + 1 };
  });
}

// ---- Picking the user's own messages out of the lead's transcript -----------
const REMINDER = /<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder\b[^>]*>\s*/g;
function humanMessage(line, commands = false) { // commands: also return a bare /gair-review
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
  let text = texts.join('\n').replace(/^\s*\n|\s+$/g, '');
  const command = /^<command-/.test(text) && /<command-name>[^<]*gair-review/.test(text);
  if (command) text = (/<command-args>([\s\S]*?)<\/command-args>/.exec(text) || ['', ''])[1].trim(); // "/gair-review the handle is too small"
  if (/^<(command-|local-command|task-notification|cross-session)/.test(text) || (!text && !photos.length && !(command && commands))) return null;
  return { text, photos, src, at: j.timestamp, command };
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
// Where to start listening: the first time in the last 15 minutes that the user said the opening phrase or typed /gair-review; otherwise from now on.
// If the room had closed by itself, start from the first message after it closed. `earlier`: messages that come in that way.
function findStart(file, r, closed) {
  const after = closed && closed.at, resume = !!closed && closed.by === AUTO;
  const size = fs.statSync(file).size, from = Math.max(0, size - 24e6), b = Buffer.alloc(size - from), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, b, 0, b.length, from); } finally { fs.closeSync(fd); }
  let at = 0, i, found = size, first = -1;
  const heard = [];
  while ((i = b.indexOf(10, at)) >= 0) {
    const h = humanMessage(b.subarray(at, i), true);
    if (h && Date.now() - Date.parse(h.at) < 15 * 60e3 && !(after && h.at <= after)) {
      if (found === size && (h.command || plain(h.text).includes(plain(r.open)))) found = from + at;
      if (h.photos.length || (h.text && !isPhrase(h.text, r.open))) heard.push(from + at);
      if (isPhrase(h.text, r.close)) { first = -1; found = size; } else if (first < 0) first = from + at;
    }
    at = i + 1;
  }
  const offset = resume && first >= 0 ? first : found;
  return { offset, earlier: heard.filter(p => p >= offset).length };
}

const roleBySession = (r, sid) => { const x = sid && r.roles.find(o => o.session === sid); return x ? x.name : null; };
const beatFile = (r, role) => path.join(r.state, 'who-' + r.roles.findIndex(o => o.name === role) + '.json');
const present = r => r.roles.filter(o => { const s = readJson(beatFile(r, o.name), null); return s && Date.now() - s.beat < 12000; }).map(o => o.name);

module.exports = { HOME, ROOMS, APP, OWNER, AUTO, EXT, MIME, CODE, EVERYONE, Refused, mkdir, readJson, writeJson, settings, validId, room, listRooms, Reader, splitLines, readAll, meeting, openRoom, closeRoom, addSay, addAsk, addReply, key, named, toAll, addressed, humanMessage, isPhrase, transcriptOf, findStart, roleBySession, beatFile, present };
