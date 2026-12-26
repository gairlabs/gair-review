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
function watcher(who, room, ...x) { const c = start(who, ['watch', room, ...x]), w = { out: '', ended: false }; c.stdout.on('data', d => w.out += d); c.on('close', () => w.ended = true); kids.push(c); return w; }
const tr = path.join(HOME, 'talk.jsonl'), human = (content, x = {}) => fs.appendFileSync(tr, JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { content }, uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), ...x }) + '\n');
const posts = id => L.readAll(L.room(id)), texts = id => L.meeting(posts(id)).posts.filter(p => p.kind === 'say').map(p => p.text);
const server = () => L.readJson(path.join(HOME, 'server.json'), {});
test.after(async () => { for (const k of kids) k.kill(); try { process.kill(server().pid); } catch {} await wait(400); fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

test('roles', async () => {
  await bad(run('h', ['new', 'aa', '--role', 'Lead=me']), /at least two/); await bad(run('h', ['new', '../x', '--role', 'Lead=me', '--role', 'A=a']), /room id/);
  await bad(run('', ['new', 'aa', '--role', 'Lead=me', '--role', 'A=a']), /needs a session id/); await bad(run('h', ['new', 'aa', '--role', 'Lead=me', '--role', 'lead=a']), /unique/);
  await good(run('h', ['new', 'aa', '--name', 'Room A', '--role', 'Lead=me', '--role', 'Design=a', '--role', 'Calc=b']));
  assert.match(await good(run('h', ['role', 'aa', '--role', 'Check=c|finds mistakes', '--role', 'Design=|shape'])), /Design \| a \| shape[\s\S]*Check \| c \| finds mistakes/);
  await bad(run('a', ['role', 'aa', '--role', 'Design=z']), /Only Lead/); await bad(run('h', ['role', 'aa', '--role', 'New=']), /session id/); await good(run('h', ['role', 'aa', '--role', 'Extra=e'])); assert.ok(!(await good(run('h', ['role', 'aa', '--remove', 'Extra']))).includes('Extra')); await bad(run('h', ['role', 'aa', '--remove', 'Lead']), /cannot be removed/); await bad(run('h', ['role', 'aa', '--roles', 'x']), /no option --roles/); await bad(run('h', ['role', 'aa', '--Remove', 'Calc']), /no option --Remove/);
  await bad(run('a', ['open', 'aa']), /Only Lead/); await bad(run('x', ['open', 'aa']), /no role/);
  assert.match(await good(run('h', ['here'])), /role: Lead \| closed[\s\S]*session id: h/);
});
test('the room', async t => {
  human('said earlier'); human('Review mode'); human('typed before it opened'); human('is review mode on yet?');
  const o = await good(run('h', ['open', 'aa', '--transcript', tr])); assert.ok(o.includes(`http://127.0.0.1:${PORT}/#aa`) && o.includes('- Design: shape') && !o.includes('join message') && o.includes('Includes 2 message(s)'), o);
  await until(() => texts('aa').length === 2, 'messages from before'); assert.deepStrictEqual(texts('aa'), ['typed before it opened', 'is review mode on yet?']);
  await bad(run('h', ['role', 'aa', '--role', 'Calc=z']), /open/);
  await bad(run('a', ['ask', 'aa', '1', 'Check']), /Only Lead/); await bad(run('h', ['ask', 'aa', '9', 'Check']), /No message number 9/); await bad(run('h', ['ask', 'aa', '1', 'Nobody']), /No role called nobody/); await bad(run('h', ['ask', 'aa']), /which role/);
  const away = await good(run('h', ['ask', 'aa', '1', 'check'])); assert.match(away, /Not listening yet: Check\. Send this message, unchanged, to c\.[\s\S]*watch aa/);
  const W = [watcher('h', 'aa'), ...['a', 'b', 'c'].map(x => watcher(x, 'aa'))]; await until(() => L.present(L.room('aa')).length === 4, 'all listening');
  await until(() => W[3].out.includes('typed before it opened'), 'a question waits for the role'); const calm = async (w, x) => { await wait(700); assert.ok(!w.out.includes(x), w.out); };
  const words = 'First "quoted" $money `tick` it\'s\nsecond line', PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.randomBytes(180000)]);
  await t.test('only the role that is called wakes up, and gets the exact words', async () => {
    human(words); await until(() => texts('aa').length === 3, 'message 3'); assert.deepStrictEqual(texts('aa').slice(2), [words]);
    await calm(W[1], 'Message'); assert.match(await good(run('h', ['ask', 'aa', '3', 'Design'])), /^Design got message 3\.\s*$/);
    assert.ok(W[1].out.includes('Message 3') && W[1].out.includes(words) && W[1].out.includes('1. typed before it opened'), W[1].out);
    await good(run('h', ['ask', 'aa', '3', 'Design'])); await wait(500); assert.strictEqual(W[1].out.split('Message 3').length, 2, 'not twice'); for (const w of [W[0], W[2], W[3]]) await calm(w, 'Message 3');
  });
  await t.test('one role answers', async () => {
    const r = await Promise.all(['a', 'b'].map(x => say(x, 2))); assert.strictEqual(r.filter(x => x.ok).length, 1); await bad(say('a', 1), /Message 1 is with Check/);
    await good(say('a', 3)); await until(() => /Answers[\s\S]*Message 3, Design/.test(W[0].out), 'the lead hears the answer'); await calm(W[2], 'Message 3');
    await bad(say('b', 3), /already answered message 3/); await good(say('b', 3, 'wrong value', '--fix')); await good(say('h', 3)); await good(say('a', 3)); await bad(say('a', 3), /No more answers/);
    await bad(say('a', 3, 'x'.repeat(401)), /401 characters/);
  });
  await t.test('pictures and queued messages arrive, other text does not', async () => {
    human([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } }, { type: 'text', text: '<system-reminder>\nx\n</system-reminder>' }, { type: 'text', text: 'see picture' }]);
    fs.appendFileSync(tr, JSON.stringify({ type: 'attachment', uuid: 'q', timestamp: new Date().toISOString(), attachment: { type: 'queued_command', prompt: 'Calc, is the design heavy?', source_uuid: 'q1', origin: { kind: 'human' } } }) + '\n');
    human('from another session', { origin: { kind: 'peer' } }); human('Everyone, one worry each');
    await until(() => texts('aa').length === 6, 'six messages'); assert.deepStrictEqual(texts('aa').slice(3), ['see picture', 'Calc, is the design heavy?', 'Everyone, one worry each']);
    assert.ok(fs.readFileSync(path.join(HOME, 'rooms/aa/photos/1-4-1.png')).equals(PNG)); await good(run('h', ['ask', 'aa', '4', 'Design'])); await until(() => W[1].out.includes('1-4-1.png'), 'picture path');
    await until(() => W[2].out.includes('Calc, is the design heavy?'), 'a named role wakes by itself'); await calm(W[3], 'Message 6'); assert.ok(!W[3].out.includes('Message 5'));
    await good(run('h', ['ask', 'aa', '6', 'all'])); await until(() => W.slice(1).every(w => w.out.includes('Message 6')), 'everyone');
  });
  await t.test('addressed roles may answer, others may not', async () => {
    await good(say('c', 5)); await good(say('b', 5)); await bad(say('a', 5), /already answered/); for (const x of ['a', 'b', 'c']) await good(say(x, 6));
  });
  await t.test('many writers at once do not damage the log', async () => {
    await Promise.all(Array.from({ length: 16 }, (_, i) => say('habc'[i % 4], 1 + (i >> 2), 'y'.repeat(200))));
    const raw = fs.readFileSync(path.join(HOME, 'rooms/aa/log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); assert.ok(raw.every((p, i) => p.seq === i + 1));
  });
  await t.test('the page is only for this computer', async () => {
    const req = (m, p, h = {}, b) => new Promise((d, no) => { const q = http.request({ host: '127.0.0.1', port: PORT, method: m, path: p, headers: { host: `localhost:${PORT}`, ...h } }, r => { let s = ''; r.on('data', x => s += x).on('end', () => d({ code: r.statusCode, s })); }); q.on('error', no); q.end(b); });
    const k = L.key(), key = { 'x-room-key': k }, page = await req('GET', '/'); assert.ok(page.code === 200 && k.length === 24 && !page.s.includes(k)); assert.ok((await good(run('h', ['open', 'aa', '--transcript', tr]))).includes('/#aa.' + k));
    for (const p of ['/rooms', '/events/aa', '/photo/aa/1-4-1.png']) { assert.strictEqual((await req('GET', p)).code, 403, p); assert.strictEqual((await req('GET', p + '?k=wrong')).code, 403, p); } assert.strictEqual((await req('GET', '/photo/aa/1-4-1.png?k=' + k)).code, 200);
    const J = JSON.stringify({ text: 'from the page' });
    assert.strictEqual((await req('POST', '/say/aa', key, J)).code, 200); await until(() => W[0].out.includes('from the page'), 'the lead hears the page');
    for (const [h, m = 'POST'] of [[{}], [{ ...key, origin: 'http://evil.test' }], [{ ...key, host: 'evil.test' }], [{ ...key, host: 'evil.test' }, 'GET'], [{ ...key, 'sec-fetch-site': 'cross-site' }, 'GET']]) assert.strictEqual((await req(m, m === 'GET' ? '/rooms' : '/say/aa', h, m === 'GET' ? undefined : J)).code, 403);
    assert.strictEqual((await req('GET', '/photo/aa/..%2f..%2froom.json', key)).code, 404); assert.strictEqual((await req('GET', '/', { 'sec-fetch-site': 'cross-site' })).code, 200);
    const big = await req('POST', '/say/aa', key, Buffer.alloc(46e6, 97)); assert.strictEqual(big.code, 409); assert.match(big.s, /too large/);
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
    await good(run('h', ['open', 'aa', '--transcript', tr])); await until(() => texts('aa').includes('after the break'), 'message after the break');
    const once = watcher('h', 'aa', '--once'); await until(() => L.present(L.room('aa')).includes('Lead'), 'listening'); L.addSay(L.room('aa'), { text: 'one more', via: 'page' }); await until(() => once.ended, 'ends after one message'); assert.ok(once.out.includes('one more') && once.out.includes('ask aa'), once.out);
    await bad(run('h', ['delete', 'aa', '--yes']), /open/); await good(run('h', ['close', 'aa'])); assert.match(await good(run('h', ['delete', 'aa'])), /cannot be undone/); assert.ok(fs.existsSync(path.join(HOME, 'rooms/aa')));
    await bad(run('a', ['delete', 'aa', '--yes']), /Only Lead/); await good(run('h', ['delete', 'aa', '--yes'])); await bad(run('h', ['open', 'aa']), /No such room/);
  });
});
test('roles that do not answer, and a room that is deleted', async () => {
  await good(run('h', ['new', 'bb', '--role', 'Lead=h', '--role', 'Design=a', '--role', 'Calc=b'])); const f = path.join(HOME, 'rooms/bb/room.json'); L.writeJson(f, { ...L.readJson(f), digestMaxSec: 4, settleSec: 0 });
  const t2 = path.join(HOME, 't2.jsonl'); fs.writeFileSync(t2, ''); await good(run('h', ['open', 'bb', '--transcript', t2])); const r = L.room('bb'), W = ['h', 'a', 'b'].map(x => watcher(x, 'bb')); await until(() => L.present(r).length === 3, 'all listening');
  const long = 'z'.repeat(300) + ' end'; L.addSay(r, { text: 'one', via: 'chat' }); await good(run('h', ['ask', 'bb', '1', 'all'])); L.addReply(r, 'Design', 1, long, false);
  await wait(800); assert.ok(!W[0].out.includes('Design: '), 'waits for Calc'); await until(() => W[0].out.includes('no answer yet from Calc'), 'the lead is told who is silent'); assert.ok(W[0].out.includes(long), 'the answer in full');
  const again = await good(run('h', ['ask', 'bb', '1', 'Calc'])); assert.match(again, /has not answered: Calc[\s\S]*one\nTo answer: .*say bb --to 1/);
  L.addSay(r, { text: 'two', via: 'chat' }); await good(run('h', ['ask', 'bb', '2', 'all'])); L.addReply(r, 'Design', 2, 'just in time', false); await good(run('h', ['close', 'bb'])); await until(() => W.every(w => w.ended), 'all stop'); assert.ok(W[0].out.includes('just in time'), 'an answer that waited is not lost');
  await good(run('h', ['open', 'bb', '--transcript', t2])); L.addSay(r, { text: 'three', via: 'chat' }); await good(run('h', ['ask', 'bb', '1', 'Design'])); const w = watcher('a', 'bb'); await until(() => w.out.includes('three'), 'message 1 of the new meeting'); assert.ok(w.out.includes('read bb --all'));
  await good(run('h', ['close', 'bb'])); await good(run('h', ['delete', 'bb', '--yes'])); await bad(run('h', ['new', 'bb', '--role', 'Lead=h', '--role', 'Design=a']), /was deleted/); assert.ok(!(await good(run('h', ['here', '--all']))).includes('bb |')); assert.ok(!fs.existsSync(r.log));
});
test('a half-written line does not swallow the next message', () => {
  L.writeJson(path.join(HOME, 'rooms/tt/room.json'), { name: 'T', open: 'review mode', close: 'start work', host: 'Lead', roles: [{ name: 'Lead', session: 't' }] }); const r = L.room('tt');
  L.openRoom(r, 'Lead'); fs.appendFileSync(r.log, '{"seq":2,"kind":"sa'); L.addSay(r, { text: 'after the crash', via: 'page' }); assert.deepStrictEqual(texts('tt'), ['after the crash']); L.closeRoom(r, 'Lead');
});
test('where the room starts listening', () => {
  const f = path.join(HOME, 'start.jsonl'), r = { open: 'review mode', close: 'start work' }, slash = a => `<command-message>x</command-message>\n<command-name>/gair-review:gair-review</command-name>\n<command-args>${a}</command-args>`;
  const n = (texts, closed) => { fs.writeFileSync(f, texts.map((content, i) => JSON.stringify({ type: 'user', origin: { kind: 'human' }, uuid: 'u' + i, timestamp: new Date(Date.now() - 60e3 + i * 1000).toISOString(), message: { content } })).join('\n') + '\n'); return L.findStart(f, r, closed).earlier; };
  const auto = { by: L.AUTO, at: new Date(Date.now() - 120e3).toISOString() };
  assert.deepStrictEqual([n(['before', slash('too small'), 'and dark']), n(['before', slash(''), 'too dark']), n(['before', 'review mode', 'a', 'review mode', 'b']), n(['a', 'review mode again please', 'b'], auto), n(['a', 'b']), n(['review mode', 'a', 'start work', 'b'])], [2, 1, 2, 3, 0, 0]);
});
test('phrases', () => {
  for (const s of ['start work', 'Start work.', 'ok start work', "Let's start work now"]) assert.ok(L.isPhrase(s, 'start work'), s);
  for (const s of ['start working', 'start work on 3', 'do not start work', 'when do we start work?x']) assert.ok(!L.isPhrase(s, 'start work'), s);
  assert.ok(L.isPhrase('작업시작', '작업시작') && !L.isPhrase('작업시작하면 이것부터', '작업시작'));
  assert.ok(L.toAll('Everyone, thoughts?') && L.toAll('all of you') && !L.toAll('change them all to 120'));
  assert.ok(L.toAll('모두들 어때?', ['모두']) && !L.toAll('모두들 어때?'));
  const R = ['Lead', 'Design', 'Reviewer', 'Heat Calc'], to = t => R.filter(x => L.addressed(t, x, R)).join();
  for (const [t, who] of [['Design, move it', 'Design'], ['ask @design', 'Design'], ['What do you think, Reviewer?', 'Reviewer'], ['Reviewer and Design, look at this', 'Design,Reviewer'], ['OK. Hey heat calc: is it hot?', 'Heat Calc'], ['the design looks off', ''], ["I don't like this design, move it", ''], ['redesign: no', ''], ['Designer, hello', ''], ['Good point, Design, but make it 120', 'Design'], ['Please Design, move it', 'Design'], ['Now Reviewer: check it', 'Reviewer'], ['Then ask Design: is it ok?', 'Design'], ['about the design: too big', '']]) assert.strictEqual(to(t), who, t);
  const cmd = a => L.humanMessage(Buffer.from(JSON.stringify({ type: 'user', origin: { kind: 'human' }, uuid: 'u', message: { content: `<command-message>x</command-message>\n<command-name>/gair-review:gair-review</command-name>\n<command-args>${a}</command-args>` } })));
  assert.ok(L.addressed('@검토는 어때?', '검토', ['검토', '검토자']) && L.addressed('이거 @디자인이 봐줘', '디자인') && !L.addressed('@검토자는 어때?', '검토', ['검토', '검토자']) && !L.addressed('@designer', 'design'));
  assert.strictEqual(cmd('the handle is too small').text, 'the handle is too small'); assert.strictEqual(cmd(''), null);
});
