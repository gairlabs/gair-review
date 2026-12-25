#!/usr/bin/env node
// The review list: every point the user raised, and where it stands.
//   noted -> planned -> fixed -> passed        (failed goes back to fixed, at most two checks)
// The tool, not the model, makes sure that no message is lost, that a file has one owner,
// and that nobody checks their own work. Run without arguments for help.
const fs = require('fs'), path = require('path'), os = require('os');

const HOME = process.env.GAIR_REVIEW_HOME || path.join(os.homedir(), '.gair-review');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return d; } };
const cfg = readJson(path.join(HOME, 'config.json'), {});
const MAX_CHECKS = 2;

const FLAGS = new Set(['stdin', 'all']), opt = {}, pos = [];
for (let a = process.argv.slice(2), i = 0; i < a.length; i++) {
  if (!a[i].startsWith('--')) { pos.push(a[i]); continue; }
  const k = a[i].slice(2);
  opt[k] = FLAGS.has(k) || a[i + 1] === undefined ? true : a[++i];
}
const str = v => (typeof v === 'string' ? v.trim() : '');

const EN = {
  status: { noted: 'noted', planned: 'planned', fixed: 'fixed', passed: 'passed', failed: 'failed', left: 'not solved', unchecked: 'not reviewed', dropped: 'dropped' },
  noList: 'There is no list yet. Start one: list.js begin "title"',
  unfinished: n => `The current list still has ${n} unfinished item(s). Finish it, or start over with --all.`,
  begun: t => `New list: ${t}`, untitled: 'Review',
  noText: 'Say what the point is.', badItem: n => `No item ${n}.`, badMsg: n => `The room has no message ${n}.`, noRoom: 'This conversation is not the lead of a room, so --from cannot be used.',
  isDropped: n => `Item ${n} was dropped.`, why: 'Say why.',
  open: 'The room is still open: the user is still reviewing. Close it first.',
  planNeeds: 'A plan needs --role, --file and --done (what to measure or look at, and the value that counts as done).',
  fileTaken: (f, r, n) => `${f} already belongs to ${r} (item ${n}). One file, one role: give this item to ${r}, or move that one.`,
  started: n => `Item ${n} is already fixed. Its plan cannot change.`,
  notPlanned: n => `Item ${n} has no plan yet.`, fixNeeds: 'Give the measured or observed result: --result "..."',
  notFixed: n => `Item ${n} has not been fixed, so there is nothing to check.`, checkNeeds: 'Use --by ROLE with --pass "what was checked" or --fail "what is wrong", or --none "why it was not reviewed".',
  self: (n, r) => `${r} fixed item ${n} and cannot check it. Another role or a fresh agent has to.`,
  left: (n, m) => `Item ${n} failed ${m} checks. It goes into the report as not solved.`,
  is: (n, s) => `Item ${n}: ${s}`,
  gapMsg: (k, t) => `message ${k} is not on the list: "${t}"  -> add --from ${k}, or skip ${k} "why"`,
  gapPlan: n => `item ${n} has no plan`, gapFix: n => `item ${n} is not fixed yet`, gapCheck: n => `item ${n} has not been checked`, gapFail: n => `item ${n} failed its check and has to be fixed again`,
  gaps: n => `${n} gap(s).`, ready: 'No gaps. Ready to report.', readyList: 'Every message is on the list.',
  counts: c => `passed ${c.passed}, not solved ${c.left}, not reviewed ${c.unchecked}, dropped ${c.dropped}, in progress ${c.rest}`,
  empty: 'The list is empty.', role: 'role', file: 'file', done: 'done when', result: 'result', check: 'check', note: 'note', from: 'message',
  help: `Review list
  begin "title" [--all]                 new list (--all: even if the current one is unfinished)
  add "point" [--from N] [--note "..."]  N: the room message it came from
  edit N [--text "..."] [--note "..."]   drop N "why"
  skip N "why"                          room message N is a question, not a point
  plan N,N --role ROLE --file FILE --done "what counts as done"
  fixed N --result "measured value"
  check N --by ROLE --pass "what was checked" | --fail "what is wrong" | --none "why not reviewed"
  show [--all]                          the list (--all: with dropped items)
  audit [list]                          what is missing (list: only messages that are not on the list)
Long text: add --stdin and pass it on standard input.`,
};
const KO = {
  status: { noted: '적음', planned: '배정', fixed: '고침', passed: '통과', failed: '반려', left: '못 풂', unchecked: '검수 안 함', dropped: '뺌' },
  noList: '아직 목록이 없습니다. 먼저: list.js begin "건명"',
  unfinished: n => `지금 목록에 안 끝난 항목이 ${n}개 있습니다. 끝내거나, 새로 하려면 --all을 붙입니다.`,
  begun: t => `새 목록: ${t}`, untitled: '검토',
  noText: '지적 내용을 적습니다.', badItem: n => `${n}번 항목이 없습니다.`, badMsg: n => `방에 말씀 ${n}이 없습니다.`, noRoom: '이 대화가 감독인 방이 없어 --from을 쓸 수 없습니다.',
  isDropped: n => `${n}번은 뺀 항목입니다.`, why: '까닭을 적습니다.',
  open: '방이 아직 열려 있습니다. 검토가 끝나지 않았습니다. 먼저 방을 닫습니다.',
  planNeeds: '배정에는 --role, --file, --done(무엇을 재거나 보아 얼마면 끝인지)이 모두 있어야 합니다.',
  fileTaken: (f, r, n) => `${f}은(는) 이미 ${r} 담당입니다(${n}번). 파일 하나는 한 담당만 고칩니다. 이 항목도 ${r}에게 주거나 그쪽을 옮깁니다.`,
  started: n => `${n}번은 이미 고쳤습니다. 배정을 바꿀 수 없습니다.`,
  notPlanned: n => `${n}번은 아직 배정하지 않았습니다.`, fixNeeds: '재거나 본 결과를 적습니다: --result "..."',
  notFixed: n => `${n}번은 아직 고치지 않아 검수할 것이 없습니다.`, checkNeeds: '--by 담당과 --pass "무엇을 보았는지" 또는 --fail "무엇이 틀렸는지"를 적습니다. 검수하지 않으면 --none "까닭".',
  self: (n, r) => `${n}번은 ${r}이(가) 고쳐서 스스로 검수할 수 없습니다. 다른 담당이나 새 도우미가 합니다.`,
  left: (n, m) => `${n}번은 검수에서 ${m}번 반려됐습니다. 보고에 "못 풂"으로 올립니다.`,
  is: (n, s) => `${n}번: ${s}`,
  gapMsg: (k, t) => `말씀 ${k}이 목록에 없습니다: "${t}"  → add --from ${k} 또는 skip ${k} "까닭"`,
  gapPlan: n => `${n}번 배정 안 함`, gapFix: n => `${n}번 아직 안 고침`, gapCheck: n => `${n}번 검수 안 함`, gapFail: n => `${n}번 반려됨, 다시 고쳐야 함`,
  gaps: n => `빠진 것 ${n}개.`, ready: '빠진 것이 없습니다. 보고할 수 있습니다.', readyList: '말씀이 모두 목록에 있습니다.',
  counts: c => `통과 ${c.passed}, 못 풂 ${c.left}, 검수 안 함 ${c.unchecked}, 뺌 ${c.dropped}, 하는 중 ${c.rest}`,
  empty: '목록이 비어 있습니다.', role: '담당', file: '파일', done: '끝난 기준', result: '결과', check: '검수', note: '메모', from: '말씀',
  help: `지적 관리표
  begin "건명" [--all]                   새 목록(--all: 안 끝난 목록이 있어도)
  add "지적" [--from 말씀번호] [--note "걸림·권장"]
  edit 번호 [--text "..."] [--note "..."]   drop 번호 "까닭"
  skip 말씀번호 "까닭"                    질문처럼 지적이 아닌 말씀
  plan 번호,번호 --role 담당 --file 파일 --done "끝난 기준"
  fixed 번호 --result "잰 값"
  check 번호 --by 담당 --pass "본 것" | --fail "틀린 것" | --none "검수하지 않은 까닭"
  show [--all]                          목록(--all: 뺀 것까지)
  audit [list]                          빠진 것 찾기(list: 목록에 없는 말씀만)
긴 글은 --stdin을 붙이고 표준 입력으로 넣는다.`,
};
const T = (process.env.GAIR_REVIEW_LANG || cfg.lang) === 'ko' ? KO : EN;

class Refused extends Error {}
const no = m => { throw new Refused(m); };

// ---- The room this conversation leads, if any --------------------------------
function myRoom() {
  const sid = process.env.CLAUDE_CODE_HOST_SESSION_ID, base = cfg.rooms || path.join(HOME, 'rooms');
  let ids = []; if (sid) try { ids = fs.readdirSync(base); } catch {}
  for (const id of ids) {
    const c = readJson(path.join(base, id, 'room.json'), null), lead = c && (c.roles || []).find(o => o.name === c.host);
    if (!lead || lead.session !== sid) continue;
    let posts = []; try { posts = fs.readFileSync(path.join(base, id, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch {}
    const last = posts.filter(p => p.kind === 'open' || p.kind === 'close').pop();
    return { id, open: !!last && last.kind === 'open', m: last ? last.m : 0, says: posts.filter(p => p.kind === 'say') };
  }
  return null;
}
const room = myRoom();

// ---- The list ------------------------------------------------------------------
const key = String(process.env.GAIR_REVIEW_LIST || process.env.CLAUDE_CODE_SESSION_ID || 'default').replace(/[^\w-]/g, '_');
const dir = path.join(HOME, 'lists'), file = path.join(dir, key + '.json');
let list = readJson(file, null);
function save() {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 1));
  for (let i = 0; ; i++) try { return fs.renameSync(tmp, file); } catch (e) { if (i > 40) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); }
}
const need = () => list || no(T.noList);
const item = n => need().items.find(i => i.n === Number(n)) || no(T.badItem(n));
const live = n => { const i = item(n); return i.status === 'dropped' ? no(T.isDropped(n)) : i; };
const nums = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean);
const text = i => (opt.stdin ? fs.readFileSync(0, 'utf8') : pos.slice(i).join(' ')).replace(/\r/g, '').trim();
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const full = f => { const p = path.resolve(f).replace(/\\/g, '/'); return process.platform === 'win32' ? p.toLowerCase() : p; };
const say = n => console.log(T.is(n, T.status[item(n).status]));
const closedRoom = () => { if (room && room.open) no(T.open); };
const FINAL = ['passed', 'left', 'unchecked', 'dropped'];

// "4" is message 4 of the latest meeting, "2/4" message 4 of meeting 2
const msgKey = v => (String(v).includes('/') ? String(v) : `${room.m}/${v}`);
function message(v) {
  if (!room) no(T.noRoom);
  const k = msgKey(v); if (!room.says.some(p => `${p.m}/${p.n}` === k)) no(T.badMsg(v));
  return k;
}
function lost() {
  if (!room) return [];
  const known = new Set([...list.items.flatMap(i => i.from), ...Object.keys(list.skipped)]);
  return room.says.filter(p => p.m >= list.meeting && !known.has(`${p.m}/${p.n}`)).map(p => T.gapMsg(p.m === room.m ? p.n : `${p.m}/${p.n}`, (p.text || '(picture)').replace(/\s+/g, ' ').slice(0, 60)));
}

const cmd = {
  begin() {
    const left = list ? list.items.filter(i => !FINAL.includes(i.status)).length : 0;
    if (left && !opt.all) no(T.unfinished(left));
    if (list && list.items.length) { fs.mkdirSync(path.join(dir, 'done'), { recursive: true }); fs.renameSync(file, path.join(dir, 'done', `${key}-${Date.now()}.json`)); }
    list = { title: text(1) || T.untitled, at: new Date().toISOString(), meeting: room ? (room.open ? room.m : room.m + 1) : 0, items: [], skipped: {} };
    save(); console.log(T.begun(list.title));
  },
  add() {
    need(); const t = text(1); if (!t) no(T.noText);
    const n = list.items.reduce((a, i) => Math.max(a, i.n), 0) + 1;
    list.items.push({ n, text: t, note: str(opt.note), from: opt.from === undefined ? [] : nums(opt.from).map(message), status: 'noted', checks: [] });
    save(); say(n);
  },
  edit() {
    const i = live(pos[1]); if (str(opt.text)) i.text = str(opt.text); if (opt.note !== undefined) i.note = str(opt.note);
    if (opt.from !== undefined) i.from = [...new Set([...i.from, ...nums(opt.from).map(message)])];
    save(); say(i.n);
  },
  drop() { const i = live(pos[1]), why = text(2); if (!why) no(T.why); i.status = 'dropped'; i.why = why; save(); say(i.n); },
  skip() { need(); const k = message(pos[1]), why = text(2); if (!why) no(T.why); list.skipped[k] = why; save(); console.log(`${T.from} ${k}: ${why}`); },
  plan() {
    need(); closedRoom();
    const role = str(opt.role), f = str(opt.file), done = str(opt.done), its = nums(pos[1]).map(live);
    if (!role || !f || !done || !its.length) no(T.planNeeds);
    for (const i of its) if (!['noted', 'planned'].includes(i.status)) no(T.started(i.n));
    const other = list.items.find(i => i.file && i.status !== 'dropped' && !its.includes(i) && full(i.file) === full(f) && !same(i.role, role));
    if (other) no(T.fileTaken(f, other.role, other.n));
    for (const i of its) Object.assign(i, { role, file: f, done, status: 'planned' });
    save(); its.forEach(i => say(i.n));
  },
  fixed() {
    closedRoom(); const i = live(pos[1]); if (!['planned', 'failed'].includes(i.status)) no(T.notPlanned(i.n));
    if (!str(opt.result)) no(T.fixNeeds);
    i.result = str(opt.result); i.status = 'fixed'; save(); say(i.n);
  },
  check() {
    const i = live(pos[1]), by = str(opt.by), pass = str(opt.pass), fail = str(opt.fail), none = str(opt.none);
    if (i.status !== 'fixed') no(T.notFixed(i.n));
    if ([pass, fail, none].filter(Boolean).length !== 1 || (!none && !by)) no(T.checkNeeds);
    if (by && same(by, i.role)) no(T.self(i.n, i.role));
    i.checks.push({ by, ok: !!pass, text: pass || fail || none });
    i.status = pass ? 'passed' : none ? 'unchecked' : i.checks.filter(c => !c.ok).length >= MAX_CHECKS ? 'left' : 'failed';
    save(); say(i.n); if (i.status === 'left') console.log(T.left(i.n, MAX_CHECKS));
  },
  show() {
    need(); const its = list.items.filter(i => opt.all || i.status !== 'dropped');
    console.log(`# ${list.title}`); if (!its.length) return console.log(T.empty);
    for (const i of its) {
      console.log(`${i.n}. [${T.status[i.status]}] ${i.text}`);
      const c = i.checks[i.checks.length - 1];
      for (const [k, v] of [['note', i.note || i.why], ['role', i.role], ['file', i.file], ['done', i.done], ['result', i.result], ['check', c && `${c.by ? c.by + ': ' : ''}${c.text}`]]) if (v) console.log(`   ${T[k]}: ${v}`);
    }
    const c = { passed: 0, left: 0, unchecked: 0, dropped: 0, rest: 0 }; for (const i of list.items) c[i.status in c ? i.status : 'rest']++;
    console.log(T.counts(c));
  },
  audit() {
    need(); const gaps = lost();
    if (pos[1] !== 'list') for (const i of list.items) { const g = { noted: 'gapPlan', planned: 'gapFix', fixed: 'gapCheck', failed: 'gapFail' }[i.status]; if (g) gaps.push(T[g](i.n)); }
    gaps.forEach(g => console.log('- ' + g));
    console.log(gaps.length ? T.gaps(gaps.length) : pos[1] === 'list' ? T.readyList : T.ready);
    if (gaps.length) process.exitCode = 1;
  },
};
try {
  const f = Object.prototype.hasOwnProperty.call(cmd, pos[0] || '') && cmd[pos[0]];
  if (f) f(); else console.log(T.help);
} catch (e) { console.log((e instanceof Refused ? '' : 'Failed: ') + e.message); process.exitCode = 1; }
