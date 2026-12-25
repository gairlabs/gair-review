// The room, end to end: real processes, a fake transcript, a temporary data folder. Run with: npm test
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), crypto = require('crypto'), { spawn } = require('child_process'), test = require('node:test'), assert = require('node:assert');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gair-room-')), PORT = 47810 + Math.floor(Math.random() * 100) * 10;
process.env.GAIR_REVIEW_HOME = HOME; fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({ port: PORT }));
const L = require('../skills/gair-review/scripts/lib.js'), CLI = path.join(__dirname, '../skills/gair-review/scripts/room.js');
const kids = [], wait = ms => new Promise(d => setTimeout(d, ms));
const until = async (f, what) => { const t = Date.now(); let v; while (!(v = await f())) { if (Date.now() - t > 20000) assert.fail('timed out: ' + what); await wait(50); } return v; };
const start = (who, a) => spawn(process.execPath, [CLI, ...a], { cwd: HOME, env: { ...process.env, CLAUDE_CODE_HOST_SESSION_ID: who, CLAUDE_CODE_SESSION_ID: '' } });
const run = (who, a, input) => new Promise(d => { const c = start(who, a); let out = ''; c.stdout.on('data', x => out += x); c.stderr.on('data', x => out += x); c.on('close', code => d({ ok: code === 0, out })); c.stdin.end(input || ''); });
const good = async p => { const r = await p; assert.ok(r.ok, r.out); return r.out; }, bad = async (p, re) => { const r = await p; assert.ok(!r.ok, r.out); assert.match(r.out, re); };
const say = (who, n, text = 'ok', ...x) => run(who, ['say', 'aa', '--to', String(n), ...x, '--stdin'], text);
function watcher(who, room) { const c = start(who, ['watch', room]), w = { out: '', ended: false }; c.stdout.on('data', d => w.out += d); c.on('close', () => w.ended = true); kids.push(c); return w; }
const tr = path.join(HOME, 'talk.jsonl'), human = (content, x = {}) => fs.appendFileSync(tr, JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { content }, uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), ...x }) + '\n');
const posts = id => L.readAll(L.room(id)), texts = id => L.meeting(posts(id)).posts.filter(p => p.kind === 'say').map(p => p.text);
const server = () => L.readJson(path.join(HOME, 'server.json'), {});
test.after(async () => { for (const k of kids) k.kill(); try { process.kill(server().pid); } catch {} await wait(400); fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

test('roles', async () => {
  await bad(run('h', ['new', 'aa', '--role', 'Lead=me']), /at least two/); await bad(run('h', ['new', '../x', '--role', 'Lead=me', '--role', 'A=a']), /room id/);
  await bad(run('', ['new', 'aa', '--role', 'Lead=me', '--role', 'A=a']), /needs a session id/); await bad(run('h', ['new', 'aa', '--role', 'Lead=me', '--role', 'lead=a']), /unique/);
  await good(run('h', ['new', 'aa', '--name', 'Room A', '--role', 'Lead=me', '--role', 'Design=a', '--role', 'Calc=b']));
  assert.match(await good(run('h', ['role', 'aa', '--role', 'Check=c|finds mistakes', '--role', 'Design=|shape'])), /Design \| a \| shape[\s\S]*Check \| c \| finds mistakes/);
  await bad(run('a', ['role', 'aa', '--role', 'Design=z']), /Only Lead/); await bad(run('h', ['role', 'aa', '--role', 'New=']), /session id/); await bad(run('a', ['open', 'aa']), /Only Lead/); await bad(run('x', ['open', 'aa']), /no role/);
  assert.match(await good(run('h', ['here'])), /role: Lead \| closed/);
});
test('the room', async t => {
  human('said earlier'); human('Review mode');
  const o = await good(run('h', ['open', 'aa', '--transcript', tr])); assert.ok(o.includes(`http://localhost:${PORT}/#aa`) && o.includes('Design (shape), Calc, Check (finds mistakes)'), o);
  await bad(run('h', ['role', 'aa', '--role', 'Calc=z']), /open/);
  const W = [watcher('h', 'aa'), ...['a', 'b', 'c'].map(x => watcher(x, 'aa'))]; await until(() => L.present(L.room('aa')).length === 4, 'all listening');
  const words = 'First "quoted" $money `tick` it\'s\nsecond line', PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.randomBytes(180000)]);
  await t.test('hears exactly what the user typed', async () => {
    human(words); await until(() => W.slice(1).every(w => w.out.includes('Message 1')), 'message 1');
    assert.deepStrictEqual(texts('aa'), [words]); assert.ok(!W[0].out.includes('Message 1'), 'the lead is not woken by its own user');
  });
  await t.test('one role answers', async () => {
    const r = await Promise.all(['a', 'b', 'c'].map(x => say(x, 1))); assert.strictEqual(r.filter(x => x.ok).length, 1);
    const first = 'abc'[r.findIndex(x => x.ok)], other = first === 'a' ? 'b' : 'a';
    await bad(say(other, 1), /already answered message 1/); await good(say(other, 1, 'wrong value', '--fix')); await good(say('h', 1)); await good(say(first, 1)); await bad(say(first, 1), /No more answers/);
    await bad(say(first, 1, 'x'.repeat(401)), /401 characters/);
  });
  await t.test('pictures and queued messages arrive, other text does not', async () => {
    human([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } }, { type: 'text', text: '<system-reminder>\nx\n</system-reminder>' }, { type: 'text', text: 'see picture' }]);
    fs.appendFileSync(tr, JSON.stringify({ type: 'attachment', uuid: 'q', timestamp: new Date().toISOString(), attachment: { type: 'queued_command', prompt: 'Calc, is the design heavy?', source_uuid: 'q1', origin: { kind: 'human' } } }) + '\n');
    human('from another session', { origin: { kind: 'peer' } }); human('Everyone, one worry each');
    await until(() => texts('aa').length === 4, 'four messages'); assert.deepStrictEqual(texts('aa').slice(1), ['see picture', 'Calc, is the design heavy?', 'Everyone, one worry each']);
    assert.ok(fs.readFileSync(path.join(HOME, 'rooms/aa/photos/1-2-1.png')).equals(PNG)); await until(() => W[1].out.includes('1-2-1.png'), 'picture path');
  });
  await t.test('addressed roles may answer, others may not', async () => {
    await good(say('c', 3)); await good(say('b', 3)); await bad(say('a', 3), /already answered/); for (const x of ['a', 'b', 'c']) await good(say(x, 4));
  });
  await t.test('many writers at once do not damage the log', async () => {
    await Promise.all(Array.from({ length: 16 }, (_, i) => say('habc'[i % 4], 1 + (i >> 2), 'y'.repeat(200))));
    const raw = fs.readFileSync(path.join(HOME, 'rooms/aa/log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); assert.ok(raw.every((p, i) => p.seq === i + 1));
  });
  await t.test('the page is only for this computer', async () => {
    const req = (m, p, h = {}, b) => new Promise((d, no) => { const q = http.request({ host: '127.0.0.1', port: PORT, method: m, path: p, headers: { host: `localhost:${PORT}`, ...h } }, r => { let s = ''; r.on('data', x => s += x).on('end', () => d({ code: r.statusCode, s })); }); q.on('error', no); q.end(b); });
    const token = /ROOM_TOKEN="(\w+)"/.exec((await req('GET', '/')).s)[1], J = JSON.stringify({ text: 'from the page' });
    assert.strictEqual((await req('POST', '/say/aa', { 'x-room-token': token }, J)).code, 200); await until(() => W[0].out.includes('from the page'), 'the lead hears the page');
    for (const [h, m = 'POST'] of [[{}], [{ 'x-room-token': token, origin: 'http://evil.test' }], [{ 'x-room-token': token, host: 'evil.test' }], [{ host: 'evil.test' }, 'GET']]) assert.strictEqual((await req(m, m === 'GET' ? '/rooms' : '/say/aa', h, m === 'GET' ? undefined : J)).code, 403);
    assert.strictEqual((await req('GET', '/photo/aa/..%2f..%2froom.json')).code, 404);
  });
  await t.test('the page server comes back if it dies', async () => {
    const pid = server().pid; process.kill(pid); human('while it was down');
    await until(() => texts('aa').includes('while it was down'), 'message after restart'); assert.notStrictEqual(server().pid, pid); assert.strictEqual(texts('aa').filter(x => x === words).length, 1);
  });
  await t.test('only the bare phrase closes it', async () => {
    human('Start work on the lid first'); await until(() => texts('aa').includes('Start work on the lid first'), 'the long sentence is a message'); assert.ok(L.meeting(posts('aa')).open);
    human('OK, start work!'); await until(() => W.every(w => w.ended && w.out.includes('Closed')), 'everyone stops'); await bad(say('a', 1), /closed/); assert.match(await good(run('h', ['read', 'aa'])), /see picture/);
  });
  await t.test('after closing by itself it continues where the user continued', async () => {
    await good(run('h', ['open', 'aa', '--transcript', tr])); L.closeRoom(L.room('aa'), L.AUTO, 'test'); await wait(20); human('after the break');
    await good(run('h', ['open', 'aa', '--transcript', tr])); await until(() => texts('aa').includes('after the break'), 'message after the break'); await good(run('h', ['close', 'aa']));
  });
});
test('phrases', () => {
  for (const s of ['start work', 'Start work.', 'ok start work', "Let's start work now"]) assert.ok(L.isPhrase(s, 'start work'), s);
  for (const s of ['start working', 'start work on 3', 'do not start work', 'when do we start work?x']) assert.ok(!L.isPhrase(s, 'start work'), s);
  assert.ok(L.isPhrase('작업시작', '작업시작') && !L.isPhrase('작업시작하면 이것부터', '작업시작'));
  assert.ok(L.toAll('Everyone, thoughts?') && L.toAll('all of you') && !L.toAll('change them all to 120'));
  assert.ok(L.addressed('Design, move it', 'Design') && L.addressed('ask @design', 'Design') && !L.addressed('the design looks off', 'Design') && !L.addressed('redesign: no', 'Design'));
});
