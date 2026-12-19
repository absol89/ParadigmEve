import { spawn } from 'node:child_process';
import path from 'node:path';
import { rawPromises as fs } from './rawfs.js';

const REPOSITORY = 'https://github.com/Bndrwe/andrewframes';
const GIT_REMOTE = REPOSITORY + '.git';
const COMMIT_ENDPOINT = 'https://api.github.com/repos/Bndrwe/andrewframes/commits/main';
const SHA = /^[0-9a-f]{40}$/;
const MAX_UPSTREAM_BYTES = 64 * 1024;

async function boundedRequest(url: string, missingOk = false): Promise<string | null> {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': 'ParadigmEve', Accept: 'application/vnd.github+json' }
  });
  if (missingOk && response.status === 404) return null;
  if (!response.ok) throw new Error('ANDREWFRAMES_UPSTREAM_HTTP_' + response.status);
  const size = Number(response.headers.get('content-length') ?? '0');
  if (size > MAX_UPSTREAM_BYTES) throw new Error('ANDREWFRAMES_UPSTREAM_TOO_LARGE');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('ANDREWFRAMES_UPSTREAM_EMPTY');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_UPSTREAM_BYTES) throw new Error('ANDREWFRAMES_UPSTREAM_TOO_LARGE');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return Buffer.concat(chunks).toString('utf8');
}

export async function currentAndrewFramesRevision(): Promise<string> {
  const body = await boundedRequest(COMMIT_ENDPOINT);
  let value: unknown;
  try { value = JSON.parse(body ?? ''); }
  catch { throw new Error('ANDREWFRAMES_UPSTREAM_INVALID'); }
  const sha = (value as { sha?: unknown } | null)?.sha;
  if (typeof sha !== 'string' || !SHA.test(sha)) throw new Error('ANDREWFRAMES_UPSTREAM_INVALID');
  return sha;
}

export async function currentAndrewFramesGuide(): Promise<{
  source: string;
  revision: string;
  guide: string;
  licenseText: string | null;
  licenseStatus: string;
}> {
  const revision = await currentAndrewFramesRevision();
  const base = `https://raw.githubusercontent.com/Bndrwe/andrewframes/${revision}/`;
  const [guide, licenseText] = await Promise.all([
    boundedRequest(base + 'AGENTS.md'),
    boundedRequest(base + 'LICENSE', true)
  ]);
  if (!guide) throw new Error('ANDREWFRAMES_GUIDE_NOT_FOUND');
  return {
    source: REPOSITORY,
    revision,
    guide,
    licenseText,
    licenseStatus: licenseText === null ? 'No upstream project LICENSE file at this revision.' : 'Upstream LICENSE included verbatim.'
  };
}

function runGit(args: string[], cwd: string, timeoutMs = 90000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let error = '';
    let ended = false;
    const timer = setTimeout(() => { ended = true; child.kill(); }, timeoutMs);
    child.stdout.on('data', (data: Buffer) => {
      output += data.toString('utf8');
      if (Buffer.byteLength(output) > 16 * 1024) child.kill();
    });
    child.stderr.on('data', (data: Buffer) => {
      error += data.toString('utf8');
      if (Buffer.byteLength(error) > 16 * 1024) child.kill();
    });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => {
      clearTimeout(timer);
      if (ended) reject(new Error('ANDREWFRAMES_GIT_TIMEOUT'));
      else if (code !== 0) reject(new Error('ANDREWFRAMES_GIT_FAILED: ' + error.slice(0, 1000)));
      else resolve(output.trim());
    });
  });
}

export async function fetchLatestAndrewFramesSource(directory: string): Promise<{
  source: string;
  revision: string;
  directory: string;
  executableInstalled: false;
  licensePresent: boolean;
}> {
  const parent = path.dirname(directory);
  for (let folder = parent; ; folder = path.dirname(folder)) {
    try {
      await fs.lstat(path.join(folder, '.git'));
      throw new Error('ANDREWFRAMES_GIT_WORKTREE_REFUSED: fetch into a standalone folder, never inside Eve or another repository.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (folder === path.dirname(folder)) break;
  }
  try {
    await fs.lstat(directory);
    throw new Error('ANDREWFRAMES_DESTINATION_EXISTS: choose an unused directory.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const expected = await currentAndrewFramesRevision();
  const hooks = process.platform === 'win32' ? 'NUL' : '/dev/null';
  await fs.mkdir(directory);
  await runGit(['-c', 'core.hooksPath=' + hooks, 'clone', '--depth=1', '--single-branch', '--branch=main',
    '--', GIT_REMOTE, directory], parent);
  const revision = await runGit(['-C', directory, 'rev-parse', 'HEAD'], parent, 10000);
  if (!SHA.test(revision)) throw new Error('ANDREWFRAMES_CHECKOUT_INVALID');
  if (revision !== expected) throw new Error('ANDREWFRAMES_UPSTREAM_MOVED: fetched ' + revision + ', expected ' + expected);
  const licensePresent = await fs.stat(path.join(directory, 'LICENSE')).then(s => s.isFile()).catch(() => false);
  return { source: REPOSITORY, revision, directory, executableInstalled: false, licensePresent };
}
