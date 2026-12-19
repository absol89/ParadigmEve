import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function acquirePackagingLock(projectRoot, owner = {}) {
  const directory = path.join(projectRoot, 'node_modules', '.cache', 'paradigmeve-packaging-owner');
  const receipt = path.join(directory, 'owner.json');
  const token = randomUUID();
  mkdirSync(path.dirname(directory), { recursive: true });
  try {
    mkdirSync(directory);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    let active = 'ownership information missing';
    try { active = readFileSync(receipt, 'utf8'); } catch {}
    throw new Error(`Another package operation owns this checkout: ${active}. Do not start a parallel packager or delete this lock until the owner and child processes are confirmed stopped.`);
  }
  try {
    writeFileSync(receipt, JSON.stringify({ ...owner, token, pid: process.pid, started: new Date().toISOString() }));
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      if (JSON.parse(readFileSync(receipt, 'utf8')).token === token) {
        rmSync(directory, { recursive: true, force: true });
      }
    } catch {}
  };
  process.once('exit', release);
  return release;
}
