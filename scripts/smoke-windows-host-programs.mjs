import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 host required');
const guard = await realpath(process.argv[2] ?? 'build/windows-host-programs/x64/host-job-guard.exe');
const node = await realpath(process.execPath);
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const nodeHash = await hash(node);
const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'eve-host-guard-smoke-'));
const childScript = path.join(dir, 'child.cjs');
const parentScript = path.join(dir, 'parent.cjs');
const started = path.join(dir, 'started');
const survived = path.join(dir, 'survived');

await writeFile(childScript, "const fs=require('node:fs'); fs.writeFileSync('started','started'); setTimeout(()=>fs.writeFileSync('survived','bad'),1700);");
await writeFile(parentScript, "const fs=require('node:fs'); const c=require('node:child_process').spawn(process.execPath,['child.cjs'],{detached:true,stdio:'ignore'}); c.unref(); const t=setInterval(()=>{if(fs.existsSync('started')){if(process.argv[2]!=='hold')clearInterval(t); console.log(JSON.stringify(process.argv.slice(2)));}},20);");
const hashes = [await hash(parentScript), await hash(childScript)];

function run(extra, candidateHash = hashes[0], timeout = 3000) {
  const proc = spawn(guard, [node, dir, String(timeout), nodeHash, '2',
    parentScript, candidateHash, childScript, hashes[1], parentScript, ...extra], {
    windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH }
  });
  const nonce = randomBytes(16).toString('hex');
  const result = new Promise((resolve, reject) => {
    let output = '', errors = '';
    const deadline = setTimeout(() => { proc.kill(); reject(new Error('Host guard smoke deadline exceeded')); }, 6000);
    proc.stdout.on('data', chunk => { output += chunk; });
    proc.stderr.on('data', chunk => { errors += chunk; });
    proc.stdin.on('error', () => undefined);
    proc.stdin.write(nonce, 'ascii');
    proc.once('error', error => { clearTimeout(deadline); reject(error); });
    proc.once('close', (code, signal) => { clearTimeout(deadline); resolve({ code, signal, output, errors, nonce }); });
  });
  return { proc, result };
}

try {
  const invalid = await run([], '0'.repeat(64)).result;
  assert.notEqual(invalid.code, 0);
  assert.equal(await stat(started).catch(() => null), null);

  const expected = ['two words', 'quote"in', 'slash\\', ''];
  const normal = await run(expected).result;
  assert.equal(normal.code, 0, normal.errors);
  assert.deepEqual(JSON.parse(normal.output), expected);
  assert.ok(normal.errors.endsWith(`\nEVE_HOST_JOB_DONE:${normal.nonce}:0\n`));
  assert.notEqual(await stat(started).catch(() => null), null);
  await delay(1900);
  assert.equal(await stat(survived).catch(() => null), null, 'A child survived normal parent exit');
  await unlink(started);
  const timedOut = await run(['hold'], hashes[0], 800).result;
  assert.equal(timedOut.code, 252, timedOut.errors);
  assert.ok(!timedOut.errors.includes(timedOut.nonce));
  assert.notEqual(await stat(started).catch(() => null), null);
  await delay(1900);
  assert.equal(await stat(survived).catch(() => null), null, 'A child survived a timeout');

  await unlink(started);
  const cancelled = run(['hold'], hashes[0], 5000);
  for (let attempt = 0; attempt < 100 && !await stat(started).catch(() => null); attempt++) await delay(35);
  try {
    assert.notEqual(await stat(started).catch(() => null), null);
  } finally {
    cancelled.proc.stdin.end();
  }
  const ended = await cancelled.result;
  assert.equal(ended.code, 252, ended.errors);
  assert.ok(!ended.errors.includes(ended.nonce));
  await delay(1900);
  assert.equal(await stat(survived).catch(() => null), null, 'A child survived closed supervisor input');
  console.log('Windows host guard: input pin, exact argv, completion, timeout and cancellation verified.');
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
}
