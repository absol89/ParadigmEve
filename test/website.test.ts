import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
});
