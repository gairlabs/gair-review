// What the list and the room share: files, locking, and reading the command line.
const fs = require('fs'), path = require('path');

class Refused extends Error {}
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const mkdir = d => fs.mkdirSync(d, { recursive: true, mode: 0o700 }); // other accounts on this computer cannot look inside

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return d; } };
function writeJson(f, v) {
  mkdir(path.dirname(f));
  const tmp = f + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(v, null, 1));
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, f); return; }
    catch (e) { if (i > 40) { try { fs.unlinkSync(tmp); } catch {} throw e; } sleep(10); } // Windows: the file is briefly in use
  }
}

// One process at a time. A lock counts as left behind after 8 s if its process is gone, after 60 s in any case.
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function withLock(lock, fn) {
  mkdir(path.dirname(lock));
  const until = Date.now() + 10000;
  let fd;
  for (;;) {
    try { fd = fs.openSync(lock, 'wx'); try { fs.writeSync(fd, String(process.pid)); } catch {} break; }
    catch (e) {
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      try {
        const age = Date.now() - fs.statSync(lock).mtimeMs;
        if (age > 60000 || (age > 8000 && !alive(Number(fs.readFileSync(lock, 'utf8')) || -1))) {
          const dead = lock + '.' + process.pid; fs.renameSync(lock, dead); fs.unlinkSync(dead);
        }
      } catch {}
      if (Date.now() > until) throw new Error('Busy: another command is still saving. Run this one again.');
      sleep(5 + Math.random() * 20);
    }
  }
  try { return fn(); }
  finally {
    fs.closeSync(fd);
    for (let i = 0; i < 40; i++) { try { fs.unlinkSync(lock); break; } catch { sleep(5); } }
  }
}

// `command word --key value --key=value --flag`. spec: { command: 'key flag! repeatable+' }.
// An unknown, empty or repeated option is refused, because a silently lost note is worse than an error.
function parse(argv, spec) {
  const name = argv[0] || '', own = Object.prototype.hasOwnProperty.call(spec, name), opt = {}, pos = [];
  if (!own) return { name: '', pos, opt };
  const kinds = new Map(spec[name].split(' ').filter(Boolean).map(k => [k.replace(/[!+]$/, ''), k.slice(-1)]));
  const option = a => /^--(\p{L}[^\s=]*)(?:=([\s\S]*))?$/u.exec(a || '');
  for (let i = 1; i < argv.length; i++) {
    const m = option(argv[i]);
    if (!m) { pos.push(argv[i]); continue; }
    const [, k, inline] = m, kind = kinds.get(k);
    if (!kind) throw new Refused(`${name} has no option --${k}. It takes: ${[...kinds.keys()].map(x => '--' + x).join(', ') || 'no options'}. Text that starts with -- goes in through --stdin.`);
    if (kind === '!') { if (inline !== undefined) throw new Refused(`--${k} takes no value.`); opt[k] = [true]; continue; }
    const next = option(argv[i + 1]), v = inline !== undefined ? inline : next && kinds.has(next[1]) ? '' : argv[++i];
    if (!String(v || '').trim()) throw new Refused(`--${k} needs a value.`);
    if (opt[k] && kind !== '+') throw new Refused(`--${k} was given twice.`);
    (opt[k] = opt[k] || []).push(v);
  }
  return { name, pos, opt };
}

module.exports = { Refused, sleep, mkdir, readJson, writeJson, withLock, parse };
