#!/usr/bin/env node
/**
 * Diothas Systems — static site generator.
 *
 * Reads:
 *   cms/*.xml                     chrome for each page section (the design's content model)
 *   content/perspectives/<slug>/  index.md + icon + images
 *   content/workshop/<slug>/      index.md + icon + images
 *   uploads/, assets/
 *
 * Writes dist/ — plain HTML, no runtime, no server.
 *
 * There is no admin UI and no preview environment, so this build is the only
 * safety net: invalid front matter, an unparseable date, an unknown status, or
 * a missing image aborts the build rather than deploying a broken page.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const MarkdownIt = require('markdown-it');
const yaml = require('js-yaml');
const { XMLParser } = require('fast-xml-parser');
const QRCode = require('qrcode');

const ROOT = __dirname;
// DIST_DIR lets you build outside OneDrive, which holds handles on synced
// folders. See emptyDir() below.
const OUT = process.env.DIST_DIR ? path.resolve(process.env.DIST_DIR) : path.join(ROOT, 'dist');

const md = new MarkdownIt({ html: false, linkify: true, typographer: true });

// External links (e.g. affiliate book links) open in a new tab. Amazon/affiliate
// links additionally carry rel="sponsored nofollow" per search-engine guidance.
md.renderer.rules.link_open = function (tokens, idx, options, env, self) {
  const href = tokens[idx].attrGet('href') || '';
  if (/^https?:\/\//i.test(href)) {
    tokens[idx].attrSet('target', '_blank');
    const affiliate = /amazon\.[a-z.]+\//i.test(href) || /[?&]tag=/.test(href);
    tokens[idx].attrSet('rel', affiliate ? 'noopener sponsored nofollow' : 'noopener noreferrer');
  }
  return self.renderToken(tokens, idx, options);
};

/* ------------------------------------------------------------------ *
 * errors
 * ------------------------------------------------------------------ */
const problems = [];
const fail = (where, msg) => problems.push(`${where}\n    ${msg}`);

/* ------------------------------------------------------------------ *
 * small helpers
 * ------------------------------------------------------------------ */
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESCAPES[c]);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Front matter is loaded with CORE_SCHEMA, so a date arrives here as a string.
 * That is deliberate. YAML's timestamp type would hand us a Date, and JS
 * rolls out-of-range parts over silently — `2026-13-45` becomes 2027-02-14,
 * quietly reordering the site with no error to notice.
 */
function toDate(value, where) {
  const s = String(value == null ? '' : value).trim();
  if (!DATE_RE.test(s)) {
    fail(where, `date "${value}" must be written as YYYY-MM-DD`);
    return new Date(0);
  }
  const d = new Date(`${s}T00:00:00Z`);
  if (isNaN(d) || d.toISOString().slice(0, 10) !== s) {
    fail(where, `date "${s}" is not a real calendar date`);
    return new Date(0);
  }
  return d;
}
const isoDate = (d) => d.toISOString().slice(0, 10);

// Title-case for theme chips, but keep known acronyms upper ("AI", not "Ai").
const ACRONYMS = new Set(['AI', 'API', 'UX', 'UI', 'ML', 'LLM', 'TAM', 'PRD', 'SDK', 'HTML', 'SQL']);
const titleCase = (s) => String(s).trim().split(/\s+/).map((w) =>
  ACRONYMS.has(w.toUpperCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
).join(' ');

const rmrf = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
const mkdirp = (p) => fs.mkdirSync(p, { recursive: true });

/**
 * Clear the output directory without removing the directory itself.
 *
 * This project lives inside OneDrive, which converts synced folders into
 * reparse points and keeps a handle on them. Deleting dist/ outright fails
 * with EPERM even when nothing of ours is running. Emptying it works, because
 * the handle is on the directory, not its children.
 */
function emptyDir(p) {
  if (!fs.existsSync(p)) { mkdirp(p); return; }
  for (const entry of fs.readdirSync(p)) rmrf(path.join(p, entry));
}

function writeFile(rel, contents) {
  const full = path.join(OUT, rel);
  mkdirp(path.dirname(full));
  fs.writeFileSync(full, contents, 'utf8');
}

function copyDir(from, to) {
  if (!fs.existsSync(from)) return;
  mkdirp(to);
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

/* ------------------------------------------------------------------ *
 * CMS: the design's five-element XML schema
 *   <field key>text</field> | <image key src alt/> | <link key href>label</link>
 *   <group key>…</group>    | <list key><item>…</item></list>
 * ------------------------------------------------------------------ */
const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  textNodeName: '#text',
  trimValues: true,
  processEntities: true,
  parseTagValue: false,      // keep "01" a string, not the number 1
  parseAttributeValue: false,
  isArray: (name) => ['field', 'image', 'link', 'group', 'list', 'item'].includes(name),
});

const nodeText = (n) => (n['#text'] == null ? '' : String(n['#text']).trim());

function parseNode(n) {
  const out = {};
  for (const f of n.field || []) out[f['@key']] = nodeText(f);
  for (const i of n.image || []) out[i['@key']] = { src: i['@src'] || '', alt: i['@alt'] || '' };
  for (const l of n.link || []) out[l['@key']] = { href: l['@href'] || '#', label: nodeText(l) };
  for (const g of n.group || []) out[g['@key']] = parseNode(g);
  for (const s of n.list || []) out[s['@key']] = (s.item || []).map(parseNode);
  return out;
}

const SECTIONS = ['site', 'hero', 'perspectives', 'workshop', 'about', 'contact', 'footer'];

function loadCms() {
  const cms = {};
  for (const name of SECTIONS) {
    const file = path.join(ROOT, 'cms', `${name}.xml`);
    if (!fs.existsSync(file)) { fail(`cms/${name}.xml`, 'file is missing'); cms[name] = {}; continue; }
    try {
      const doc = xml.parse(fs.readFileSync(file, 'utf8'));
      cms[name] = parseNode(doc.section || {});
    } catch (e) {
      fail(`cms/${name}.xml`, `could not be parsed: ${e.message}`);
      cms[name] = {};
    }
  }
  return cms;
}

/* ------------------------------------------------------------------ *
 * Markdown → the design's block sequence
 *
 * The prototype models a body as ordered blocks: text, heading, quote,
 * image, chart. Markdown already is that language, so we map onto it
 * rather than making the author hand-write XML block tags:
 *
 *   paragraph                       -> text
 *   ## Heading                      -> heading
 *   > quote                         -> quote
 *   ![alt](src "caption")           -> image / chart  (identical in the design)
 *   ![alt]()                        -> the dashed placeholder tile
 * ------------------------------------------------------------------ */
function singleImageOf(group) {
  if (!group.length || group[0].type !== 'paragraph_open') return null;
  const inline = group[1];
  if (!inline || inline.type !== 'inline') return null;
  const kids = (inline.children || []).filter(
    (c) => c.type !== 'softbreak' && !(c.type === 'text' && !c.content.trim())
  );
  return kids.length === 1 && kids[0].type === 'image' ? kids[0] : null;
}

function figureHtml(img, where, assetDir) {
  const src = img.attrGet('src') || '';
  const alt = img.content || '';
  const caption = img.attrGet('title') || '';

  let media;
  if (!src) {
    media = `<div class="placeholder">${esc(alt || 'IMAGE / CHART')} — add a path to publish this figure</div>`;
  } else {
    if (!/^(https?:)?\/\//.test(src) && !src.startsWith('/')) {
      const onDisk = path.join(assetDir, src);
      if (!fs.existsSync(onDisk)) fail(where, `image "${src}" is referenced but does not exist in the folder`);
    }
    media = `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy">`;
  }
  const cap = caption ? `<figcaption>${esc(caption)}</figcaption>` : '';
  return `<figure>${media}${cap}</figure>`;
}

function renderBody(source, where, assetDir) {
  const tokens = md.parse(source, {});
  const groups = [];
  let depth = 0;
  let current = [];
  for (const t of tokens) {
    current.push(t);
    depth += t.nesting;
    if (depth === 0) { groups.push(current); current = []; }
  }

  return groups.map((group) => {
    const img = singleImageOf(group);
    if (img) return figureHtml(img, where, assetDir);

    // The title lives in front matter; a body H1 would render twice.
    // Demote it, and demote anything below H3 into H3.
    for (const t of group) {
      if (t.type === 'heading_open' || t.type === 'heading_close') {
        if (t.tag === 'h1') {
          if (t.type === 'heading_open') fail(where, 'body begins with an H1 (`# …`) — the title comes from front matter. Start sections at `##`.');
          t.tag = 'h2';
        } else if (t.tag === 'h4' || t.tag === 'h5' || t.tag === 'h6') {
          t.tag = 'h3';
        }
      }
    }
    return md.renderer.render(group, md.options, {});
  }).join('\n');
}

/* ------------------------------------------------------------------ *
 * content
 * ------------------------------------------------------------------ */
const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const STATUSES = {
  'LIVE': { key: 'LIVE', label: 'LIVE', cls: 'pill--live' },
  'BETA': { key: 'BETA', label: 'BETA', cls: 'pill--beta' },
  'IN DEVELOPMENT': { key: 'IN DEVELOPMENT', label: 'IN DEVELOPMENT', cls: 'pill--dev' },
};

function readItems(kind) {
  const base = path.join(ROOT, 'content', kind);
  if (!fs.existsSync(base)) return [];

  const items = [];
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const slug = entry.name;
    const dir = path.join(base, slug);
    const where = `content/${kind}/${slug}`;

    if (!SLUG_RE.test(slug)) {
      fail(where, 'folder name must be lowercase kebab-case — it becomes the URL');
      continue;
    }
    const mdFile = path.join(dir, 'index.md');
    if (!fs.existsSync(mdFile)) { fail(where, 'has no index.md'); continue; }

    const raw = fs.readFileSync(mdFile, 'utf8');
    const match = raw.match(FRONT_MATTER);
    if (!match) { fail(`${where}/index.md`, 'is missing its `---` front matter block'); continue; }

    let meta;
    try {
      // CORE_SCHEMA omits YAML's timestamp type — see toDate() for why.
      meta = yaml.load(match[1], { schema: yaml.CORE_SCHEMA }) || {};
    } catch (e) {
      fail(`${where}/index.md`, `front matter is not valid YAML: ${e.message}`);
      continue;
    }
    if (meta.draft === true) continue;

    const bodySrc = raw.slice(match[0].length);
    const words = bodySrc.replace(/[#>*_`\-!\[\]()]/g, ' ').split(/\s+/).filter(Boolean).length;

    const iconFile = meta.icon ? String(meta.icon) : null;
    if (iconFile && !fs.existsSync(path.join(dir, iconFile))) {
      fail(where, `icon "${iconFile}" is declared but not present in the folder`);
    }
    const iconUrl = iconFile ? `/${kind}/${slug}/${iconFile}` : '/uploads/DiothasIcon.png';

    const item = {
      kind, slug, dir, url: `/${kind}/${slug}/`,
      iconUrl, hasIcon: Boolean(iconFile),
      summary: String(meta.summary || '').trim(),
      subtitle: String(meta.subtitle || '').trim(),
      body: renderBody(bodySrc, `${where}/index.md`, dir),
    };

    if (!item.summary) fail(where, 'front matter needs a `summary` — it is the card text on the home page');

    if (kind === 'perspectives') {
      item.title = String(meta.title || '').trim();
      item.category = String(meta.category || '').trim().toUpperCase();
      item.author = String(meta.author || '').trim();
      item.date = toDate(meta.date, where);
      item.readTime = Number(meta.readTime) || Math.max(1, Math.round(words / 220));
      if (!item.title) fail(where, 'front matter needs a `title`');
      if (!item.category) fail(where, 'front matter needs a `category` — it drives the label and the theme chips');
      if (meta.date == null) fail(where, 'front matter needs a `date` (YYYY-MM-DD) — it sets the running order');
    } else {
      item.name = String(meta.name || '').trim();
      item.tags = String(meta.tags || '').trim();
      item.monogram = String(meta.monogram || item.name.charAt(0) || '?').trim().charAt(0).toUpperCase();
      item.variant = meta.variant === 'gold' ? 'gold' : 'cyan';
      item.order = Number.isFinite(Number(meta.order)) ? Number(meta.order) : 999;

      if (!item.name) fail(where, 'front matter needs a `name`');

      const key = String(meta.status || '').trim().toUpperCase().replace(/[-_]+/g, ' ');
      const status = STATUSES[key];
      if (!status) fail(where, `status "${meta.status}" is not one of: LIVE, BETA, IN DEVELOPMENT`);
      item.status = status || STATUSES.LIVE;

      /**
       * SW-016 says every Workshop page links to its running service. Two of the
       * apps break that as written, so the rule is amended rather than met:
       *
       *   liveUrl: https://…      a hosted service — opens in a new tab
       *   liveUrl: ReqDoc.html    a file in this folder — renders a download button
       *   liveUrl omitted         allowed only for IN DEVELOPMENT, because an
       *                           unreleased app has nothing to link to
       */
      const live = String(meta.liveUrl || '').trim();
      item.liveLabel = String(meta.liveLabel || '').trim();
      item.isDownload = false;
      item.liveUrl = '';

      if (!live) {
        if (item.status.key !== 'IN DEVELOPMENT') {
          fail(where, 'front matter needs a `liveUrl` — only an IN DEVELOPMENT app may omit it');
        }
      } else if (/^https?:\/\//.test(live)) {
        item.liveUrl = live;
        item.liveLabel = item.liveLabel || 'Launch application';
      } else if (live.startsWith('/') || live.includes('://')) {
        fail(where, `liveUrl "${live}" must be an absolute http(s) URL, or the name of a file in this folder`);
      } else {
        if (!fs.existsSync(path.join(dir, live))) {
          fail(where, `liveUrl "${live}" names a file that is not in this folder`);
        }
        item.liveUrl = `/${kind}/${slug}/${live}`;
        item.downloadName = live;
        item.isDownload = true;
        item.liveLabel = item.liveLabel || 'Download';
      }

      // An app on more stores gets extra buttons beside the first.
      // Hosted links only; each needs the one before it to sit beside.
      for (const n of [2, 3]) {
        const url = String(meta['liveUrl' + n] || '').trim();
        item['liveUrl' + n] = '';
        item['liveLabel' + n] = String(meta['liveLabel' + n] || '').trim();
        if (!url) continue;
        if (!/^https?:\/\//.test(url)) {
          fail(where, `liveUrl${n} "${url}" must be an absolute http(s) URL`);
        }
        if (!item[n === 2 ? 'liveUrl' : 'liveUrl2']) {
          fail(where, `liveUrl${n} needs liveUrl${n === 2 ? '' : '2'} to sit beside`);
        }
        item['liveUrl' + n] = url;
        item['liveLabel' + n] = item['liveLabel' + n] || 'Launch application';
      }
    }

    items.push(item);
  }

  if (kind === 'perspectives') items.sort((a, b) => b.date - a.date);
  else items.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

  return items;
}

/* ------------------------------------------------------------------ *
 * templates
 * ------------------------------------------------------------------ */
const FONTS = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">`;

function page({ title, description, body, canonical, baseUrl }) {
  const url = canonical && baseUrl ? baseUrl.replace(/\/$/, '') + canonical : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${url ? `<link rel="canonical" href="${esc(url)}">` : ''}
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="website">
${url ? `<meta property="og:url" content="${esc(url)}">` : ''}
<link rel="icon" href="/uploads/DiothasIcon.png">
${FONTS}
<link rel="stylesheet" href="/assets/site.css">
</head>
<body>
${body}
</body>
</html>
`;
}

// Anchors live on the home page. Everywhere else they need to point back at it.
const href = (h, atHome) => (h.startsWith('#') && !atHome ? `/${h}` : h);

function nav(site, atHome) {
  const links = (site.nav || [])
    .map((n) => `<a class="nav__link" href="${esc(href(n.link.href, atHome))}">${esc(n.link.label)}</a>`)
    .join('\n        ');
  return `<header class="nav">
    <div class="wide nav__inner">
      <a class="nav__brand" href="/">
        <img class="nav__logo" src="/${esc(site.logo.src)}" alt="${esc(site.logo.alt)}">
        <span class="nav__names">
          <span class="nav__name">${esc(site.brandName)}</span>
          <span class="nav__tag">${esc(site.brandTagline)}</span>
        </span>
      </a>
      <nav class="nav__links">
        ${links}
        <a class="btn-brass" href="${esc(site.cta.href)}">${esc(site.cta.label)}</a>
      </nav>
    </div>
  </header>`;
}

function fullFooter(footer, atHome) {
  const cols = (footer.columns || []).map((col) => `
        <div class="footer__col">
          <div class="footer__colhead">${esc(col.heading)}</div>
          ${(col.links || []).map((l) => `<a class="footer__link" href="${esc(href(l.link.href, atHome))}">${esc(l.link.label)}</a>`).join('\n          ')}
        </div>`).join('');

  return `<footer class="footer">
    <div class="wide footer__top">
      <div class="footer__brandcol">
        <div class="footer__brandrow">
          <img class="footer__logo" src="/${esc(footer.logo.src)}" alt="${esc(footer.logo.alt)}">
          <span class="footer__name">${esc(footer.brandName)}</span>
        </div>
        <p class="footer__blurb">${esc(footer.blurb)}</p>
      </div>
      <div class="footer__cols">${cols}
      </div>
    </div>
    <div class="footer__bar">
      <span>${esc(footer.copyright)}</span>
      <span>${esc(footer.tagline)}</span>
    </div>
  </footer>`;
}

function slimFooter(footer, site) {
  return `<footer class="footer footer--slim">
    <div class="footer__bar">
      <span>${esc(footer.copyright)}</span>
      <a href="mailto:${esc(site.contactEmail)}">${esc(String(site.contactEmail).toUpperCase())}</a>
    </div>
  </footer>`;
}

function tile(item, big) {
  const cls = big ? 'apphead__tile' : 'tile tile--mono';
  if (item.hasIcon) {
    return `<img class="${big ? 'apphead__icon' : 'tile'}" src="${esc(item.iconUrl)}" alt="${esc(item.name)} icon">`;
  }
  return `<div class="${cls} tile--${item.variant}"><span class="tile__letter">${esc(item.monogram)}</span></div>`;
}

/* ---------------------------- home ---------------------------- */
function homePage(cms, perspectives, workshop) {
  const { site, hero, about, contact, footer } = cms;
  const p = cms.perspectives;
  const w = cms.workshop;

  const themes = [];
  for (const a of perspectives) if (!themes.includes(a.category)) themes.push(a.category);

  // Every perspective gets the same "Looking Far Ahead"-style box; they live in
  // a horizontal snap-scroller — 3 across on desktop, 1 across on mobile — so the
  // row simply scrolls as more perspectives are published.
  const realCards = perspectives.map((a) => `
        <a class="pcard" href="${esc(a.url)}">
          <div class="pcard__panel">
            <img src="${esc(a.iconUrl)}" alt="">
            <div class="featured__vignette"></div>
          </div>
          <div class="pcard__body">
            <div class="cat">${esc(a.category)}</div>
            <h3 class="pcard__title">${esc(a.title)}</h3>
            <p class="pcard__excerpt">${esc(a.summary)}</p>
            <div class="meta">
              <span>${a.readTime} MIN READ</span>
            </div>
          </div>
        </a>`);

  // Keep at least three slots filled: real perspectives first, then "forthcoming"
  // placeholders. With three or more real perspectives the placeholders vanish
  // and the grid simply wraps into as many rows as the essays need.
  const placeholderCards = Array.from({ length: Math.max(0, 3 - perspectives.length) }, () => `
        <div class="pcard pcard--soon">
          <div class="pcard__panel pcard__panel--soon"><span class="pcard__diamond">◆</span></div>
          <div class="pcard__body">
            <div class="cat">FORTHCOMING</div>
            <h3 class="pcard__title">A new perspective is taking shape</h3>
            <p class="pcard__excerpt">The next essay is on the workbench. Check back soon.</p>
            <div class="meta"><span>COMING SOON</span></div>
          </div>
        </div>`);

  const perspCards = [...realCards, ...placeholderCards].join('');

  const cards = workshop.map((app) => `
          <a class="card" href="${esc(app.url)}">
            ${tile(app, false)}
            <div style="flex:1">
              <div class="card__head">
                <h3 class="card__name">${esc(app.name)}</h3>
                <span class="pill ${app.status.cls}">${esc(app.status.label)}</span>
              </div>
              <p class="card__desc">${esc(app.summary)}</p>
              <div class="card__tags">${esc(app.tags)}</div>
            </div>
          </a>`).join('');

  const body = `<div class="shell">
  <div class="glow glow--cyan"></div>
  <div class="glow glow--brass"></div>

  ${nav(site, true)}

  <section class="hero" id="top">
    <div class="hero__bg hero__bg--back" style="background-image:url('/${esc(hero.layerBack.src)}')"></div>
    <div class="hero__bg hero__bg--mid" style="background-image:url('/${esc(hero.layerMid.src)}')"></div>
    <div class="hero__bg hero__bg--craft" style="background-image:url('/${esc(hero.layerCraft.src)}')"></div>
    <div class="hero__bg hero__bg--front" style="background-image:url('/${esc(hero.layerFront.src)}')"></div>
    <div class="hero__scrim-a"></div>
    <div class="hero__scrim-b"></div>
    <div class="wide hero__inner">
      <div class="hero__col">
        <div class="hero__eyebrow"><span class="hero__rule"></span>${esc(hero.eyebrow)}</div>
        <h1 class="hero__title">${esc(hero.title)}</h1>
        <p class="hero__subtitle">${esc(hero.subtitle)}</p>
        ${(hero.paragraphs || []).map((x) => `<p class="hero__p">${esc(x.text)}</p>`).join('\n        ')}
        ${(hero.closingLines && hero.closingLines.length) ? `<div class="hero__closing">
          ${hero.closingLines.map((x) => `<p>${esc(x.text)}</p>`).join('\n          ')}
        </div>` : ''}
        <div class="hero__ctas">
          <a class="btn-primary" href="${esc(hero.primaryCta.href)}">${esc(hero.primaryCta.label)} <span>→</span></a>
          <a class="btn-ghost" href="${esc(hero.secondaryCta.href)}">${esc(hero.secondaryCta.label)}</a>
        </div>
      </div>
    </div>
  </section>

  <section class="wide section" id="writing">
    <div class="sechead">
      <div>
        <div class="kicker">${esc(p.sectionNo)}, ${esc(p.kicker)}</div>
        <h2 class="h2">${esc(p.heading)}</h2>
      </div>
      <a class="viewall" href="/perspectives/">${esc(p.viewAll.label)}</a>
    </div>

    <div class="persp-grid">${perspCards}
    </div>

    <div class="themes">
      <div class="kicker">${esc(p.themesLabel)}</div>
      <div class="themes__row">
        ${themes.map((t) => `<span class="chip">${esc(titleCase(t))}</span>`).join('\n        ')}
      </div>
    </div>
  </section>

  <section class="band" id="work">
    <div class="wide section">
      <div class="sechead">
        <div class="work__intro">
          <div class="kicker">${esc(w.sectionNo)}, ${esc(w.kicker)}</div>
          <h2 class="h2">${esc(w.heading)}</h2>
          <p>${esc(w.body)}</p>
        </div>
        <a class="viewall" href="/workshop/">${esc(w.viewAll.label)}</a>
      </div>
      <div class="card-grid">${cards}
      </div>
    </div>
  </section>

  <section class="wide section" id="about">
    <div class="about-grid">
      <div class="about__emblem-wrap">
        <img class="about__emblem" src="/${esc(about.emblem.src)}" alt="${esc(about.emblem.alt)}">
      </div>
      <div>
        <div class="kicker">${esc(about.sectionNo)}, ${esc(about.kicker)}</div>
        <h2 class="about__h2">${esc(about.heading)}</h2>
        <p class="about__p">${esc(about.body1)}</p>
        ${about.established ? `<div class="about__est">${esc(about.established)}</div>` : ''}
        <div class="about__cta">
          <a class="btn-primary" href="${esc(site.cta.href)}">${esc(site.cta.label)} <span>→</span></a>
        </div>
      </div>
    </div>
  </section>

  <section class="contact" id="contact">
    <div class="contact__inner">
      <div class="kicker">${esc(contact.kicker)}</div>
      <h2 class="contact__h2">${esc(contact.heading)}</h2>
      <a class="contact__btn" href="mailto:${esc(contact.email)}">${esc(contact.email)}</a>
    </div>
  </section>

  ${fullFooter(footer, true)}
</div>`;

  return page({
    title: `${site.brandName}, ${hero.subtitle}`,
    description: (hero.paragraphs && hero.paragraphs[0] && hero.paragraphs[0].text) || site.brandTagline,
    body, canonical: '/', baseUrl: site.baseUrl,
  });
}

/* ---------------------------- article ---------------------------- */
function articlePage(cms, a) {
  const { site, footer } = cms;
  const author = a.author || site.brandName.toUpperCase();

  const body = `<div class="shell">
  ${nav(site, false)}

  <header class="dochead">
    <div class="dochead__inner">
      <div class="dochead__nav">
        <a class="backlink" href="/perspectives/">← ALL PERSPECTIVES</a>
        <a class="backlink" href="/">⌂ BACK TO FUTURE</a>
      </div>
      <div class="arthead__row">
        <img class="arthead__icon" src="${esc(a.iconUrl)}" alt="">
        <div style="padding-top:4px">
          <div class="arthead__cat">${esc(a.category)}</div>
          <div class="arthead__meta">
            <span>${a.readTime} MIN READ</span><span class="meta__dot">·</span><span>${esc(author)}</span>
          </div>
        </div>
      </div>
      <h1 class="doc__title">${esc(a.title)}</h1>
      ${a.subtitle ? `<p class="doc__subtitle">${esc(a.subtitle)}</p>` : ''}
    </div>
  </header>

  <article class="doc">
    <div class="prose">
${a.body}
    </div>

    <div class="endrule">
      <span></span><span class="endrule__mark">◆</span><span></span>
    </div>

    <div class="docnav">
      <div class="docnav__btns">
        <a class="btn-ghost" href="/perspectives/">← More Perspectives</a>
        <a class="btn-ghost" href="/">⌂ Back to Future</a>
      </div>
      <a class="docnav__side" href="mailto:${esc(site.contactEmail)}">${esc(site.contactEmail)}</a>
    </div>
  </article>

  ${slimFooter(footer, site)}
</div>`;

  return page({
    title: `${a.title}, ${site.brandName}`,
    description: a.summary,
    body, canonical: a.url, baseUrl: site.baseUrl,
  });
}

/* ---------------------------- workshop app ---------------------------- */
const linkKind = (url) => /\/\/play\.google\.com\//.test(url) ? 'Google Play'
  : /\/\/apps\.apple\.com\//.test(url) ? 'App Store'
    : 'Web app';

// Dark modules on a light tile with the standard four-module quiet zone:
// a code drawn in the site's dark palette would not scan.
function qrSvg(url, label) {
  const { size, data } = QRCode.create(url, { errorCorrectionLevel: 'M' }).modules;
  const quiet = 4;
  const box = size + quiet * 2;
  let d = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[y * size + x]) d += `M${x + quiet},${y + quiet}h1v1h-1z`;
    }
  }
  return `<svg class="qr__code" viewBox="0 0 ${box} ${box}" role="img" aria-label="${esc(label)}" shape-rendering="crispEdges"><rect width="${box}" height="${box}" fill="#f6f0e2"/><path d="${d}" fill="#18242f"/></svg>`;
}

function appPage(cms, app) {
  const { site, footer } = cms;

  // A download stays on-origin and must not open a tab; a coming-soon app has
  // no link at all, so it gets no primary button rather than a dead one.
  const primaryCta = !app.liveUrl ? ''
    : app.isDownload
      ? `<a class="btn-primary" href="${esc(app.liveUrl)}" download="${esc(app.downloadName)}">${esc(app.liveLabel)} <span>↓</span></a>`
      : `<a class="btn-primary" href="${esc(app.liveUrl)}" target="_blank" rel="noopener">${esc(app.liveLabel)} <span>↗</span></a>`;

  const storeCtas = [2, 3].map((n) => !app['liveUrl' + n] ? ''
    : `<a class="btn-primary" href="${esc(app['liveUrl' + n])}" target="_blank" rel="noopener">${esc(app['liveLabel' + n])} <span>↗</span></a>`).join('\n            ');

  // An available app gets a scannable code for each hosted link, so a visitor
  // at a desk can open it on a phone. Downloads and unreleased apps get none.
  const qrLinks = app.status.key === 'IN DEVELOPMENT' ? []
    : ['', 2, 3].filter((n) => app['liveUrl' + n] && !(n === '' && app.isDownload)).map((n) => app['liveUrl' + n]);
  const qrRow = !qrLinks.length ? '' : `<div class="apphead__qr">
            ${qrLinks.map((url) => `<a class="qr" href="${esc(url)}" target="_blank" rel="noopener">${qrSvg(url, `QR code for ${app.name}, ${linkKind(url)}`)}<span class="qr__label">${esc(linkKind(url))}</span></a>`).join('\n            ')}
          </div>`;

  const footLinks = !app.liveUrl ? [] : [
    app.isDownload
      ? `<a class="docnav__live" href="${esc(app.liveUrl)}" download="${esc(app.downloadName)}">${esc(app.liveLabel)} ↓</a>`
      : `<a class="docnav__live" href="${esc(app.liveUrl)}" target="_blank" rel="noopener">${esc(app.liveLabel)} ↗</a>`,
    ...[2, 3].filter((n) => app['liveUrl' + n]).map((n) =>
      `<a class="docnav__live" href="${esc(app['liveUrl' + n])}" target="_blank" rel="noopener">${esc(app['liveLabel' + n])} ↗</a>`),
  ];
  const footCta = !footLinks.length
    ? `<span class="docnav__side">Not yet released, <a href="mailto:${esc(site.contactEmail)}">ask to be told when it is</a></span>`
    : footLinks.length === 1 ? footLinks[0]
      : `<div class="docnav__btns">${footLinks.join('\n        ')}</div>`;

  const body = `<div class="shell">
  ${nav(site, false)}

  <header class="dochead">
    <div class="dochead__inner">
      <a class="backlink" href="/workshop/">← THE WORKSHOP</a>
      <div class="apphead__row">
        ${tile(app, true)}
        <div class="apphead__body">
          <div class="apphead__namerow">
            <h1 class="apphead__name">${esc(app.name)}</h1>
            <span class="pill pill--lg ${app.status.cls}">${esc(app.status.label)}</span>
          </div>
          ${app.subtitle ? `<p class="apphead__sub">${esc(app.subtitle)}</p>` : ''}
          <div class="apphead__tags">${esc(app.tags)}</div>
          <div class="apphead__ctas">
            ${primaryCta}
            ${storeCtas}
            <a class="btn-ghost" href="${esc(site.cta.href)}">${esc(site.cta.label)}</a>
          </div>
          ${qrRow}
        </div>
      </div>
    </div>
  </header>

  <article class="doc">
    <div class="prose">
${app.body}
    </div>

    <div class="endrule">
      <span></span><span class="endrule__mark">◆</span><span></span>
    </div>

    <div class="docnav">
      <a class="btn-ghost" href="/workshop/">← Back to the Workshop</a>
      ${footCta}
    </div>
  </article>

  ${slimFooter(footer, site)}
</div>`;

  return page({
    title: `${app.name}, ${site.brandName}`,
    description: app.summary,
    body, canonical: app.url, baseUrl: site.baseUrl,
  });
}

/* ---------------------------- index pages ----------------------------
 * Not in the prototype. The design's "All Perspectives →" pointed at the
 * home section anchor, which silently strands the sixth article onward.
 * Built from the existing tokens. */
function indexPage(cms, { heading, blurb, rows, canonical, backLabel }) {
  const { site, footer } = cms;

  const body = `<div class="shell">
  ${nav(site, false)}

  <header class="indexhead">
    <div class="indexhead__inner">
      <a class="backlink" href="/">← ${esc(backLabel)}</a>
      <h1>${esc(heading)}</h1>
      <p>${esc(blurb)}</p>
    </div>
  </header>

  <div class="wide section">
    <div class="indexlist">${rows}
    </div>
  </div>

  ${fullFooter(footer, false)}
</div>`;

  return page({ title: `${heading}, ${site.brandName}`, description: blurb, body, canonical, baseUrl: site.baseUrl });
}

function perspectivesIndex(cms, items) {
  const rows = items.map((a) => `
      <a class="indexrow" href="${esc(a.url)}">
        <img class="indexrow__icon" src="${esc(a.iconUrl)}" alt="">
        <div>
          <div class="postrow__cat">${esc(a.category)}</div>
          <h2 class="indexrow__title">${esc(a.title)}</h2>
          <p class="indexrow__excerpt">${esc(a.summary)}</p>
          <div class="meta"><span>${a.readTime} MIN READ</span></div>
        </div>
      </a>`).join('');

  return indexPage(cms, {
    heading: 'All Perspectives',
    blurb: cms.perspectives.heading,
    rows: rows || '\n      <p class="indexrow__excerpt">Nothing published yet.</p>',
    canonical: '/perspectives/',
    backLabel: 'HOME',
  });
}

function workshopIndex(cms, items) {
  const rows = items.map((app) => `
      <a class="indexrow" href="${esc(app.url)}">
        ${app.hasIcon
          ? `<img class="indexrow__icon" src="${esc(app.iconUrl)}" alt="">`
          : `<div class="indexrow__icon tile--mono tile--${app.variant}"><span class="tile__letter" style="font-size:24px">${esc(app.monogram)}</span></div>`}
        <div>
          <div class="card__head">
            <h2 class="indexrow__title" style="margin:0">${esc(app.name)}</h2>
            <span class="pill ${app.status.cls}">${esc(app.status.label)}</span>
          </div>
          <p class="indexrow__excerpt">${esc(app.summary)}</p>
          <div class="card__tags">${esc(app.tags)}</div>
        </div>
      </a>`).join('');

  return indexPage(cms, {
    heading: 'All Projects',
    blurb: cms.workshop.body,
    rows: rows || '\n      <p class="indexrow__excerpt">Nothing published yet.</p>',
    canonical: '/workshop/',
    backLabel: 'HOME',
  });
}

function notFoundPage(cms) {
  const { site, footer } = cms;
  const body = `<div class="shell">
  ${nav(site, false)}
  <div class="notfound">
    <h1>The mechanism has no gear here.</h1>
    <p>That page does not exist. It may have been renamed, or never wound at all.</p>
    <a class="btn-primary" href="/">Return to the workshop <span>→</span></a>
  </div>
  ${slimFooter(footer, site)}
</div>`;
  return page({ title: `Not found, ${site.brandName}`, description: 'Page not found.', body, canonical: '', baseUrl: site.baseUrl });
}

/* ---------------------------- standalone pages ---------------------------- */
// content/pages/<slug>/index.md -> /<slug>/  — one-off pages (legal, etc.) with
// no card and no listing. Front matter: title (required), subtitle, description.
function readPages() {
  const base = path.join(ROOT, 'content', 'pages');
  if (!fs.existsSync(base)) return [];
  const items = [];
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const slug = entry.name;
    const dir = path.join(base, slug);
    const where = `content/pages/${slug}`;
    if (!SLUG_RE.test(slug)) { fail(where, 'folder name must be lowercase kebab-case — it becomes the URL'); continue; }
    const mdFile = path.join(dir, 'index.md');
    if (!fs.existsSync(mdFile)) { fail(where, 'has no index.md'); continue; }
    const raw = fs.readFileSync(mdFile, 'utf8');
    const match = raw.match(FRONT_MATTER);
    if (!match) { fail(`${where}/index.md`, 'is missing its `---` front matter block'); continue; }
    let meta;
    try { meta = yaml.load(match[1], { schema: yaml.CORE_SCHEMA }) || {}; }
    catch (e) { fail(`${where}/index.md`, `front matter is not valid YAML: ${e.message}`); continue; }
    if (meta.draft === true) continue;
    const title = String(meta.title || '').trim();
    if (!title) fail(where, 'front matter needs a `title`');
    const url = meta.url
      ? '/' + String(meta.url).trim().replace(/^\/+|\/+$/g, '') + '/'
      : `/${slug}/`;
    const iconFile = meta.icon ? String(meta.icon).trim() : null;
    if (iconFile && !fs.existsSync(path.join(dir, iconFile))) {
      fail(where, `icon "${iconFile}" is declared but not present in the folder`);
    }
    items.push({
      slug, dir, url, out: url.replace(/^\/+|\/+$/g, ''), title,
      subtitle: String(meta.subtitle || '').trim(),
      description: String(meta.description || meta.subtitle || title).trim(),
      theme: String(meta.theme || '').trim(),
      iconUrl: iconFile ? `${url}${iconFile}` : null,
      body: renderBody(raw.slice(match[0].length), `${where}/index.md`, dir),
    });
  }
  return items;
}

function staticPage(cms, p) {
  const { site, footer } = cms;
  if (APP_THEMES[p.theme]) return themedPage(cms, p, APP_THEMES[p.theme]);
  if (p.theme) fail(`content/pages/${p.slug}`, `unknown theme "${p.theme}" — use one of: ${Object.keys(APP_THEMES).join(', ')}`);

  const body = `<div class="shell">
  ${nav(site, false)}

  <header class="dochead">
    <div class="dochead__inner">
      <h1 class="doc__title">${esc(p.title)}</h1>
      ${p.subtitle ? `<p class="doc__subtitle">${esc(p.subtitle)}</p>` : ''}
    </div>
  </header>

  <article class="doc">
    <div class="prose">
${p.body}
    </div>
  </article>

  ${slimFooter(footer, site)}
</div>`;
  return page({
    title: `${p.title}, ${site.brandName}`,
    description: p.description,
    body, canonical: p.url, baseUrl: site.baseUrl,
  });
}

/**
 * App themes, keyed by the `theme` front-matter value. The key `tip-jar`
 * predates the rename to Tip Smart and is kept so existing pages still match.
 * `root` is the page's colour variables; the rest are the few values the
 * shared template can't express through them.
 */
const APP_THEMES = {
  'tip-jar': {
    name: 'Tip Smart',
    root: `--tj-top: #57c3c4; --tj-bottom: #1c6a6f; --tj-card: #fbfaf5;
      --tj-ink: #17393c; --tj-sub: #4d6d70; --tj-hair: #e3ded0;
      --tj-gold: #d79b1f;`,
    font: '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif',
    shadow: 'rgba(10,40,42,0.28)',
    link: 'var(--tj-bottom)',
    linkRule: 'rgba(28,106,111,0.35)',
  },
  // AisleFox brand tokens (AisleFox repo, brand/tokens.json).
  aislefox: {
    name: 'AisleFox',
    root: `--tj-top: #256B35; --tj-bottom: #1E3A24; --tj-card: #FFFFFF;
      --tj-ink: #1E3A24; --tj-sub: #4A5E4F; --tj-hair: #E6E0D2;`,
    font: 'Nunito, -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif',
    shadow: 'rgba(10,30,15,0.30)',
    link: '#256B35',
    linkRule: 'rgba(37,107,53,0.35)',
  },
};

/**
 * A page carrying an app `theme` gets that app's own visual identity instead
 * of the Diothas dark/brass theme — it's an app-facing support or legal page,
 * not a Workshop piece, so it shouldn't look like one. Self-contained: its own
 * <style>, no dependency on assets/site.css, no Diothas nav/footer chrome.
 * A one-line credit links back to the main site instead.
 */
function themedPage(cms, p, theme) {
  const { site } = cms;
  const style = `
    :root {
      ${theme.root}
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh;
      font-family: ${theme.font};
      background: linear-gradient(180deg, var(--tj-top) 0%, var(--tj-bottom) 100%);
      background-attachment: fixed;
      color: var(--tj-ink);
    }
    .tj-wrap { max-width: 720px; margin: 0 auto; padding: 48px 20px 64px; }
    .tj-head { text-align: center; color: #fff; margin-bottom: 28px; }
    .tj-icon {
      width: 84px; height: 84px; border-radius: 20px; display: block; margin: 0 auto 18px;
      box-shadow: 0 10px 28px rgba(0,0,0,0.28), 0 0 0 1px rgba(255,255,255,0.15);
    }
    .tj-app { font-size: 15px; font-weight: 700; letter-spacing: 1.5px; text-transform: uppercase; opacity: 0.92; margin: 0 0 6px; }
    .tj-title { font-size: 32px; font-weight: 800; margin: 0 0 8px; letter-spacing: -0.3px; }
    .tj-subtitle { font-size: 14.5px; opacity: 0.88; margin: 0; }
    .tj-card {
      background: var(--tj-card); border-radius: 20px;
      box-shadow: 0 20px 50px ${theme.shadow};
      padding: 40px clamp(22px, 5vw, 48px);
    }
    .tj-card h2 {
      font-size: 16.5px; font-weight: 800; color: var(--tj-ink);
      margin: 32px 0 10px; padding-top: 20px; border-top: 1px solid var(--tj-hair);
    }
    .tj-card h2:first-child { margin-top: 0; padding-top: 0; border-top: none; }
    .tj-card p { font-size: 15px; line-height: 1.7; color: var(--tj-sub); margin: 0 0 4px; }
    .tj-card strong { color: var(--tj-ink); }
    .tj-card a { color: ${theme.link}; font-weight: 600; text-decoration: none; border-bottom: 1px solid ${theme.linkRule}; }
    .tj-card a:hover { border-color: ${theme.link}; }
    .tj-foot { text-align: center; margin-top: 28px; font-size: 12.5px; color: rgba(255,255,255,0.82); }
    .tj-foot a { color: #fff; font-weight: 600; text-decoration: none; border-bottom: 1px solid rgba(255,255,255,0.4); }
    .tj-foot a:hover { border-color: #fff; }
    @media (max-width: 480px) {
      .tj-title { font-size: 26px; }
      .tj-card { border-radius: 16px; padding: 28px clamp(18px,5vw,28px); }
    }`;

  const body = `<div class="tj-wrap">
  <header class="tj-head">
    ${p.iconUrl ? `<img class="tj-icon" src="${esc(p.iconUrl)}" alt="${esc(theme.name)}">` : ''}
    <div class="tj-app">${esc(theme.name)}</div>
    <h1 class="tj-title">${esc(p.title)}</h1>
    ${p.subtitle ? `<p class="tj-subtitle">${esc(p.subtitle)}</p>` : ''}
  </header>

  <article class="tj-card">
${p.body}
  </article>

  <div class="tj-foot">
    ${esc(theme.name)} is a mobile application by <a href="${esc(site.baseUrl)}">${esc(site.brandName)}</a>
  </div>
</div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.title)}, ${esc(theme.name)}</title>
<meta name="description" content="${esc(p.description)}">
${p.url && site.baseUrl ? `<link rel="canonical" href="${esc(site.baseUrl.replace(/\/$/, '') + p.url)}">` : ''}
${p.iconUrl ? `<link rel="icon" href="${esc(p.iconUrl)}">` : ''}
<style>${style}</style>
</head>
<body>
${body}
</body>
</html>
`;
}

function sitemap(baseUrl, urls) {
  const base = String(baseUrl || '').replace(/\/$/, '');
  const entries = urls.map(({ loc, lastmod }) =>
    `  <url><loc>${esc(base + loc)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</urlset>
`;
}

/* ------------------------------------------------------------------ *
 * build
 * ------------------------------------------------------------------ */
function build() {
  const cms = loadCms();
  const perspectives = readItems('perspectives');
  const workshop = readItems('workshop');
  const pages = readPages();

  if (problems.length) {
    console.error(`\n  Build failed — ${problems.length} problem${problems.length > 1 ? 's' : ''}:\n`);
    for (const p of problems) console.error(`  • ${p}\n`);
    console.error('  Nothing was written. Fix the above and run again.\n');
    process.exit(1);
  }

  emptyDir(OUT);

  copyDir(path.join(ROOT, 'uploads'), path.join(OUT, 'uploads'));
  copyDir(path.join(ROOT, 'assets'), path.join(OUT, 'assets'));
  // Static passthrough: anything in public/ is copied verbatim to the site
  // root (ad-network verification files, favicons, etc. — no HTML wrapper).
  copyDir(path.join(ROOT, 'public'), OUT);

  writeFile('index.html', homePage(cms, perspectives, workshop));
  writeFile('404.html', notFoundPage(cms));
  writeFile('perspectives/index.html', perspectivesIndex(cms, perspectives));
  writeFile('workshop/index.html', workshopIndex(cms, workshop));

  for (const a of perspectives) {
    writeFile(`perspectives/${a.slug}/index.html`, articlePage(cms, a));
    copyItemAssets(a);
  }
  for (const app of workshop) {
    writeFile(`workshop/${app.slug}/index.html`, appPage(cms, app));
    copyItemAssets(app);
  }
  for (const p of pages) {
    writeFile(`${p.out}/index.html`, staticPage(cms, p));
    for (const entry of fs.readdirSync(p.dir, { withFileTypes: true })) {
      if (entry.name === 'index.md') continue;
      const src = path.join(p.dir, entry.name);
      const dst = path.join(OUT, p.out, entry.name);
      if (entry.isDirectory()) copyDir(src, dst);
      else { mkdirp(path.dirname(dst)); fs.copyFileSync(src, dst); }
    }
  }

  const urls = [
    { loc: '/' },
    { loc: '/perspectives/' },
    { loc: '/workshop/' },
    ...perspectives.map((a) => ({ loc: a.url, lastmod: isoDate(a.date) })),
    ...workshop.map((a) => ({ loc: a.url })),
    ...pages.map((p) => ({ loc: p.url })),
  ];
  writeFile('sitemap.xml', sitemap(cms.site.baseUrl, urls));
  writeFile('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${String(cms.site.baseUrl || '').replace(/\/$/, '')}/sitemap.xml\n`);

  console.log(`  Built ${perspectives.length} perspective${perspectives.length === 1 ? '' : 's'} and ${workshop.length} workshop page${workshop.length === 1 ? '' : 's'} into dist/`);
  const drafted = countDrafts();
  if (drafted) console.log(`  ${drafted} item${drafted === 1 ? '' : 's'} skipped as draft.`);
}

function copyItemAssets(item) {
  for (const entry of fs.readdirSync(item.dir, { withFileTypes: true })) {
    if (entry.name === 'index.md') continue;
    const src = path.join(item.dir, entry.name);
    const dst = path.join(OUT, item.kind, item.slug, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else { mkdirp(path.dirname(dst)); fs.copyFileSync(src, dst); }
  }
}

function countDrafts() {
  let n = 0;
  for (const kind of ['perspectives', 'workshop']) {
    const base = path.join(ROOT, 'content', kind);
    if (!fs.existsSync(base)) continue;
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const f = path.join(base, e.name, 'index.md');
      if (fs.existsSync(f) && /^draft:\s*true\s*$/m.test(fs.readFileSync(f, 'utf8'))) n++;
    }
  }
  return n;
}

build();
