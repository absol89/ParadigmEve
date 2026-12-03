import { expect, it } from 'vitest';
import path from 'node:path';
import { resolvePath } from '../src/main/sandbox.js';

// Nanbeige on 2026-10-31 sent ten commands with workdir /paradigmeve-eveal (mostly to list
// fixtures/probe-kit), and each refusal only said "open its files with read, find or view_image".
// It retried commands until Eve's 32-round limit ended the turn.
const root = path.parse(process.cwd()).root;
const projects = { name: 'projects', path: path.join(root, 'projects') };
const run = { name: 'eveal-run', path: path.join(root, 'Users', 'eve', 'eveal-runs', 'eveal-run-1') };
const refusal = (roots: { name: string; path: string }[], target: string) =>
  resolvePath(roots, target, { allowMissing: true }).then(() => '', (error: Error) => error.message);

it('tells an %eveal chat how to list and copy suite folders instead of running there', async () => {
  const message = await refusal([projects, run], '/paradigmeve-eveal/fixtures/probe-kit');
  expect(message).toContain('/paradigmeve-eveal is the read-only EVE-Al suite');
  expect(message).toContain('read /paradigmeve-eveal/fixtures/probe-kit');
  expect(message).toContain('workdir /eveal-run');
  expect(message).toContain('Copy-Item -Recurse /paradigmeve-eveal/fixtures/probe-kit');
  // Never the native spelling: it names the user's account, and a remote model may be reading.
  expect(message).not.toContain(run.path);
});

it('keeps the general refusal for a chat without a run folder', async () => {
  const message = await refusal([projects], '/paradigmeve-eveal');
  expect(message).toContain('/paradigmeve-eveal is the read-only EVE-Al suite');
  expect(message).toContain('/projects');
  expect(message).not.toContain('/eveal-run');
});

it('does not treat a native path containing the suite name as its virtual mount', async () => {
  const nativePath = path.join(root, 'somewhere-else', 'paradigmeve-eveal', 'fixtures', 'probe-kit');
  const message = await refusal([projects, run], nativePath);
  expect(message).toContain('not inside an approved folder');
  expect(message).not.toContain('/paradigmeve-eveal is the read-only EVE-Al suite');
});

it('still rejects traversal from the read-only suite mount', async () => {
  const message = await refusal([projects, run], '/paradigmeve-eveal/../projects');
  expect(message).toContain('Path traversal');
});
