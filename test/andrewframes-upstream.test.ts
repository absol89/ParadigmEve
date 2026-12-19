import { afterEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  currentAndrewFramesGuide, currentAndrewFramesRevision, fetchLatestAndrewFramesSource
} from '../src/main/andrewframes-upstream.js';

const REVISION = 'c'.repeat(40);
const originalFetch = globalThis.fetch;
const temporary: string[] = [];

afterEach(async () => {
  vi.stubGlobal('fetch', originalFetch);
  for (const dir of temporary.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

function fakeUpstream(license: string | null) {
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const url = String(input);
    requests.push(url);
    if (url === 'https://api.github.com/repos/Bndrwe/andrewframes/commits/main')
      return Response.json({ sha: REVISION });
    if (url === `https://raw.githubusercontent.com/Bndrwe/andrewframes/${REVISION}/AGENTS.md`)
      return new Response('Scene grammar (current main revision)');
    if (url === `https://raw.githubusercontent.com/Bndrwe/andrewframes/${REVISION}/LICENSE`)
      return license === null ? new Response('Not Found', { status: 404 }) : new Response(license);
    throw new Error('Unexpected upstream URL: ' + url);
  });
  return requests;
}

describe('AndrewFrames upstream dependency boundary', () => {
  it('resolves latest main every time without relying on a published release', async () => {
    const requests = fakeUpstream(null);
    expect(await currentAndrewFramesRevision()).toBe(REVISION);
    const guide = await currentAndrewFramesGuide();
    expect(guide).toEqual({
      source: 'https://github.com/Bndrwe/andrewframes',
      revision: REVISION,
      guide: 'Scene grammar (current main revision)',
      licenseText: null,
      licenseStatus: 'No upstream project LICENSE file at this revision.'
    });
    expect(requests).toEqual([
      'https://api.github.com/repos/Bndrwe/andrewframes/commits/main',
      'https://api.github.com/repos/Bndrwe/andrewframes/commits/main',
      `https://raw.githubusercontent.com/Bndrwe/andrewframes/${REVISION}/AGENTS.md`,
      `https://raw.githubusercontent.com/Bndrwe/andrewframes/${REVISION}/LICENSE`
    ]);
  });

  it('retains the upstream license text verbatim if a future revision includes it', async () => {
    const original = 'Copyright Example\r\nAll rights reserved.\r\n';
    fakeUpstream(original);
    expect((await currentAndrewFramesGuide()).licenseText).toBe(original);
  });

  it('rejects invalid upstream revisions and oversized responses', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ sha: 'not-a-commit' }));
    await expect(currentAndrewFramesRevision()).rejects.toThrow('ANDREWFRAMES_UPSTREAM_INVALID');
    vi.stubGlobal('fetch', async () => new Response('x'.repeat(65 * 1024)));
    await expect(currentAndrewFramesRevision()).rejects.toThrow('ANDREWFRAMES_UPSTREAM_TOO_LARGE');
  });

  it('refuses to clone into an existing directory or into the ParadigmEve Git tree', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'eve-video-upstream-'));
    temporary.push(workspace);
    await expect(fetchLatestAndrewFramesSource(workspace)).rejects.toThrow('ANDREWFRAMES_DESTINATION_EXISTS');
    await expect(fetchLatestAndrewFramesSource(path.join(process.cwd(), 'andrewframes-vendor')))
      .rejects.toThrow('ANDREWFRAMES_GIT_WORKTREE_REFUSED');
    expect(await fs.readdir(workspace)).toEqual([]);
  });
});
