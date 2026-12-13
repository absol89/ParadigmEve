# ParadigmEve public website

Static, search-friendly product landing page for the existing GitHub Pages project site:

`https://absol89.github.io/ParadigmEve/`

This is source for a website, **not an announcement that these files have been deployed**. It uses no build dependencies, cookies, analytics or remote JavaScript. GitHub Pages itself may collect service logs.

## Layout

The site root is the ParadigmEve product landing page (`index.html`, `site.css`, `favicon.svg`, `robots.txt`, `sitemap.xml`). The separately maintained EVE-Al evaluation suite stays accessible at `/agent-arena/`, preserving its own relative scripts, links, tools, downloads and versioned pages. `agent-arena/v0.2/reviewer/` must never be copied into the published artifact.

Until 2.5.0 the site root was the suite itself, and copied prompts still name addresses such as `/v0.2/EVEAL.md`. After assembly the workflow runs `scripts/pages-redirects.mjs _site`, which leaves a stub at every former suite address the product site does not use: HTML pages and folders get a page that moves the browser (a top-level folder without an `index.html`, such as `/v0.2/`, goes to its README), and Markdown documents get a short Markdown note with the new link, because Pages serves `.md` as text. Reviewer material gets no stub.

The manual-only `.github/workflows/agent-arena-pages.yml` now assembles both in this layout. Publication requires the correct source to be available on the repository default branch, GitHub Pages to be configured to use GitHub Actions, and an explicitly authorized workflow dispatch. Do not copy this branch's entire repository to Pages: it contains internal evaluation and development sources.

## Publishing checklist

1. Review every product capability against the actual published build; do not describe source-only 2.5.0 work as already shipped.
2. Verify local HTML/CSS and sitemap URLs, then build the `_site/` artifact through the trusted workflow.
3. Confirm `agent-arena/v0.2/reviewer/` is excluded while `/agent-arena/v0.2/EVEAL.md`, its relative CSS and downloads still resolve.
4. With deployment authorization, put the reviewed site source on the default branch and dispatch the workflow. Verify the public root, `/agent-arena/`, canonical, metadata and robots/sitemap afterwards.

No new domain, paid account, JavaScript application or server is required.
