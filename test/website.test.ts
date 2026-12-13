import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(process.cwd(), 'website');
const html = readFileSync(resolve(root, 'index.html'), 'utf8');
const css = readFileSync(resolve(root, 'site.css'), 'utf8');
const workflow = readFileSync(resolve(process.cwd(), '.github/workflows/agent-arena-pages.yml'), 'utf8');

describe('ParadigmEve public static website', () => {
  it('has a canonical URL, indexable metadata, and software information', () => {
    expect(html).toContain('<title>ParadigmEve');
    expect(html).toContain('rel="canonical" href="https://absol89.github.io/ParadigmEve/"');
    expect(html).toContain('name="description"');
    expect(html).toContain('property="og:title"');
    expect(html).toContain('application/ld+json');
    expect(readFileSync(resolve(root, 'robots.txt'), 'utf8')).toContain('Sitemap: https://absol89.github.io/ParadigmEve/sitemap.xml');
    expect(readFileSync(resolve(root, 'sitemap.xml'), 'utf8')).toContain('<loc>https://absol89.github.io/ParadigmEve/</loc>');
  });

  it('explains existing names without renaming Quilts or promoting proposed features', () => {
    for (const feature of ['Pins', 'Threads', 'Quilts', 'Plans', 'Archive', 'Workers', 'Compact &amp; Resume']) {
      expect(html).toContain(`<h3>${feature}</h3>`);
    }
    expect(html).toContain('A named layer above Threads');
    expect(html).toContain('not a way around model subscriptions');
    expect(html).toContain("Local tools don't automatically make an entire workflow offline.");
  });

  it('keeps needed assets and the EVE-Al suite available in the Pages layout', () => {
    for (const path of ['site.css', 'favicon.svg', 'robots.txt', 'sitemap.xml']) {
      expect(existsSync(resolve(root, path))).toBe(true);
    }
    expect(existsSync(resolve(process.cwd(), 'agent-arena', 'v0.2', 'EVEAL.md'))).toBe(true);
    expect(html).toContain('href="agent-arena/"');
    expect(workflow).toContain('cp -R website/. _site/');
    expect(workflow).toContain('cp -R agent-arena/. _site/agent-arena/');
    expect(workflow).toContain('rm -rf _site/agent-arena/v0.2/reviewer');
  });

  it('supports narrow screens, keyboard navigation and reduced motion', () => {
    expect(html).toContain('href="#content"');
    expect(html).toContain('aria-label="Main navigation"');
    expect(css).toContain('@media(max-width:720px)');
    expect(css).toContain('@media(prefers-reduced-motion:reduce)');
    expect(css).toContain('focus-visible');
  });

  it('leaves redirect stubs at every former suite address now that the suite lives under /agent-arena/', () => {
    expect(workflow).toContain('node scripts/pages-redirects.mjs _site');
    expect(workflow.indexOf('node scripts/pages-redirects.mjs _site')).toBeGreaterThan(workflow.indexOf('rm -rf _site/agent-arena/v0.2/reviewer'));
    const site = mkdtempSync(join(tmpdir(), 'eve-pages-'));
    try {
      cpSync(root, site, { recursive: true });
      cpSync(resolve(process.cwd(), 'agent-arena'), join(site, 'agent-arena'), { recursive: true });
      rmSync(join(site, 'agent-arena', 'v0.2', 'reviewer'), { recursive: true, force: true });
      const before = new Set(readdirSync(site, { recursive: true }).map(String));
      const run = spawnSync(process.execPath, [resolve(process.cwd(), 'scripts', 'pages-redirects.mjs'), site], { encoding: 'utf8' });
      expect(run.status, run.stderr).toBe(0);
      const written = readdirSync(site, { recursive: true }).map(String).filter(file => !before.has(file));
      const eveal = readFileSync(join(site, 'v0.2', 'EVEAL.md'), 'utf8');
      expect(eveal).toContain('(../agent-arena/v0.2/EVEAL.md)');
      expect(readFileSync(join(site, 'v0.2', 'index.html'), 'utf8')).toContain('url=../agent-arena/v0.2/README.md');
      expect(readFileSync(join(site, 'v0.1.html'), 'utf8')).toContain('url=agent-arena/v0.1.html');
      expect(readFileSync(join(site, 'v0.3', 'web', 'index.html'), 'utf8')).toContain('url=../../agent-arena/v0.3/web/');
      expect(readFileSync(join(site, 'START-HERE.md'), 'utf8')).toContain('(agent-arena/START-HERE.md)');
      expect(readFileSync(join(site, 'index.html'), 'utf8')).toBe(html);
      expect(written).not.toContain('index.html');
      expect(written.some(stub => stub.includes('reviewer'))).toBe(false);
    } finally {
      rmSync(site, { recursive: true, force: true });
    }
  });
});
