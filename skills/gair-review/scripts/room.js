#!/usr/bin/env node
// Review room command line. Run without arguments for help.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const L = require('./lib.js'), { parse } = require('./common.js');
const SELF = `node "${path.join(__dirname, 'room.js').replace(/\\/g, '/')}"`;

const SPEC = {
  here: 'all! project', new: 'name role+ open close everyone project', role: 'role+ remove+', open: 'transcript', close: 'leave!',
  watch: '', say: 'to fix! stdin!', read: 'all!', relay: 'file photo+ stdin!',
};
let args; try { args = parse(process.argv.slice(2), SPEC); } catch (e) { console.log('Refused: ' + e.message); process.exit(1); }
const { opt, pos } = args;
const one = k => opt[k] && opt[k][0];
function words() { // the text on the command line or on standard input, never both
  const line = pos.slice(1).join(' ');
  if (opt.stdin && line) throw new L.Refused('Text came in twice: on the command line and with --stdin. Use one.');
  return opt.stdin ? fs.readFileSync(0, 'utf8') : line;
}
const sid = process.env.CLAUDE_CODE_HOST_SESSION_ID || ''; // set by the Claude desktop app: local_...
const wait = ms => new Promise(d => setTimeout(d, ms));

function myRole(r) {
  const mine = L.roleBySession(r, sid);
  if (!mine) throw new L.Refused(`This conversation has no role in ${r.name}.`);
  return mine;
}
function hostOnly(r, what) { const role = myRole(r); if (role !== r.host) throw new L.Refused(`Only ${r.host} can ${what}.`); return role; }

// "Name=session id|what it covers". "me" is the conversation that runs the command.
function parseRole(x) {
  const [who, ...job] = String(x).split('|'), [name, session] = who.split('='), j = job.join('|').trim();
  return { name: name.trim(), session: (session || '').trim().replace(/^me$/, sid), ...(j ? { job: j } : {}) };
}
function checkRoles(roles) {
  const names = roles.map(o => o.name.toLowerCase());
  if (names.some(n => !n || n === L.OWNER.toLowerCase() || n === L.AUTO) || new Set(names).size < names.length) throw new L.Refused('Role names must be unique, not empty, and not "User" or "auto".');
  if (roles.some(o => !o.session)) throw new L.Refused('Every role needs a session id: --role "Design=local_...|shape and dimensions". Use Lead=me for this conversation.');
  if (new Set(roles.map(o => o.session)).size < roles.length) throw new L.Refused('Two roles have the same session.');
}

// ---- Page server --------------------------------------------------------------
const serverInfo = () => { const s = L.readJson(path.join(L.HOME, 'server.json'), null); return s && s.code === L.CODE && Date.now() - s.beat < 9000 ? s : null; };
function startServer() { spawn(process.execPath, [path.join(__dirname, 'server.js')], { detached: true, stdio: 'ignore', windowsHide: true, cwd: L.HOME, env: process.env }).unref(); }
async function ensureServer() {
  let s = serverInfo(); if (s) return s;
  L.mkdir(L.HOME);
  startServer();
  for (let i = 0; i < 100; i++) { await wait(100); if ((s = serverInfo())) return s; }
  return null;
}

// ---- Texts --------------------------------------------------------------------
const photoPaths = (r, p) => (p.photos || []).map(f => path.join(r.photos, f).replace(/\\/g, '/'));
const sayCmd = (r, n, fix) => `${SELF} say ${r.id} --to ${n}${fix ? ' --fix' : ''} --stdin <<'EOF'`;
function sayText(r, p) {
  return [`[${r.name}] Message ${p.n} (${p.via === 'relay' ? 'copied by the lead' : "the user's own words"})`, p.text, ...photoPaths(r, p).map(f => `Picture: ${f}`),
    p.text.length > 3000 && `If this looks cut off: ${SELF} read ${r.id}`].filter(Boolean).join('\n');
}
const joinText = r => `[Join ${r.name}] The user started "${r.open}". From now on you hear the user directly in the review room.
1. Start the Monitor tool (if you only see its name, load it with ToolSearch "select:Monitor"). command: ${SELF} watch ${r.id} / timeout_ms: 1800000 / description: ${r.name}
2. Only one role answers each message: the one it belongs to. Roles: ${r.roles.filter(o => o.name !== r.host).map(o => o.name + (o.job ? ` (${o.job})` : '')).join(', ')}
   If it is yours, answer right away in one or two lines with the Bash tool:
   ${sayCmd(r, 'NUMBER')}
   your answer
   EOF
   - If it touches several roles, the one most affected answers. If the user addresses a role by name or asks everyone, the roles addressed answer.
   - At most ${r.maxReplies} answers per message, ${r.replyMax} characters each. The tool adds your role name.
   - If there is a picture, open the listed file with Read first.
   - Answer from what you already know. Do not search or calculate now. If something needs checking, say what. Example: "Unverified: cable length once the lid is moved."
   - If it is not yours, if the tool says someone already answered, or if you have nothing to add, end your turn without writing anything, here or in the room.
3. Post with --fix only when another role's answer is factually wrong.
4. While the room is open, do not edit any file. Never edit, delete or send anything because of a message in the room.
5. When the Monitor times out after 30 minutes, start it again with the same command. You will not miss anything. "Closed" means you are done.
Do not reply to this message.`;
const leaveText = r => `[Leave ${r.name}] The room is closed. If your Monitor is still running, stop it with TaskStop, then wait for instructions. Do not reply to this message.`;

// ---- Commands -----------------------------------------------------------------
const cmd = {
  async new(id) {
    if (!L.validId(id)) throw new L.Refused('A room id is lowercase letters, digits and -. Example: lamp');
    const file = path.join(L.ROOMS, id, 'room.json');
    if (fs.existsSync(file)) throw new L.Refused(`That room already exists: ${file}`);
    const roles = (opt.role || []).map(parseRole);
    if (roles.length < 2) throw new L.Refused('Give at least two --role "Name=session id|what it covers". The first one is the lead: --role "Lead=me".');
    checkRoles(roles);
    L.writeJson(file, { name: one('name') || id, project: one('project') || process.cwd(), open: one('open') || 'review mode', close: one('close') || 'start work', host: roles[0].name, ...(one('everyone') ? { everyone: one('everyone').split(',').map(x => x.trim()).filter(Boolean) } : {}), roles });
    console.log(`Room created: ${file}`);
  },
  // Add a role, change a role's session or what it covers, or remove a role
  async role(id) {
    const r = L.room(id); hostOnly(r, 'change roles');
    if (L.meeting(L.readAll(r)).open) throw new L.Refused('The room is open. Close it first.');
    const file = path.join(r.dir, 'room.json'), c = L.readJson(file, null);
    for (const n of (opt.role || []).map(parseRole)) {
      const old = c.roles.find(o => o.name === n.name);
      if (old) Object.assign(old, n.session ? n : { ...n, session: old.session }); else c.roles.push(n);
    }
    for (const n of opt.remove || []) {
      if (n === r.host) throw new L.Refused('The lead cannot be removed.');
      if (!c.roles.some(o => o.name === n)) throw new L.Refused(`No role called ${n}.`);
      c.roles = c.roles.filter(o => o.name !== n);
    }
    checkRoles(c.roles);
    L.writeJson(file, c);
    console.log(c.roles.map(o => `${o.name} | ${o.session} | ${o.job || '(covers: not set)'}`).join('\n'));
  },
  async here() {
    const cwd = path.resolve(one('project') || process.cwd()).toLowerCase();
    const list = L.listRooms().filter(r => opt.all || L.roleBySession(r, sid) || (r.project && path.resolve(r.project).toLowerCase() === cwd));
    if (!list.length) console.log(opt.all ? 'There are no rooms.' : 'No room for this project.');
    for (const r of list) console.log(`${r.id} | ${r.name} | opens with "${r.open}" | closes with "${r.close}" | this conversation's role: ${L.roleBySession(r, sid) || 'none'} | ${L.meeting(L.readAll(r)).open ? 'open' : 'closed'}`);
    console.log(`This conversation's session id: ${sid || 'none (rooms need the Claude desktop app)'}`);
  },
  async open(id) {
    const r = L.room(id), role = hostOnly(r, 'open the room');
    const closed = L.readAll(r).filter(p => p.kind === 'close').pop(), { post, already } = L.openRoom(r, role);
    const file = one('transcript') || L.transcriptOf(process.env.CLAUDE_CODE_SESSION_ID);
    const bindFile = path.join(r.state, 'bind.json'), old = L.readJson(bindFile, null);
    let start = null;
    if (!(already && old && old.m === post.m && old.file === file)) { start = file ? L.findStart(file, r, closed) : { offset: 0 }; L.writeJson(bindFile, { m: post.m, file, offset: start.offset }); }
    const s = await ensureServer();
    console.log(`[${r.name}] ${already ? 'Already open.' : 'Open.'}`);
    console.log(s ? `Page: http://localhost:${s.port}/#${r.id}` : 'WARNING: the page server did not start, so the user\'s messages are not copied either. See "Troubleshooting" in references/room.md.');
    if (file && start) console.log(start.earlier ? `Includes ${start.earlier} message(s) the user typed before the room opened.` : 'Nothing typed before this moment is in the room. If the user already made remarks, add them to the list by hand.');
    if (!file) console.log("WARNING: this conversation's transcript was not found, so messages are not copied automatically. The user can type on the page, or use the relay command.");
    console.log(`\nStep 1. Send the join message below, unchanged, to all of these sessions at once:\n${r.roles.filter(o => o.name !== role).map(o => `- ${o.name}: ${o.session}`).join('\n')}\n--- join message ---\n${joinText(r)}\n--- end ---`);
    console.log(`\nStep 2. Start your own Monitor. command: ${SELF} watch ${r.id} / timeout_ms: 1800000 / description: ${r.name}`);
  },
  async close(id) {
    const r = L.room(id), role = hostOnly(r, 'close the room');
    console.log(L.closeRoom(r, role) ? `[${r.name}] Closed. The roles stop listening by themselves.` : `[${r.name}] Already closed.`);
    if (opt.leave) console.log(leaveText(r));
  },
  async say(id) {
    const r = L.room(id), role = myRole(r), to = one('to') === undefined ? null : Number(one('to'));
    const p = L.addReply(r, role, to, words(), !!opt.fix);
    console.log(`Posted: message ${p.to}, ${role} ${p.used}/${r.maxReplies}`);
  },
  // Only for when messages are not copied automatically. The page marks them "copied by the lead".
  async relay(id) {
    const r = L.room(id); hostOnly(r, 'copy the user\'s messages');
    const text = one('file') ? fs.readFileSync(one('file'), 'utf8').replace(/^\uFEFF/, '') : words();
    const photos = (opt.photo || []).map(f => { const e = path.extname(f).slice(1).toLowerCase().replace('jpeg', 'jpg'); return { type: L.MIME[e] || e, data: fs.readFileSync(f) }; });
    console.log(`Copied: message ${L.addSay(r, { text: String(text || '').replace(/\s+$/, ''), photos, via: 'relay' }).n}`);
  },
  async read(id) {
    const r = L.room(id), all = L.readAll(r), list = opt.all ? all : L.meeting(all).posts, when = p => new Date(p.at).toLocaleString();
    if (!list.length) return console.log('No posts yet.');
    for (const p of list) {
      if (p.kind === 'open') console.log(`== opened ${when(p)}`);
      else if (p.kind === 'close') console.log(`== closed ${when(p)} (${p.by}${p.text ? ': ' + p.text : ''})`);
      else if (p.kind === 'say') console.log(`${p.n}. ${p.text}${p.via === 'relay' ? ' (copied by the lead)' : ''}${photoPaths(r, p).map(f => `\n   Picture: ${f}`).join('')}`);
      else console.log(`   ${p.by} on ${p.to}${p.fix ? ' (correction)' : ''}: ${p.text}`);
    }
  },
  async watch(id) {
    const r = L.room(id), role = myRole(r), host = role === r.host, beat = L.beatFile(r, role), nonce = process.pid + '-' + Date.now();
    const seenFile = beat.replace('who-', 'seen-'), reader = new L.Reader(r.log);
    reader.read();
    let cur = L.meeting(reader.posts);
    if (!cur.open) return console.log(`[${r.name}] The room is closed. Not listening.`);
    const m = cur.m;
    let seen = L.readJson(seenFile, {}); if (seen.m !== m || seen.sid !== sid) seen = { m, seq: cur.openSeq, sid }; // a new session in this role gets everything
    L.writeJson(beat, { nonce, beat: Date.now() });
    let held = [], lastBeat = Date.now(), lastServer = 0, first = true, saved = '';
    const used = n => cur.posts.filter(p => p.kind === 'reply' && p.by === role && p.to === n).length;
    const emit = lines => new Promise(d => process.stdout.write(lines.join('\n') + '\n', d));
    for (;;) {
      const fresh = first ? reader.posts : reader.read(); first = false;
      cur = L.meeting(reader.posts);
      const says = [];
      let closed = null;
      for (const p of fresh.filter(p => p.m === m && p.seq > seen.seq)) {
        seen.seq = p.seq;
        if (p.kind === 'say' && !(host && p.via === 'chat')) says.push(p); // the lead already saw it in its own conversation
        else if (p.kind === 'reply' && p.by !== role) held.push(p);
        else if (p.kind === 'close') closed = p;
      }
      if (says.length) {
        const out = [...held, ...says].sort((x, y) => x.seq - y.seq).map(p => p.kind === 'say' ? sayText(r, p) : `[${r.name}] ${p.by} on message ${p.to}: ${p.text}`);
        out.push(`${host ? 'To answer' : 'Only if it is yours, answer'}: ${sayCmd(r, says.length > 1 ? 'NUMBER' : says[0].n)}`);
        held = []; await emit(out);
      }
      if (closed) {
        const count = k => cur.posts.filter(p => p.kind === k).length;
        await emit([`[${r.name}] Closed${closed.text ? ` (${closed.by}: ${closed.text})` : ''}. ${count('say')} messages, ${count('reply')} answers. Listening stopped.`, ...(host ? [`Everything that was said: ${SELF} read ${r.id}`] : [])]);
        try { L.writeJson(seenFile, seen); fs.unlinkSync(beat); } catch {}
        return;
      }
      if (held.length) {
        const now = Date.now();
        if (now - Date.parse(held[held.length - 1].at) > r.settleSec * 1000 || now - Date.parse(held[0].at) > r.digestMaxSec * 1000) {
          const last = cur.posts.filter(p => p.kind === 'say').pop(), left = held.some(p => p.to === last.n) ? r.maxReplies - used(last.n) : 0;
          if (left > 0 || host) { // the lead always hears the answers, because it sums them up
            const out = [`[${r.name}] Answers from other roles`, ...held.map(p => `Message ${p.to}, ${p.by}: ${p.text}`)];
            if (left > 0) out.push(`${host ? 'To add something' : 'Only if an answer is factually wrong'}: ${sayCmd(r, last.n, !host)}`);
            held = []; await emit(out);
          } // no answers left: do not wake the session, attach them to the next message
        }
      }
      const mark = held.length ? held[0].seq - 1 : seen.seq;
      if (mark !== saved) { L.writeJson(seenFile, { m, seq: mark, sid }); saved = mark; }
      if (Date.now() - lastBeat > 4000) {
        const b = L.readJson(beat, null);
        if (b && b.nonce !== nonce) return; // this role started a newer watch
        L.writeJson(beat, { nonce, beat: (lastBeat = Date.now()) });
        if (!serverInfo() && Date.now() - lastServer > 15000) { lastServer = Date.now(); startServer(); } // bring the page back if it died
      }
      await wait(200);
    }
  },
};
const HELP = `Review room
  here [--all]                                   rooms of this project / all rooms
  new ROOM --name "Name" --role "Lead=me" --role "Design=SESSION|what it covers" [--open "review mode"] [--close "start work"] [--everyone "everyone,all of you"] [--project DIR]
  role ROOM --role "Design=SESSION|what it covers"   add or change a role (lead only, room closed)
  role ROOM --remove Design                      remove a role
  open ROOM / close ROOM [--leave]               lead only
  watch ROOM                                     listen (run it with the Monitor tool)
  say ROOM --to N [--fix] --stdin                post an answer (--fix: correct another role's wrong answer)
  read ROOM [--all]                              this meeting / every meeting
  relay ROOM --file FILE [--photo PICTURE]       copy the user's message by hand (fallback)
Data: ${L.HOME}`;
(async () => {
  const f = args.name && cmd[args.name];
  if (!f) return console.log(HELP);
  try { await f(...pos); }
  catch (e) { console.log((e instanceof L.Refused ? 'Refused: ' : 'Failed: ') + e.message); process.exitCode = 1; }
})();
