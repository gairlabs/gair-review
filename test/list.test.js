// The review list: statuses, refusals and the audit. Run with: npm test
const fs = require('fs'), path = require('path'), os = require('os'), { spawnSync } = require('child_process'), test = require('node:test'), assert = require('node:assert');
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
  bad(l('check', '1', '--by', 'Reviewer', '--pass', 'x'), /nothing to check/); bad(l('fixed', '1'), /--result/);
  good(l('fixed', '1', '--result', '120.0 mm'));
  bad(l('audit'), /item 1 has not been checked/);
  bad(l('check', '1', '--by', 'design', '--pass', 'x'), /cannot check it/);
  bad(l('check', '1', '--pass', 'x'), /--by ROLE/); bad(l('check', '1', '--by', 'Reviewer', '--pass'), /--by ROLE/);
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
  assert.match(good(l('show', '--all')), /4\. \[noted\] four/);
});
test('two failed checks end as not solved', () => {
  const l = (...a) => run('c', a);
  good(l('begin', 'c')); good(l('add', 'gap')); good(l('plan', '1', '--role', 'A', '--file', 'f', '--done', '1.0'));
  good(l('fixed', '1', '--result', '0.4')); good(l('check', '1', '--by', 'R', '--fail', 'should be 1.0')); bad(l('audit'), /fixed again/);
  good(l('fixed', '1', '--result', '0.9')); assert.match(good(l('check', '1', '--by', 'R', '--fail', 'still wrong')), /not solved/);
  bad(l('fixed', '1', '--result', 'x'), /no plan/); good(l('audit'));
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
  good(l('add', 'wider', '--from', '1')); good(l('skip', '2', 'question')); bad(l('add', 'x', '--from', '9'), /no message 9/); bad(l('skip', '3'), /Say why/);
  bad(l('plan', '1', '--role', 'A', '--file', 'f', '--done', 'd'), /still open/);
  const a = l('audit', 'list'); bad(a, /message 3 is not on the list: "higher"/); assert.ok(!a.out.includes('old review') && !a.out.includes('no plan'), a.out);
  post({ kind: 'close', m: 2 }); post({ kind: 'open', m: 3 }); post({ kind: 'say', m: 3, n: 1, text: 'after a break' }); post({ kind: 'close', m: 3 });
  bad(l('audit', 'list'), /message 2\/3[\s\S]*message 1 is not/); good(l('add', 'higher', '--from', '2/3')); good(l('edit', '1', '--from', '1'));
  assert.match(good(l('audit', 'list')), /Every message is on the list/);
  bad(run('g', ['begin', 'g'], {}).ok ? run('g', ['add', 'x', '--from', '1']) : { ok: true, out: 'begin failed' }, /not the lead/);
});
test('Korean output', () => {
  const l = (...a) => run('k', a, { env: { GAIR_REVIEW_LANG: 'ko' } });
  good(l('begin', '등기구')); assert.match(good(l('add', '손잡이 120')), /1번: 적음/); bad(l('audit'), /배정 안 함/);
});
