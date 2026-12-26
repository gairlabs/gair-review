#!/usr/bin/env node
// The review list: every point the user raised, and where it stands.
//   noted -> planned -> fixed -> passed        (failed goes back to fixed, at most two checks)
// The tool, not the model, makes sure that no message is lost, that a file has one owner,
// and that nobody checks their own work. Run without arguments for help.
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { Refused, mkdir, readJson, writeJson, withLock, parse } = require('./common.js');

const HOME = process.env.GAIR_REVIEW_HOME || path.join(os.homedir(), '.gair-review');
const MAX_CHECKS = 2;
const SPEC = {
  begin: 'all! stdin!', add: 'from+ note stdin!', edit: 'text from+ note stdin!', drop: 'from+ stdin!', skip: 'stdin!',
  plan: 'role file done', fixed: 'result', check: 'by pass fail none', show: '', audit: '',
};

const EN = {
  status: { noted: 'noted', planned: 'planned', fixed: 'fixed', passed: 'passed', failed: 'failed', left: 'not solved', unchecked: 'not reviewed', dropped: 'dropped' },
  noList: 'There is no list yet. Start one: list.js begin "title"',
  unfinished: (n, m) => `The current list still has ${[n && `${n} unfinished item(s)`, m && `${m} message(s) that are not on it (see audit list)`].filter(Boolean).join(' and ')}. Finish it, or start over with --all.`, before: 'on an earlier list', both: 'Text came in twice. Give it once: on the command line, with --text or with --stdin.', old: 'before it changed',
  other: (id, n) => `Note: the room ${id} was also used since this list started, with ${n} message(s). They are not compared here. After this list, begin a new one for them.`,
  begun: t => `New list: ${t}`, untitled: 'Review',
  noText: 'Say what the point is.', noEdit: 'Say what to change: edit N "new text", or --note, or --from.', badItem: n => `No item ${n}.`, badMsg: n => `The room has no message ${n}.`, noRoom: 'This conversation is not the lead of a room, so there are no message numbers. Leave --from and skip out.',
  lostRoom: id => `The room ${id} cannot be read, so nobody can tell whether a message is missing. Look at its folder, or start a new list with begin --all.`, inRoom: (r, names) => `${r} is not a role in this room. Use one of: ${names}, or "fresh agent".`, agent: 'fresh agent',
  with: (m, n) => `Includes ${n} message(s) from the meeting that just closed (meeting ${m}).`, again: n => `Item ${n} was already in work. It starts again from "noted".`,
  isDropped: n => `Item ${n} was dropped.`, why: 'Say why.',
  open: 'The room is still open: the user is still reviewing. Close it first.',
  planNeeds: 'A plan needs --role, --file and --done (what to measure or look at, and the value that counts as done). Several files: --file "a.md, b.md".',
  fileTaken: (f, r, n) => `${f} already belongs to ${r} (item ${n}). One file, one role: give this item to ${r}, or move that one.`,
  started: n => `Item ${n} is already fixed. Its plan cannot change.`,
  notPlanned: n => `Item ${n} has no plan yet.`, fixNeeds: 'Give the measured or observed result: --result "..."',
  notFixed: n => `Item ${n} has not been fixed, so there is nothing to check.`, checkNeeds: 'Use --by ROLE with --pass "what was checked" or --fail "what is wrong", or --none "why it was not reviewed".', noNone: n => `Item ${n} failed a check, so it cannot go out unreviewed. Check it again.`,
  self: (n, r) => `${r} fixed item ${n} and cannot check it. Another role or a fresh agent has to.`,
  left: (n, m) => `Item ${n} failed ${m} checks. It goes into the report as not solved.`,
  is: (n, s) => `Item ${n}: ${s}`,
  unlisted: 'Not on the list yet:', gapMsg: (k, t) => `message ${k}: "${t}"  -> add --from ${k}, or skip ${k} "why"`,
  gapPlan: n => `item ${n} has no plan`, gapFix: n => `item ${n} is not fixed yet`, gapCheck: n => `item ${n} has not been checked`, gapFail: n => `item ${n} failed its check and has to be fixed again`,
  gaps: n => `${n} gap(s).`, gapsList: n => `${n} message(s) not on the list.`, ready: 'No gaps. Ready to report.', readyList: 'Every message is on the list.', noCompare: n => `There is no room to compare with. ${n} point(s) on the list.`,
  counts: c => `passed ${c.passed}, not solved ${c.left}, not reviewed ${c.unchecked}, dropped ${c.dropped}, in progress ${c.rest}`,
  empty: 'The list is empty.', role: 'role', file: 'file', done: 'done when', result: 'result', check: 'check', note: 'note', from: 'message', why2: 'why',
  help: `Review list
  begin "title" [--all]                 new list (--all: even if the current one is unfinished)
  add "point" [--from N] [--note "..."]  N: the room message it came from
  edit N "new text" [--from N] [--note "..."]   the same point again, or changed
  drop N "why" [--from N]               the user took it back (--from: in which message)
  skip N "why"                          room message N is a question, not a point
  plan N,N --role ROLE --file FILE --done "what counts as done"
  fixed N,N --result "measured value"
  check N,N --by ROLE --pass "what was checked" | --fail "what is wrong" | --none "why not reviewed"
  show                                  the whole list
  audit [list]                          what is missing (list: only messages that are not on the list)
Long text: add --stdin and pass it on standard input.`,
};
const KO = {
  status: { noted: '적음', planned: '배정', fixed: '고침', passed: '통과', failed: '반려', left: '못 풂', unchecked: '검수 안 함', dropped: '뺌' },
  noList: '아직 목록이 없습니다. 먼저: list.js begin "건명"',
  unfinished: (n, m) => `지금 목록에 ${[n && `안 끝난 항목 ${n}개`, m && `안 적은 말씀 ${m}개(audit list로 봄)`].filter(Boolean).join(', ')}가 있습니다. 끝내거나, 새로 하려면 --all을 붙입니다.`, before: '앞 목록에 적음', both: '글이 두 번 들어왔습니다. 명령줄, --text, --stdin 가운데 하나로만 넣습니다.', old: '바뀌기 전',
  other: (id, n) => `알림: 이 목록을 시작한 뒤 방 ${id}에서도 말씀 ${n}개가 있었습니다. 여기서는 견주지 않습니다. 이 목록을 끝내고 그 말씀으로 새 목록을 시작합니다.`,
  begun: t => `새 목록: ${t}`, untitled: '검토',
  noText: '지적 내용을 적습니다.', noEdit: '바꿀 것을 적습니다: edit 번호 "새 글", 또는 --note, --from.', badItem: n => `${n}번 항목이 없습니다.`, badMsg: n => `방에 말씀 ${n}이 없습니다.`, noRoom: '이 대화가 감독인 방이 없어 말씀 번호가 없습니다. --from과 skip을 빼고 씁니다.',
  lostRoom: id => `방 ${id}을 읽을 수 없어 빠진 말씀이 있는지 알 수 없습니다. 방 폴더를 보거나 begin --all로 새로 시작합니다.`, inRoom: (r, names) => `${r}은(는) 이 방의 담당이 아닙니다. ${names} 가운데 하나나 "새 도우미"로 적습니다.`, agent: '새 도우미',
  with: (m, n) => `방금 닫힌 회의(${m}번째)의 말씀 ${n}개를 함께 봅니다.`, again: n => `${n}번은 이미 하던 항목이라 "적음"부터 다시 합니다.`,
  isDropped: n => `${n}번은 뺀 항목입니다.`, why: '까닭을 적습니다.',
  open: '방이 아직 열려 있습니다. 검토가 끝나지 않았습니다. 먼저 방을 닫습니다.',
  planNeeds: '배정에는 --role, --file, --done(무엇을 재거나 보아 얼마면 끝인지)이 모두 있어야 합니다. 파일이 여럿이면 --file "a.md, b.md".',
  fileTaken: (f, r, n) => `${f}은(는) 이미 ${r} 담당입니다(${n}번). 파일 하나는 한 담당만 고칩니다. 이 항목도 ${r}에게 주거나 그쪽을 옮깁니다.`,
  started: n => `${n}번은 이미 고쳤습니다. 배정을 바꿀 수 없습니다.`,
  notPlanned: n => `${n}번은 아직 배정하지 않았습니다.`, fixNeeds: '재거나 본 결과를 적습니다: --result "..."',
  notFixed: n => `${n}번은 아직 고치지 않아 검수할 것이 없습니다.`, checkNeeds: '--by 담당과 --pass "무엇을 보았는지" 또는 --fail "무엇이 틀렸는지"를 적습니다. 검수하지 않으면 --none "까닭".', noNone: n => `${n}번은 반려된 적이 있어 검수 없이 넘길 수 없습니다. 다시 검수합니다.`,
  self: (n, r) => `${n}번은 ${r}이(가) 고쳐서 스스로 검수할 수 없습니다. 다른 담당이나 새 도우미가 합니다.`,
  left: (n, m) => `${n}번은 검수에서 ${m}번 반려됐습니다. 보고에 "못 풂"으로 올립니다.`,
  is: (n, s) => `${n}번: ${s}`,
  unlisted: '아직 목록에 없는 말씀:', gapMsg: (k, t) => `말씀 ${k}: "${t}"  → add --from ${k} 또는 skip ${k} "까닭"`,
  gapPlan: n => `${n}번 배정 안 함`, gapFix: n => `${n}번 아직 안 고침`, gapCheck: n => `${n}번 검수 안 함`, gapFail: n => `${n}번 반려됨, 다시 고쳐야 함`,
  gaps: n => `빠진 것 ${n}개.`, gapsList: n => `목록에 없는 말씀 ${n}개.`, ready: '빠진 것이 없습니다. 보고할 수 있습니다.', readyList: '말씀이 모두 목록에 있습니다.', noCompare: n => `견줄 방이 없습니다. 목록에 ${n}개 있습니다.`,
  counts: c => `통과 ${c.passed}, 못 풂 ${c.left}, 검수 안 함 ${c.unchecked}, 뺌 ${c.dropped}, 하는 중 ${c.rest}`,
  empty: '목록이 비어 있습니다.', role: '담당', file: '파일', done: '끝난 기준', result: '결과', check: '검수', note: '메모', from: '말씀', why2: '까닭',
  help: `지적 관리표
  begin "건명" [--all]                   새 목록(--all: 안 끝난 목록이 있어도)
  add "지적" [--from 말씀번호] [--note "걸림·권장"]
  edit 번호 "새 글" [--from 말씀번호] [--note "..."]   같은 지적이 다시 나왔거나 바뀜
  drop 번호 "까닭" [--from 말씀번호]       빼라고 하심
  skip 말씀번호 "까닭"                    질문처럼 지적이 아닌 말씀
  plan 번호,번호 --role 담당 --file 파일 --done "끝난 기준"
  fixed 번호,번호 --result "잰 값"
  check 번호,번호 --by 담당 --pass "본 것" | --fail "틀린 것" | --none "검수하지 않은 까닭"
  show                                  목록 전체
  audit [list]                          빠진 것 찾기(list: 목록에 없는 말씀만)
긴 글은 --stdin을 붙이고 표준 입력으로 넣는다.`,
};
const T = (process.env.GAIR_REVIEW_LANG || readJson(path.join(HOME, 'config.json'), {}).lang) === 'ko' ? KO : EN;
const no = m => { throw new Refused(m); };
let name, pos, opt, input = ''; // the command line and standard input

// ---- The room -------------------------------------------------------------------
const roomDir = id => path.join(HOME, 'rooms', id);
const deleted = id => { try { return fs.readFileSync(path.join(roomDir(id), 'room.json'), 'utf8').trim() === 'null'; } catch { return false; } }; // what room.js delete leaves
function readRoom(id) {
  const c = readJson(path.join(roomDir(id), 'room.json'), null);
  if (!c) return null;
  let posts = []; try { posts = fs.readFileSync(path.join(roomDir(id), 'log.jsonl'), 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch {}
  const last = posts.filter(p => p.kind === 'open' || p.kind === 'close').pop();
  return { id, lead: ((c.roles || []).find(o => o.name === c.host) || {}).session, roles: (c.roles || []).map(o => o.name), open: !!last && last.kind === 'open', m: last ? last.m : 0, at: last ? last.at : '', says: posts.filter(p => p.kind === 'say') };
}
// The rooms this conversation leads: the open one first, then the one used last
function myRooms() {
  const sid = process.env.CLAUDE_CODE_HOST_SESSION_ID;
  let ids = []; if (sid) try { ids = fs.readdirSync(path.join(HOME, 'rooms')); } catch {}
  return ids.map(readRoom).filter(r => r && r.lead === sid).sort((a, b) => b.open - a.open || (a.at < b.at ? 1 : -1));
}

// ---- The list ------------------------------------------------------------------
// One list per conversation. Without a session id, one per folder.
const key = String(process.env.GAIR_REVIEW_LIST || process.env.CLAUDE_CODE_SESSION_ID || 'dir-' + crypto.createHash('sha1').update(process.cwd().toLowerCase()).digest('hex').slice(0, 10)).replace(/[^\w-]/g, '_');
const dir = path.join(HOME, 'lists'), file = path.join(dir, key + '.json');
let list = null, room = null;
const save = () => writeJson(file, list);
function load() {
  list = readJson(file, null);
  if (!list && fs.existsSync(file)) {
    if (name !== 'begin' || !opt.all) throw new Error(`The list is damaged: ${file}. Repair it, or start over with begin --all (the damaged file is kept).`);
    mkdir(path.join(dir, 'done')); fs.renameSync(file, path.join(dir, 'done', `${key}-damaged-${Date.now()}.txt`));
  }
  const mine = myRooms();
  room = mine[0] || null;
  if (list && list.room) { // The list remembers its room. It moves to another one only if it has nothing from its own and the other was used since.
    const own = readRoom(list.room), nothing = !list.items.some(i => i.from.length) && !Object.keys(list.skipped).length && !(own && own.says.some(p => p.m >= list.meeting));
    if (!(nothing && room && room.id !== list.room && (room.open || since(room).length))) { room = own; return; }
  }
  // A room that was used after the list was started belongs to it.
  if (list && room && (room.open || room.at > list.at)) { list.room = room.id; list.meeting = (since(room)[0] || room).m; save(); } else if (list) room = null;
}
const since = r => r.says.filter(p => p.at > list.at);
const need = () => list || no(T.noList);
const item = n => need().items.find(i => i.n === Number(n)) || no(T.badItem(n));
const live = n => { const i = item(n); return i.status === 'dropped' ? no(T.isDropped(n)) : i; };
const nums = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean);
const items = () => [...new Set(nums(pos[0]).map(live))]; // "3,3" is one item
function text(i) {
  const all = [pos.slice(i).join(' '), input, str('text')].map(x => x.replace(/\r/g, '').trim()).filter(Boolean);
  return all.length > 1 ? no(T.both) : all[0] || '';
}
const str = k => (opt[k] ? String(opt[k][0]).trim() : '');
const from = () => (opt.from || []).flatMap(nums).map(message);
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const say = n => console.log(T.is(n, T.status[item(n).status]));
const closedRoom = () => { if (room && room.open) no(T.open); };
const FINAL = ['passed', 'left', 'unchecked', 'dropped'];

// Files are compared by full path. A folder covers everything in it. "/c/x" is how Git Bash writes C:\x.
const full = f => { const p = path.resolve(process.platform === 'win32' ? f.replace(/^\/([a-z])(\/|$)/i, '$1:/') : f).replace(/\\/g, '/'); return ['win32', 'darwin'].includes(process.platform) ? p.toLowerCase() : p; };
const overlap = (a, b) => a === b || a.startsWith(b.replace(/\/$/, '') + '/') || b.startsWith(a.replace(/\/$/, '') + '/');
const filesOf = i => i.files || (i.file ? [full(i.file)] : []);
// In a room, only its roles can own or check something. Otherwise "Design role" could check the work of "Design".
function person(p) {
  if (!room || !room.roles.length) return p;
  if ([T.agent, EN.agent].some(a => same(a, p))) return p;
  return room.roles.find(r => same(r, p)) || no(T.inRoom(p, room.roles.join(', ')));
}

// "4" is message 4 of the latest meeting, "2/4" message 4 of meeting 2
function message(v) {
  if (!room) no(list.room ? T.lostRoom(list.room) : T.noRoom);
  const k = String(v).includes('/') ? String(v) : `${room.m}/${v}`; if (!room.says.some(p => `${p.m}/${p.n}` === k)) no(T.badMsg(v));
  return k;
}
function lost() { return list.room && !room ? (deleted(list.room) ? [] : [T.lostRoom(list.room)]) : unlisted().map(p => T.gapMsg(p.m === room.m ? p.n : `${p.m}/${p.n}`, (p.text || '(picture)').replace(/\s+/g, ' ').slice(0, 60))); }
function unlisted() {
  if (!room) return [];
  const known = new Set([...list.items.flatMap(i => i.from), ...Object.keys(list.skipped)]);
  return room.says.filter(p => p.m >= list.meeting && !known.has(`${p.m}/${p.n}`));
}
// After every change, show what the room said that is not on the list yet, with its number.
function rest() { const l = lost(); if (l.length) console.log([T.unlisted, ...l.slice(0, 5).map(x => '- ' + x), ...(l.length > 5 ? [`  (+${l.length - 5})`] : [])].join('\n')); }
// Which messages of this room's latest meeting are on another list already?
function taken(r, own) {
  const on = l => (l && l.room === r.id && l.items && l.skipped ? [...l.items.flatMap(i => i.from), ...Object.keys(l.skipped)].filter(k => k.startsWith(r.m + '/')) : []);
  return new Set([dir, path.join(dir, 'done')].flatMap(d => { let f = []; try { f = fs.readdirSync(d); } catch {} return f.filter(x => x.endsWith('.json') && (own || path.join(d, x) !== file)).flatMap(x => on(readJson(path.join(d, x), null))); }));
}

const cmd = {
  begin() {
    const title = text(0) || T.untitled, r = myRooms()[0] || null, undone = list ? list.items.filter(i => !FINAL.includes(i.status)).length : 0;
    // The new list takes over the latest meeting if it is still open, or closed less than 12 hours ago with messages that no list has.
    const old = r ? taken(r, !undone) : new Set(), fresh = r ? r.says.filter(p => p.m === r.m && !old.has(`${p.m}/${p.n}`)).length : 0;
    const recent = !!r && !r.open && fresh > 0 && Date.now() - Date.parse(r.at) < 12 * 3600e3, takes = !!r && (r.open || recent);
    const gone = !list ? 0 : list.room && !room ? (deleted(list.room) ? 0 : 1) : unlisted().filter(p => !(takes && room.id === r.id && p.m === r.m)).length;
    if ((undone || gone) && !opt.all) no(T.unfinished(undone, gone));
    if (list && (list.items.length || Object.keys(list.skipped).length)) { mkdir(path.join(dir, 'done')); fs.renameSync(file, path.join(dir, 'done', `${key}-${Date.now()}.json`)); }
    list = { title, at: new Date().toISOString(), room: r ? r.id : null, meeting: r ? (takes ? r.m : r.m + 1) : 0, items: [], skipped: takes ? Object.fromEntries([...old].map(k => [k, T.before])) : {} };
    room = r; save(); console.log(T.begun(title));
    if (recent) console.log(T.with(r.m, fresh));
  },
  add() {
    need(); const t = text(0); if (!t) no(T.noText);
    const n = list.items.reduce((a, i) => Math.max(a, i.n), 0) + 1;
    list.items.push({ n, text: t, note: str('note'), from: from(), status: 'noted', checks: [] });
    save(); say(n); rest();
  },
  edit() {
    const i = live(pos[0]), t = text(1), f = from();
    if (!t && !f.length && !opt.note) no(T.noEdit);
    if (t) i.text = t; if (opt.note) i.note = str('note');
    i.from = [...new Set([...i.from, ...f])];
    if ((t || f.length) && i.status !== 'noted') { // said again: what was done before no longer counts
      for (const k of ['role', 'file', 'files', 'done', 'result']) delete i[k];
      i.status = 'noted'; i.checks.forEach(c => { c.old = true; }); console.log(T.again(i.n));
    }
    save(); say(i.n); rest();
  },
  drop() {
    const i = live(pos[0]), why = text(1); if (!why) no(T.why);
    i.from = [...new Set([...i.from, ...from()])]; i.status = 'dropped'; i.why = why; save(); say(i.n); rest();
  },
  skip() { need(); const k = message(pos[0]), why = text(1); if (!why) no(T.why); list.skipped[k] = why; save(); console.log(`${T.from} ${k}: ${why}`); rest(); },
  plan() {
    need(); closedRoom();
    const f = str('file'), done = str('done'), its = items(), files = nums(f).map(full);
    if (!str('role') || !files.length || !done || !its.length) no(T.planNeeds);
    const role = person(str('role'));
    for (const i of its) if (!['noted', 'planned'].includes(i.status)) no(T.started(i.n));
    const other = list.items.find(i => i.role && i.status !== 'dropped' && !its.includes(i) && !same(i.role, role) && filesOf(i).some(a => files.some(b => overlap(a, b))));
    if (other) no(T.fileTaken(other.file, other.role, other.n));
    for (const i of its) Object.assign(i, { role, file: f, files, done, status: 'planned' });
    save(); its.forEach(i => say(i.n));
  },
  fixed() {
    closedRoom(); const its = items(), result = str('result'); if (!its.length) no(T.badItem(''));
    for (const i of its) if (!['planned', 'failed'].includes(i.status)) no(i.status === 'noted' ? T.notPlanned(i.n) : T.started(i.n));
    if (!result) no(T.fixNeeds);
    for (const i of its) { i.result = result; i.status = 'fixed'; }
    save(); its.forEach(i => say(i.n));
  },
  check() {
    const its = items(), pass = str('pass'), fail = str('fail'), none = str('none'); if (!its.length) no(T.badItem(''));
    for (const i of its) if (i.status !== 'fixed') no(T.notFixed(i.n));
    if ([pass, fail, none].filter(Boolean).length !== 1 || (!none && !str('by'))) no(T.checkNeeds);
    const by = str('by') && person(str('by'));
    for (const i of its) { if (by && same(by, i.role)) no(T.self(i.n, i.role)); if (none && i.checks.some(c => c.is === 'failed')) no(T.noNone(i.n)); }
    for (const i of its) {
      i.checks.push({ by, is: pass ? 'passed' : fail ? 'failed' : 'unchecked', text: pass || fail || none });
      i.status = pass ? 'passed' : none ? 'unchecked' : i.checks.filter(c => c.is === 'failed' && !c.old).length >= MAX_CHECKS ? 'left' : 'failed';
    }
    save(); for (const i of its) { say(i.n); if (i.status === 'left') console.log(T.left(i.n, MAX_CHECKS)); }
  },
  show() {
    need(); console.log(`# ${list.title}`); if (!list.items.length) return console.log(T.empty);
    for (const i of list.items) {
      console.log(`${i.n}. [${T.status[i.status]}] ${i.text}`);
      const rows = [[T.why2, i.why], [T.note, i.note], [T.role, i.role], [T.file, i.file], [T.done, i.done], [T.result, i.result], ...i.checks.map(c => [T.check, `${c.old ? `(${T.old}) ` : ''}${c.by ? c.by + ', ' : ''}${T.status[c.is || (c.ok ? 'passed' : c.by ? 'failed' : 'unchecked')]}: ${c.text}`])];
      for (const [k, v] of rows) if (v) console.log(`   ${k}: ${v}`);
    }
    const c = { passed: 0, left: 0, unchecked: 0, dropped: 0, rest: 0 }; for (const i of list.items) c[i.status in c ? i.status : 'rest']++;
    console.log(T.counts(c));
  },
  audit() {
    need(); const gaps = lost(), only = pos[0] === 'list';
    if (!only) for (const i of list.items) { const g = { noted: 'gapPlan', planned: 'gapFix', fixed: 'gapCheck', failed: 'gapFail' }[i.status]; if (g) gaps.push(T[g](i.n)); }
    gaps.forEach(g => console.log('- ' + g));
    console.log(gaps.length ? (only ? T.gapsList : T.gaps)(gaps.length) : !room && only ? T.noCompare(list.items.length) : only ? T.readyList : T.ready);
    for (const r of myRooms()) if ((!room || r.id !== room.id) && since(r).length) console.log(T.other(r.id, since(r).length));
    if (gaps.length) process.exitCode = 1;
  },
};
try {
  ({ name, pos, opt } = parse(process.argv.slice(2), SPEC));
  if (opt.stdin) input = fs.readFileSync(0, 'utf8'); // before the lock: it may take a while to arrive
  if (!name) console.log(T.help); else withLock(file + '.lock', () => { load(); cmd[name](); });
} catch (e) { console.log((e instanceof Refused ? '' : 'Failed: ') + e.message); process.exitCode = 1; }
