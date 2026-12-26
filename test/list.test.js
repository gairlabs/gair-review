// The review list: statuses, refusals and the audit. Run with: npm test
const fs = require('fs'), path = require('path'), os = require('os'), { spawn, spawnSync } = require('child_process'), test = require('node:test'), assert = require('node:assert');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gair-list-')), CLI = path.join(__dirname, '../skills/gair-review/scripts/list.js');
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
const run = (id, args, { input, env = {} } = {}) => { const r = spawnSync(process.execPath, [CLI, ...args], { input, encoding: 'utf8', cwd: HOME, env: { ...process.env, GAIR_REVIEW_HOME: HOME, GAIR_REVIEW_LANG: '', GAIR_REVIEW_LIST: id, CLAUDE_CODE_HOST_SESSION_ID: '', ...env } }); return { ok: r.status === 0, out: r.stdout + r.stderr }; };
const good = r => { assert.ok(r.ok, r.out); return r.out; }, bad = (r, re) => { assert.ok(!r.ok, r.out); assert.match(r.out, re); };

test('a point goes from noted to passed', () => {
  const l = (...a) => run('a', a);
  bad(l('add', 'x'), /no list yet/);
  good(l('begin', 'Lamp')); good(run('a', ['add', '--stdin'], { input: 'It\'s "too" $small `here`\n' }));
  bad(l('fixed', '1', '--result', 'x'), /no plan/); bad(l('plan', '1', '--role', 'Design', '--file', 'a.md'), /needs --role/);
  good(l('plan', '1', '--role', 'Design', '--file', 'a.md', '--done', '120 mm'));
  bad(l('check', '1', '--by', 'Reviewer', '--pass', 'x'), /nothing to check/); bad(l('fixed', '1'), /--result/); bad(l('fixed', '1', '--result'), /needs a value/);
  good(l('fixed', '1', '--result', '120.0 mm'));
  bad(l('audit'), /item 1 has not been checked/);
  bad(l('check', '1', '--by', 'design', '--pass', 'x'), /cannot check it/);
  bad(l('check', '1', '--pass', 'x'), /--by ROLE/); bad(l('check', '1', '--by', 'Reviewer', '--pass'), /--pass needs a value/);
  good(l('check', '1', '--by', 'Reviewer', '--pass', 'measured'));
  assert.match(good(l('audit')), /Ready to report/);
  const s = good(l('show')); assert.ok(s.includes('It\'s "too" $small `here`') && s.includes('passed 1,'), s);
});
test('one file has one owner', () => {
  const l = (...a) => run('b', a), plan = (n, role, file) => l('plan', n, '--role', role, '--file', file, '--done', 'd');
  good(l('begin', 'b')); for (const t of ['one', 'two', 'three']) good(l('add', t));
  good(plan('1', 'Design', 'sub/a.md')); bad(plan('2', 'Calc', './sub/../sub/a.md'), /already belongs to Design/);
  good(plan('2', 'design', 'sub/a.md')); good(plan('1,2', 'Calc', 'sub/a.md')); good(plan('3', 'Design', 'b.md'));
  good(l('drop', '3', 'not needed')); bad(l('edit', '3', '--text', 'x'), /dropped/); good(l('add', 'four'));
  const s = good(l('show')); assert.match(s, /3\. \[dropped\] three\n   why: not needed/); assert.match(s, /4\. \[noted\] four/);
  bad(plan('4', 'Lead', 'sub'), /already belongs to Calc/); if (process.platform === 'win32') bad(plan('4', 'Lead', 'x.md, ' + path.join(HOME, 'sub/a.md').replace(/^(\w):/, '/$1').replace(/\\/g, '/')), /already belongs to Calc/); bad(plan('4', 'Lead', 'c.md, sub/a.md'), /already belongs/); good(plan('4', 'Lead', 'c.md, d.md')); bad(plan('1,2', 'Calc', 'd.md'), /already belongs to Lead/);
});
test('two failed checks end as not solved', () => {
  const l = (...a) => run('c', a);
  good(l('begin', 'c')); good(l('add', 'gap')); good(l('plan', '1', '--role', 'A', '--file', 'f', '--done', '1.0'));
  good(l('fixed', '1', '--result', '0.4')); good(l('check', '1', '--by', 'R', '--fail', 'should be 1.0')); bad(l('audit'), /fixed again/);
  good(l('fixed', '1', '--result', '0.9')); assert.match(good(l('check', '1', '--by', 'R', '--fail', 'still wrong')), /not solved/);
  bad(l('fixed', '1', '--result', 'x'), /already fixed/); good(l('audit'));
  const s = good(l('show')); assert.ok(s.includes('check: R, failed: should be 1.0') && s.includes('check: R, failed: still wrong'), s);
});
test('skipping the review is allowed but visible', () => {
  const l = (...a) => run('d', a);
  good(l('begin', 'd')); good(l('add', 'typo')); good(l('plan', '1', '--role', 'Lead', '--file', 'f', '--done', 'gone')); good(l('fixed', '1', '--result', 'gone'));
  good(l('check', '1', '--none', 'one word')); assert.match(good(l('show')), /\[not reviewed\] typo[\s\S]*not reviewed 1/);
});
test('an unfinished list is not thrown away by accident', () => {
  const l = (...a) => run('e', a);
  good(l('begin', 'e')); good(l('add', 'x')); bad(l('begin', 'e2'), /1 unfinished/); good(l('begin', 'e2', '--all'));
  assert.strictEqual(fs.readdirSync(path.join(HOME, 'lists/done')).filter(f => f.startsWith('e-')).length, 1);
});
test('messages from the room cannot get lost', () => {
  const dir = path.join(HOME, 'rooms/lamp'), post = p => fs.appendFileSync(path.join(dir, 'log.jsonl'), JSON.stringify(p) + '\n');
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'room.json'), JSON.stringify({ host: 'Lead', roles: [{ name: 'Lead', session: 'h' }, { name: 'A', session: 'a' }] }));
  const l = (...a) => run('f', a, { env: { CLAUDE_CODE_HOST_SESSION_ID: 'h' } });
  post({ kind: 'open', m: 1 }); post({ kind: 'say', m: 1, n: 1, text: 'old review' }); post({ kind: 'close', m: 1 });
  good(l('begin', 'f')); post({ kind: 'open', m: 2 }); for (const [i, t] of ['wider', 'why blue?', 'higher'].entries()) post({ kind: 'say', m: 2, n: i + 1, text: t });
  const first = good(l('add', 'wider', '--from', '1')); assert.ok(first.includes('message 2: "why blue?"') && !first.includes('message 1:'), first); good(l('skip', '2', 'question')); bad(l('add', 'x', '--from', '9'), /no message 9/); bad(l('skip', '3'), /Say why/);
  bad(l('plan', '1', '--role', 'A', '--file', 'f', '--done', 'd'), /still open/);
  const a = l('audit', 'list'); bad(a, /message 3: "higher"[\s\S]*1 message\(s\) not on the list/); assert.ok(!a.out.includes('old review') && !a.out.includes('no plan'), a.out);
  post({ kind: 'close', m: 2 }); post({ kind: 'open', m: 3 }); post({ kind: 'say', m: 3, n: 1, text: 'after a break' }); post({ kind: 'close', m: 3 });
  bad(l('audit', 'list'), /message 2\/3:[\s\S]*message 1:/); good(l('add', 'higher', '--from', '2/3')); good(l('edit', '1', '--from', '1'));
  assert.match(good(l('audit', 'list')), /Every message is on the list/);
  good(run('g', ['begin', 'g'])); bad(run('g', ['add', 'x', '--from', '1']), /not the lead/); assert.match(good(run('g', ['audit', 'list'])), /no room to compare with/);
});
test('a point that comes up again starts over', () => {
  const l = (...a) => run('h', a);
  good(l('begin', 'h')); good(l('add', 'handle 120')); good(l('plan', '1', '--role', 'A', '--file', 'f', '--done', '120')); good(l('fixed', '1', '--result', '120')); good(l('check', '1', '--by', 'R', '--pass', 'ok'));
  assert.match(good(l('edit', '1', 'handle 140, not 120')), /starts again[\s\S]*Item 1: noted/); bad(l('audit'), /item 1 has no plan/); assert.match(good(l('show')), /handle 140, not 120/);
  assert.match(good(l('show')), /check: \(before it changed\) R, passed: ok/);
  bad(l('edit', '1'), /what to change/); good(run('h', ['edit', '1', '--stdin'], { input: 'handle 150' })); assert.match(good(l('show')), /handle 150/);
});
test('nothing is lost silently', async () => {
  const l = (...a) => run('i', a);
  good(l('begin', 'i')); bad(l('add', 'x', '--notes', 'blue'), /no option --notes/); bad(l('add', 'x', '--note'), /needs a value/); bad(l('add', 'x', '--note', ' '), /needs a value/); bad(l('add', 'x', '--Note', 'blue'), /no option --Note/); bad(l('add', 'x', '--note', 'a', '--note', 'b'), /given twice/); bad(run('i', ['add', 'x', '--stdin'], { input: 'y' }), /came in twice/); good(l('add', 'x', '--note=blue')); assert.match(good(l('show')), /note: blue/);
  good(l('plan', '1', '--role', 'A', '--file', 'f', '--done', 'd')); good(l('fixed', '1', '--result', 'r')); good(l('check', '1,1', '--by', 'R', '--fail', 'no')); good(l('fixed', '1', '--result', 'r2')); bad(l('check', '1', '--none', 'small'), /cannot go out unreviewed/);
  const env = { ...process.env, GAIR_REVIEW_HOME: HOME, GAIR_REVIEW_LANG: '', GAIR_REVIEW_LIST: 'i', CLAUDE_CODE_HOST_SESSION_ID: '' };
  await Promise.all(Array.from({ length: 8 }, (_, i) => new Promise(d => spawn(process.execPath, [CLI, 'add', 'p' + i], { env }).on('close', d)))); // at the same time
  const slow = spawn(process.execPath, [CLI, 'add', '--stdin'], { env }), done = new Promise(d => slow.on('close', d)); await new Promise(d => setTimeout(d, 1500)); good(l('add', 'fast one')); slow.stdin.end('slow one'); await done; // text that arrives late
  const s = good(l('show')); for (const t of [...Array.from({ length: 8 }, (_, i) => 'p' + i), 'fast one', 'slow one']) assert.ok(s.includes(t), s);
});
test('the list finds its room', () => {
  const mk = (id, sid) => { const d = path.join(HOME, 'rooms', id); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'room.json'), JSON.stringify({ host: 'Lead', roles: [{ name: 'Lead', session: sid }, { name: 'Design', session: 'x' + id }] })); return (...ps) => ps.forEach(p => fs.appendFileSync(path.join(d, 'log.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...p }) + '\n')); };
  const env = { CLAUDE_CODE_HOST_SESSION_ID: 'j' }, l = (...a) => run('j', a, { env });
  mk('aaa', 'j'); const post = mk('zzz', 'j'); post({ kind: 'open', m: 1 }, { kind: 'say', m: 1, n: 1, text: 'too wide' }, { kind: 'close', m: 1 });
  assert.match(good(l('begin', 'late')), /Includes 1 message/); bad(l('audit', 'list'), /message 1: "too wide"/); // started after the meeting, and "aaa" is empty
  bad(run('j', ['audit', 'list']), /too wide/); good(l('add', 'too wide', '--from', '1')); // also without the session id
  bad(l('plan', '1', '--role', 'Design role', '--file', 'f', '--done', 'd'), /not a role in this room/); good(l('plan', '1', '--role', 'design', '--file', 'f', '--done', 'd')); good(l('fixed', '1', '--result', 'r'));
  bad(l('check', '1', '--by', 'The Design', '--pass', 'x'), /not a role/); good(l('check', '1', '--by', 'fresh agent', '--pass', 'x')); good(l('audit'));
  assert.ok(!good(l('begin', 'next')).includes('Includes')); good(l('audit', 'list')); // the same meeting does not come back
  const again = (m, ...texts) => post({ kind: 'open', m }, ...texts.map((text, i) => ({ kind: 'say', m, n: i + 1, text })), { kind: 'close', m });
  again(2, 'too dark', 'too heavy'); assert.match(good(l('begin', 'third')), /Includes 2 message/); good(l('add', 'too dark', '--from', '1')); // no --all needed: the new list takes them
  bad(l('begin', 'fourth'), /1 unfinished item/); good(l('begin', 'fourth', '--all')); bad(l('audit', 'list'), /too dark[\s\S]*too heavy/); good(l('skip', '1', 'x')); good(l('skip', '2', 'x'));
  mk('new', 'j')({ kind: 'open', m: 1 }, { kind: 'say', m: 1, n: 1, text: 'other room' }, { kind: 'close', m: 1 }); assert.match(good(l('audit', 'list')), /room new was also used/); // a second room is mentioned
  assert.match(good(l('begin', 'fifth')), /Includes 1 message/); good(l('skip', '1', 'x')); good(l('begin', 'sixth')); again(3, 'back in zzz'); bad(l('audit', 'list'), /back in zzz/);
  fs.rmSync(path.join(HOME, 'rooms/zzz'), { recursive: true }); bad(l('audit', 'list'), /cannot be read/); bad(l('add', 'x', '--from', '1'), /cannot be read/);
});
test('Korean output', () => {
  const l = (...a) => run('k', a, { env: { GAIR_REVIEW_LANG: 'ko' } });
  good(l('begin', '등기구')); assert.match(good(l('add', '손잡이 120')), /1번: 적음/); bad(l('audit'), /배정 안 함/);
});
