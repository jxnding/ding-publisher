// Publisher: pick an episode, copy its paste-ready text and file paths, platform by platform.
// Zero dependencies. Reads <episode>/renders/publishing.md (see OUTPUTS.md).
// Writes to an episode only when the page assigns a cover or video: that updates the Outputs row in publishing.md.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { youtubeStatus, youtubeAuthUrl, youtubeExchangeCode, uploadEpisodeToYouTube, probeVideo } from './youtube_api.mjs';
import { xStatus, xAuthUrl, xExchangeCode, uploadEpisodeToX } from './x_api.mjs';
import { metaStatus, uploadEpisodeToMeta } from './meta_api.mjs';
import { tiktokStatus, tiktokAuthUrl, tiktokExchangeCode, tiktokCreatorInfo, tiktokPublishStatus, uploadEpisodeToTikTok } from './tiktok_api.mjs';
import { bilibiliStatus, uploadEpisodeToBilibili } from './bilibili_api.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.PUBLISHER_ROOT ? path.resolve(process.env.PUBLISHER_ROOT) : path.resolve(HERE, '..', '..');           // workspace root (all episodes live under it)
const PUBLIC = path.join(HERE, 'public');
const PORT = Number(process.env.PORT || 4400);
const SKIP = new Set(['.git', '.claude', 'node_modules', 'TOOLS', 'DIST', 'TESTS', 'FX', 'SFX', 'ANALYSIS', 'ANALYTICS']);
const MEDIA = /\.(mp4|mov|m4v|jpe?g|png|srt|wav|m4a)$/i;
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v', '.srt': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav', '.m4a': 'audio/mp4' };

// Cached media dimension/duration probing so episode loads stay instant.
const mediaMetaCache = new Map();
function probeMedia(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  let st; try { st = fs.statSync(filePath); } catch { return null; }
  const key = `${filePath}|${st.mtimeMs}|${st.size}`;
  if (mediaMetaCache.has(key)) return mediaMetaCache.get(key);
  let meta = null;
  if (/\.(mp4|mov|m4v)$/i.test(filePath)) {
    const p = probeVideo(filePath);
    if (p) meta = { ...p, orientation: p.width > p.height ? 'horizontal' : p.height > p.width ? 'vertical' : 'square' };
  } else if (/\.(jpe?g|png)$/i.test(filePath)) {
    try {
      const out = execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', filePath], { encoding: 'utf8', timeout: 3000 });
      const w = Number((out.match(/pixelWidth:\s*(\d+)/) || [])[1] || 0);
      const h = Number((out.match(/pixelHeight:\s*(\d+)/) || [])[1] || 0);
      if (w && h) meta = { width: w, height: h, orientation: w > h ? 'horizontal' : h > w ? 'vertical' : 'square' };
    } catch {}
  } else if (/\.srt$/i.test(filePath)) {
    try {
      const txt = fs.readFileSync(filePath, 'utf8');
      const cues = (txt.match(/\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/g) || []).length;
      meta = { cues };
    } catch {}
  }
  mediaMetaCache.set(key, meta);
  return meta;
}

function summarizeEpisode(dir, rel, name, group, pubStat) {
  const st = readState(dir);
  let hasEn = false, hasZh = false, hasVideo = false, hasLandscape = false;
  try {
    const md = fs.readFileSync(path.join(dir, 'renders', 'publishing.md'), 'utf8');
    hasEn = /^##\s+Title\b/im.test(md) || /^##\s+Description\b/im.test(md);
    hasZh = /^##\s+中文\b/im.test(md) || /^##\s+[一-鿿]/m.test(md);
    hasVideo = /\.(mp4|mov|m4v)\)/i.test(md);
    hasLandscape = /\|\s*(?:Chinese landscape|Widescreen|Landscape English|Delivery landscape)/im.test(md);
  } catch {}
  return {
    id: rel,
    name,
    group,
    mtime: pubStat.mtimeMs,
    created: fs.statSync(dir).birthtimeMs || pubStat.mtimeMs,
    done: st.done,
    uploads: st.uploads,
    prefs: st.prefs || {},
    hasEn,
    hasZh,
    hasVideo,
    hasLandscape,
  };
}

// ---------------------------------------------------------------- episodes
function findEpisodes() {
  const out = [];
  const walk = (dir, depth) => {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP.has(e.name)) continue;
      const d = path.join(dir, e.name);
      const pub = path.join(d, 'renders', 'publishing.md');
      if (fs.existsSync(pub)) {
        const rel = path.relative(ROOT, d);
        out.push(summarizeEpisode(d, rel, e.name, path.dirname(rel) === '.' ? '' : path.dirname(rel), fs.statSync(pub)));
      } else if (depth < 2) walk(d, depth + 1);
    }
  };
  walk(ROOT, 0);
  return out.sort((a, b) => b.mtime - a.mtime);
}

// ---------------------------------------------------------------- Publisher's own state
// Edits to text fields and the per-platform "posted" marks live in <episode>/renders/publisher.json, never in publishing.md.
// Shape: { "edits": { "<platform>|<field label>": "text" }, "done": { "<platform>": true } }
function statePath(dir) { return path.join(dir, 'renders', 'publisher.json'); }
function readState(dir) {
  try {
    const s = JSON.parse(fs.readFileSync(statePath(dir), 'utf8'));
    return { edits: s.edits || {}, done: s.done || {}, uploads: s.uploads || {}, prefs: s.prefs || {} };
  }
  catch { return { edits: {}, done: {}, uploads: {}, prefs: {} }; }
}
function writeState(dir, st) {
  const clean = {
    edits: st.edits || {},
    done: Object.fromEntries(Object.entries(st.done || {}).filter(([, v]) => v)),
  };
  if (st.uploads && Object.keys(st.uploads).length) clean.uploads = st.uploads;
  if (st.prefs && Object.keys(st.prefs).length) clean.prefs = st.prefs;
  const f = statePath(dir), tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 2) + '\n'); fs.renameSync(tmp, f);
  return clean;
}

// Manual file assignment from the page. The uploader matches these row starts exactly (OUTPUTS.md).
const ASSIGN = {
  cover:   { canon: 'Cover (selected)', exts: /\.(jpe?g|png)$/i, detail: 'Selected by hand in Publisher.' },
  landscapeCover: { canon: 'Cover (widescreen)', exts: /\.(jpe?g|png)$/i, detail: 'Selected by hand in Publisher.' },
  zhCover: { canon: 'Cover (Chinese)', exts: /\.(jpe?g|png)$/i, detail: 'Selected by hand in Publisher.' },
  video:   { canon: 'Delivery video', exts: /\.(mp4|mov|m4v)$/i, detail: 'Selected by hand in Publisher.' },
  landscapeVideo: { canon: 'Widescreen 16:9', exts: /\.(mp4|mov|m4v)$/i, detail: 'Selected by hand in Publisher.' },
  zhVideo: { canon: 'Chinese version', exts: /\.(mp4|mov|m4v)$/i, detail: 'Selected by hand in Publisher.' },
  zhLandscape:      { canon: 'Chinese landscape', exts: /\.(mp4|mov|m4v)$/i, detail: 'Selected by hand in Publisher.' },
  zhLandscapeCover: { canon: 'Cover (Chinese landscape)', exts: /\.(jpe?g|png)$/i, detail: 'Selected by hand in Publisher.' },
};
const PLACEHOLDER = /^(none|n\/a|tbd|—|-)$/i;
function linkify(name) { return `[${name}](${name.replace(/ /g, '%20')})`; }
function assignFile(dir, role, file) {
  const spec = ASSIGN[role];
  if (!spec) throw new Error('bad role');
  const rendersDir = path.join(dir, 'renders');
  const abs = path.resolve(file);
  if (!abs.startsWith(rendersDir + path.sep) || !spec.exts.test(abs) || !fs.existsSync(abs)) throw new Error('pick a file in renders/');
  const pub = path.join(rendersDir, 'publishing.md');
  const md = fs.readFileSync(pub, 'utf8');
  const lines = md.split('\n');
  let start = lines.findIndex(l => /^## (?!#)\s*Outputs\s*$/.test(l));
  if (start < 0) throw new Error('no ## Outputs section');
  let end = lines.findIndex((l, i) => i > start && /^## (?!#)/.test(l));
  if (end < 0) end = lines.length;
  const name = path.basename(abs), link = linkify(name);
  const rowRe = /^\s*\|/;
  const labelOf = (line) => line.replace(/^\s*\|/, '').split('|')[0].replace(/\*\*|`/g, '').trim();
  const hasFile = (line) => /\[[^\]]+\]\([^)]+\)/.test(line) && MEDIA.test(line);
  // A bare "Cover | none" is the selected-cover slot; rewrite it instead of adding a second row.
  const loose = role === 'cover' ? /^cover$/i : null;
  let hit = -1, looseHit = -1;
  for (let i = start + 1; i < end; i++) {
    if (!rowRe.test(lines[i])) continue;
    const label = labelOf(lines[i]);
    if (label.toLowerCase().startsWith(spec.canon.toLowerCase())) { hit = i; break; }
    if (loose && loose.test(label) && !hasFile(lines[i]) && looseHit < 0) looseHit = i;
  }
  const rename = hit < 0;
  hit = hit < 0 ? looseHit : hit;
  if (hit >= 0) {
    const cells = lines[hit].trim().replace(/^\||\|$/g, '').split('|');
    if (rename) cells[0] = ' ' + spec.canon + ' ';
    const fileCell = cells.findIndex((c, i) => i > 0 && (/\[[^\]]+\]\([^)]+\)/.test(c) || PLACEHOLDER.test(c.trim().replace(/\*\*|`/g, ''))));
    const at = fileCell > 0 ? fileCell : 1;
    while (cells.length <= at) cells.push(' ');
    cells[at] = ' ' + link + ' ';
    const stale = (c) => { const t = (c || '').trim().replace(/\*\*|`/g, ''); return !t || PLACEHOLDER.test(t) || /^not made\b/i.test(t) || /^not selected\b/i.test(t); };
    if (cells.length >= 3 && stale(cells[2])) cells[2] = ' ' + spec.detail + ' ';
    lines[hit] = '| ' + cells.map(c => c.trim()).join(' | ') + ' |';
  } else {
    let last = start;
    for (let i = start + 1; i < end; i++) if (rowRe.test(lines[i])) last = i;
    const sep = lines.findIndex((l, i) => i > start && i < end && /^\s*\|[\s:|-]+\|\s*$/.test(l));
    const cols = sep >= 0 ? lines[sep].trim().replace(/^\||\|$/g, '').split('|').length : 3;
    const cells = [spec.canon, link, spec.detail];
    while (cells.length < cols) cells.push('');
    lines.splice(Math.max(last, sep) + 1, 0, '| ' + cells.slice(0, cols).join(' | ') + ' |');
  }
  const next = lines.join('\n');
  if (next !== md) {
    const tmp = pub + '.tmp';
    fs.writeFileSync(tmp, next); fs.renameSync(tmp, pub);
  }
  return { name, canon: spec.canon };
}

// ---------------------------------------------------------------- publishing.md
// Publisher reads old and new variants (bold labels, "Title Options", Chinese sections at top level, "**问题：**" polls).
// lint() then says what the strict reader (TOOLS/social_upload/common.py) would miss. Canonical format: OUTPUTS.md#publishingmd-format.
const bare = (s) => s.replace(/\*\*|`/g, '').trim();                                  // strip bold and code marks
const cleanBody = (b) => b.replace(/^(?:\s*-{3,}\s*\n)+/, '').replace(/(?:\n\s*-{3,}\s*)+$/, '').replace(/^\n+|\n+$/g, '');
function sections(md, level) {                       // [{head, body}] split on headings of exactly `level` hashes
  const out = []; let head = null, buf = [];
  const re = new RegExp(`^${'#'.repeat(level)}(?!#)\\s*(.*)$`);
  const higher = new RegExp(`^#{1,${level - 1}} `);
  const push = () => out.push({ head, body: cleanBody(buf.join('\n')) });
  for (const line of md.split('\n')) {
    const m = line.match(re);
    if (m) { if (head !== null) push(); head = m[1].trim(); buf = []; }
    else if (head !== null) {
      if (level > 1 && higher.test(line)) { push(); head = null; buf = []; }
      else buf.push(line);
    }
  }
  if (head !== null) push();
  return out;
}
const firstLine = (b) => bare((b.split('\n').find(l => l.trim() && !/^#{1,6}\s/.test(l) && !/^-{3,}$/.test(l.trim())) || '').replace(/^\s*(?:[-*]|\d+[.)])\s+/, ''));
function parsePoll(b) {
  let q = ''; const options = [];
  for (const raw of b.split('\n')) {
    const s = bare(raw); if (!s || /^-{3,}$/.test(s) || /^#{1,6}\s/.test(s)) continue;
    if (s.startsWith('- ')) options.push(s.slice(2).replace(/^(?:选项|Option)\s*\d*\s*[:：]\s*/i, '').trim());
    else if (!q) q = s.replace(/^(?:问题|Question)\s*[:：]\s*/i, '');
  }
  return { question: q, options };
}
function parseOutputs(body, rendersDir) {            // table rows -> [{label, rawLabel, file, name}] (one file per row: its first media link)
  const rows = [];
  for (const row of body.split('\n')) {
    const cells = row.trim().replace(/^\||\|$/g, '').split('|').map(s => s.trim());
    if (cells.length < 2 || /^(output|deliverable)$/i.test(cells[0]) || /^[-\s:]+$/.test(cells[0])) continue;
    for (const cell of cells.slice(1)) {
      const m = [...cell.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].find(m => !/^https?:/.test(m[2]) && MEDIA.test(m[2]));
      if (!m) continue;
      let rel = m[2]; try { rel = decodeURIComponent(rel); } catch {}
      const file = path.resolve(rendersDir, rel);
      rows.push({ label: bare(cells[0]), rawLabel: cells[0], name: path.basename(file), file, exists: fs.existsSync(file) });
      break;
    }
  }
  return rows;
}
// role -> [tolerant tests], and the exact start the uploader looks for
const ROLES = {
  video:   { tests: [/^delivery video/i, /^draft video/i, /^(?!.*(?:landscape|widescreen|16:9|chinese)).*video/i], canon: 'Delivery video', strict: true },
  landscapeVideo: { tests: [/^widescreen/i, /^landscape english/i, /^delivery landscape/i, /^(?!.*chinese).*(?:landscape|widescreen|16:9)/i], canon: 'Widescreen 16:9', strict: false },
  srt:     { tests: [/^subtitles \(english\)/i, /^subtitles(?!.*chinese)/i], canon: 'Subtitles (English)', strict: true },
  cover:   { tests: [/^cover \(selected\)/i, /^cover(?! \(chinese| \(widescreen| \(landscape| \(4:3| 16:9| alternates)/i], canon: 'Cover (selected)', strict: true },
  landscapeCover: { tests: [/^cover \(widescreen\)/i, /^cover \(landscape\)/i, /^cover 16:9/i, /^cover \(4:3\)/i], canon: 'Cover (widescreen)', strict: false },
  zhVideo: { tests: [/^chinese version/i], canon: 'Chinese version', strict: true },
  zhSrt:   { tests: [/^subtitles \(chinese\)/i, /^chinese subtitles/i], canon: 'Subtitles (Chinese)', strict: true },
  zhCover: { tests: [/^cover \(chinese\)/i], canon: 'Cover (Chinese)', strict: true },
  // Optional 1920 × 1080 Chinese cut and its 16:9/4:3 cover: Bilibili uses them instead of the vertical ones (Alice Huang spy).
  zhLandscape:      { tests: [/^chinese landscape/i], canon: 'Chinese landscape', strict: true },
  zhLandscapeCover: { tests: [/^cover \(chinese landscape\)/i, /^cover \(chinese,\s*4:3\)/i], canon: 'Cover (Chinese landscape)', strict: false },
};
function pick(rows, tests) {                          // first row (existing files preferred) matching any test, in order
  for (const t of tests) { const r = rows.find(r => r.exists && t.test(r.label)); if (r) return r; }
  for (const t of tests) { const r = rows.find(r => t.test(r.label)); if (r) return r; }
  return null;
}
function zhSection(zh, head, body) {                  // one Chinese field; `head` is the ### heading (or a top-level CJK ## heading)
  const h = head.replace(/\s+/g, ' ');
  if (h.startsWith('标题') && /小红书|xiaohongshu/i.test(h)) zh.titleXhs = firstLine(body);
  else if (h.startsWith('标题') && /抖音|douyin/i.test(h)) zh.titleDouyin = firstLine(body);
  else if (h.startsWith('自主声明')) zh.selfDeclaration = firstLine(body);
  else if (h.startsWith('标题')) zh.title = firstLine(body);
  else if (h.startsWith('简介')) {
    const lines = body.trim().split('\n'); let ti = -1;
    for (let i = lines.length - 1; i >= 0; i--) if (lines[i].trim().startsWith('#')) { ti = i; break; }
    zh.description = body.trim();
    if (ti >= 0) { zh.hashtags = lines[ti].trim(); zh.tags = zh.hashtags.split(/\s+/).filter(t => t.startsWith('#')).map(t => t.slice(1)); zh.descriptionNoTags = lines.slice(0, ti).join('\n').trim(); }
    else zh.descriptionNoTags = zh.description;
  }
  else if (h.startsWith('投票')) zh.poll = parsePoll(body);
  else if (h.startsWith('分区')) zh.partition = firstLine(body);
  else if (h.startsWith('创作声明')) zh.statement = firstLine(body);
  else if (h.startsWith('内容类型声明')) zh.declaration = firstLine(body);
  else if (h.startsWith('封面文字')) zh.cover = firstLine(body);
}
const newZh = () => ({ title: '', titleXhs: '', titleDouyin: '', description: '', descriptionNoTags: '', hashtags: '', tags: [], poll: null, partition: '', statement: '', declaration: '', selfDeclaration: '', cover: '' });

function loadEpisode(id) {
  const dir = path.resolve(ROOT, id);
  if (!dir.startsWith(ROOT + path.sep)) throw new Error('bad episode');
  const rendersDir = path.join(dir, 'renders');
  const md = fs.readFileSync(path.join(rendersDir, 'publishing.md'), 'utf8');
  const ep = { title: '', description: '', poll: null, related: '', cover: '', xPosts: [], zh: null, transcript: '', rows: [], altTitle: '' };
  const heads = [];                                   // raw ## headings, for lint()
  for (const { head, body } of sections(md, 2)) {
    const h = head.toLowerCase(); heads.push(head);
    if (h === 'outputs') ep.rows = parseOutputs(body, rendersDir);
    else if (h.startsWith('title')) { ep.title = firstLine(body); const m = body.match(/^Alternate[^:\n]*:\s*(.+)$/mi); if (m) ep.altTitle = bare(m[1]); }
    else if (h.startsWith('description')) ep.description = body.trim();
    else if (h.startsWith('poll')) ep.poll = parsePoll(body);
    else if (h.startsWith('related video')) ep.related = firstLine(body);
    else if (h.startsWith('cover text')) ep.cover = firstLine(body);
    else if (h.startsWith('post (x')) ep.xPosts = [...body.matchAll(/```[a-z]*\n([\s\S]*?)\n```/g)].map(m => m[1].replace(/^\n+|\n+$/g, ''));
    else if (h.startsWith('transcript')) ep.transcript = body.trim();
    else if (head.startsWith('中文')) { ep.zh = ep.zh || newZh(); for (const s of sections(body, 3)) zhSection(ep.zh, s.head, s.body); }
    else if (/^[一-鿿]/.test(head)) { ep.zh = ep.zh || newZh(); zhSection(ep.zh, head, body); ep.zhTopLevel = true; }   // old files: Chinese fields as top-level ##
  }
  const R = ep.rows;
  const files = {};
  for (const [k, v] of Object.entries(ROLES)) files[k] = pick(R, v.tests);
  if (files.srt && files.zhSrt && files.srt.file === files.zhSrt.file) files.srt = null;
  const known = new Set(Object.values(files).filter(Boolean).map(f => f.file));
  const others = fs.readdirSync(rendersDir).filter(n => MEDIA.test(n) && !known.has(path.join(rendersDir, n)))
    .map(n => { const f = path.join(rendersDir, n); const st = fs.statSync(f); return { label: '', name: n, file: f, exists: true, size: st.size, mtime: st.mtimeMs, meta: probeMedia(f) }; })
    .sort((a, b) => b.mtime - a.mtime);
  for (const f of Object.values(files)) {
    if (f && f.exists) {
      f.size = fs.statSync(f.file).size;
      f.meta = probeMedia(f.file);
    }
  }
  const rows = ep.rows.map(r => ({ ...r, size: r.exists ? fs.statSync(r.file).size : 0, meta: r.exists ? probeMedia(r.file) : null }));
  const videoMeta = files.video?.meta || null;
  return { id, name: path.basename(dir), dir, rendersDir, title: ep.title, altTitle: ep.altTitle, description: ep.description, poll: ep.poll, related: ep.related,
    cover: ep.cover, xPosts: ep.xPosts, zh: ep.zh, transcript: ep.transcript, files, videoMeta, others, rows, issues: lint(ep, files, heads), state: readState(dir) };
}

// ---------------------------------------------------------------- format check
// "problem": the strict reader (social_upload) or a platform would miss it. "note": worth knowing / style.
function lint(ep, files, heads) {
  const out = []; const P = (m) => out.push({ level: 'problem', msg: m }), N = (m) => out.push({ level: 'note', msg: m });
  const english = !!(ep.title || ep.description), zh = ep.zh;
  // headings the uploader reads exactly
  for (const h of heads) {
    if (/^title/i.test(h) && h !== 'Title') P(`"## ${h}" → rename to "## Title" (the uploader reads only that exact heading)`);
    else if (/^poll/i.test(h) && h !== 'Poll') P(`"## ${h}" → rename to "## Poll"`);
    else if (/^cover text/i.test(h) && h !== 'Cover text') N(`"## ${h}" → "## Cover text" (casing)`);
    else if (/^transcript/i.test(h) && h !== 'Transcript (X / Twitter)') N(`"## ${h}" → "## Transcript (X / Twitter)"`);
  }
  const cjk = heads.filter(h => /^[一-鿿]/.test(h) && !h.startsWith('中文'));
  if (cjk.length) P(`Chinese copy sits in top-level headings (${cjk.map(h => '## ' + h).join(', ')}) → put it under one "## 中文" as "### 标题 (Title)", "### 简介 (Description)", "### 投票 (Poll)", "### 分区 (Bilibili)", "### 封面文字 (Cover text)"; the uploader ignores top-level ones`);
  // Outputs rows: the uploader looks for these exact starts
  for (const [role, { canon, strict }] of Object.entries(ROLES)) {
    const f = files[role]; if (!f) continue;
    if (strict !== false && !f.rawLabel.toLowerCase().startsWith(canon.toLowerCase())) {
      if (role === 'video' && /^draft video/i.test(f.label)) N(`no "Delivery video" row yet; showing "${f.label}"`);
      else P(`Outputs row "${f.rawLabel}" → rename to "${canon}" (the uploader matches labels by that start)`);
    }
    if (!f.exists) P(`"${f.rawLabel}" links ${f.name}, which isn't on disk`);
  }
  if (!english && !zh) P('no title, description or 中文 section found');
  if (english) {
    if (!ep.title) P('no "## Title"'); if (!ep.description) P('no "## Description"');
    if (!ep.poll || ep.poll.options.length !== 2) P(`poll needs a question and exactly 2 options (found ${ep.poll ? ep.poll.options.length : 0})`);
    if (!files.video) P('no "Delivery video" row');
    if (!files.cover) P('no "Cover (selected)" row: YouTube, TikTok and Meta need a cover');
    if (!files.srt) N('no "Subtitles (English)" row');
    if (!ep.xPosts.length) N('no "## Post (X / Twitter)"');
    if (!ep.related) N('no "## Related video (YouTube)"');
  } else if (zh) N('Chinese-only: no English title or description');
  if (zh) {
    if (!files.zhVideo) P('no "Chinese version" row');
    if (!files.zhSrt) N('no "Subtitles (Chinese)" row');
    if (files.zhLandscape && !files.zhLandscapeCover) N('"Chinese landscape" has no "Cover (Chinese landscape)" row: Bilibili gets the vertical cover and crops it to 16:9 and 4:3');
    if (!files.zhLandscape && files.zhLandscapeCover) N('"Cover (Chinese landscape)" without a "Chinese landscape" video');
    if (!zh.title) P('no 中文 "### 标题 (Title)"'); if (!zh.description) P('no 中文 "### 简介 (Description)"');
    if (!zh.partition) P('no 中文 "### 分区 (Bilibili)"');
    if (!zh.poll || zh.poll.options.length !== 2) P(`中文 poll needs a question and exactly 2 options (found ${zh.poll ? zh.poll.options.length : 0})`);
    else {
      if ([...zh.poll.question].length > 15) P(`小红书 poll title is ${[...zh.poll.question].length} characters (cap 15)`);
      zh.poll.options.forEach((opt, i) => {
        if ([...opt].length > 14) P(`小红书 poll option ${i + 1} is ${[...opt].length} characters (cap 14)`);
      });
    }
    const xt = zh.titleXhs || zh.title; if (xt && [...xt].length > 20) P(`小红书 title is ${[...xt].length} characters (cap 20): add "### 标题 (小红书)"`);
    const dt = zh.titleDouyin || zh.title; if (dt && [...dt].length > 30) P(`抖音 title is ${[...dt].length} characters (cap 30): add "### 标题 (抖音)"`);
  }
  return out;
}

// ---------------------------------------------------------------- http
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const inRoot = (p) => { const r = path.resolve(p); return r.startsWith(ROOT + path.sep) ? r : null; };
const readJson = async (req) => JSON.parse(await new Promise((resolve, reject) => {
  let s = '';
  req.on('data', c => { s += c; });
  req.on('end', () => resolve(s || '{}'));
  req.on('error', reject);
}));
const escHtml = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const htmlPage = (title, body, ok = true) => `<!doctype html><meta charset="utf-8"><title>${escHtml(title)}</title>
<style>body{font:15px/1.5 -apple-system,sans-serif;max-width:520px;margin:12vh auto;padding:0 20px;color:#1c1b19;background:#f4f3f0}
@media(prefers-color-scheme:dark){body{color:#efece6;background:#151413}}
h1{font-size:20px;color:${ok ? '#2e9e63' : '#e8553d'}}code{font-size:13px;padding:2px 6px;border-radius:5px;background:rgba(128,128,128,.15)}</style>
<h1>${escHtml(title)}</h1>${body}`;

// Quit when the window closes (launcher sets AUTOQUIT=1): the page holds one /api/alive stream open;
// when the last one has been gone for 8 s the server exits. Reloads reconnect well inside that.
let streams = 0, quitTimer = null;
function armQuit() { if (process.env.AUTOQUIT && !streams && !quitTimer) quitTimer = setTimeout(() => { console.log('window closed, exiting'); process.exit(0); }, 8000); }

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/api/alive') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }); res.write(': hi\n\n');
      streams++; clearTimeout(quitTimer); quitTimer = null;
      req.on('close', () => { streams--; armQuit(); });
      return;
    }
    if (u.pathname === '/api/episodes') return send(res, 200, findEpisodes());
    if (u.pathname === '/api/episode') return send(res, 200, loadEpisode(u.searchParams.get('id') || ''));
    if (u.pathname === '/api/assign' && req.method === 'POST') {  // write a cover or video into publishing.md's Outputs table
      const body = await readJson(req);
      const dir = path.resolve(ROOT, body.id || '');
      if (!dir.startsWith(ROOT + path.sep) || !fs.existsSync(path.join(dir, 'renders', 'publishing.md'))) return send(res, 404, { error: 'not found' });
      return send(res, 200, assignFile(dir, body.role, body.file));
    }
    if (u.pathname === '/api/state' && req.method === 'POST') {   // save edits + posted marks for one episode
      const body = await readJson(req);
      const dir = path.resolve(ROOT, body.id || '');
      if (!dir.startsWith(ROOT + path.sep) || !fs.existsSync(path.join(dir, 'renders', 'publishing.md'))) return send(res, 404, { error: 'not found' });
      return send(res, 200, writeState(dir, body.state || {}));
    }
    if (u.pathname === '/api/youtube/status') return send(res, 200, youtubeStatus());
    if (u.pathname === '/api/youtube/auth') {
      const url = youtubeAuthUrl();
      if (u.searchParams.get('json') === '1') return send(res, 200, { url });
      if (u.searchParams.get('open') === '1') {
        spawn('open', [url], { stdio: 'ignore' }).unref();
        return send(res, 200, { ok: true, url });
      }
      res.writeHead(302, { Location: url, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (u.pathname === '/api/youtube/callback') {
      const err = u.searchParams.get('error');
      const code = u.searchParams.get('code');
      if (err) return send(res, 400, htmlPage('YouTube sign-in cancelled', `<p>Google returned: <code>${escHtml(err)}</code></p><p>You can close this tab and return to Publisher.</p>`, false), 'text/html; charset=utf-8');
      if (!code) return send(res, 400, htmlPage('Missing code', '<p>No authorization code was returned.</p>', false), 'text/html; charset=utf-8');
      try {
        await youtubeExchangeCode(code);
        return send(res, 200, htmlPage('YouTube connected', '<p>Tokens saved to <code>~/.config/ding-publisher/youtube_token.json</code>.</p><p>You can close this tab and return to Publisher.</p>', true), 'text/html; charset=utf-8');
      } catch (e) {
        return send(res, 500, htmlPage('YouTube connection failed', `<p>${escHtml(e.message || e)}</p>`, false), 'text/html; charset=utf-8');
      }
    }
    if (u.pathname === '/api/youtube/upload' && req.method === 'POST') {
      const body = await readJson(req);
      const id = body.id || '';
      const dir = path.resolve(ROOT, id);
      if (!dir.startsWith(ROOT + path.sep) || !fs.existsSync(path.join(dir, 'renders', 'publishing.md'))) return send(res, 404, { error: 'not found' });
      const ep = loadEpisode(id);
      const title = typeof body.title === 'string' ? body.title : (ep.state?.edits?.['youtube|Title'] ?? ep.title);
      const description = typeof body.description === 'string' ? body.description : (ep.state?.edits?.['youtube|Description'] ?? ep.description);
      const privacyStatus = ['private', 'unlisted', 'public'].includes(body.privacyStatus) ? body.privacyStatus : 'private';
      const containsSyntheticMedia = Boolean(body.containsSyntheticMedia);
      const variant = body.variant === 'horizontal' ? 'horizontal' : (body.variant === 'vertical' ? 'vertical' : (ep.state?.prefs?.['youtube.variant'] || 'auto'));
      const videoRole = variant === 'horizontal' && ep.files?.landscapeVideo?.exists ? 'landscapeVideo' : 'video';
      const result = await uploadEpisodeToYouTube({ ...ep, title, description }, { privacyStatus, containsSyntheticMedia, videoRole });
      const st = readState(dir);
      st.uploads = { ...(st.uploads || {}), youtube: { ...result, variant: videoRole === 'landscapeVideo' ? 'horizontal' : 'vertical', uploadedAt: new Date().toISOString() } };
      if (privacyStatus === 'public' || privacyStatus === 'unlisted') st.done = { ...(st.done || {}), youtube: true };
      writeState(dir, st);
      return send(res, 200, { ...result, done: st.done });
    }
    if (u.pathname === '/api/x/status') return send(res, 200, xStatus());
    if (u.pathname === '/api/x/auth') {
      const url = xAuthUrl();
      if (u.searchParams.get('json') === '1') return send(res, 200, { url });
      if (u.searchParams.get('open') === '1') {
        spawn('open', [url], { stdio: 'ignore' }).unref();
        return send(res, 200, { ok: true, url });
      }
      res.writeHead(302, { Location: url, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (u.pathname === '/api/x/callback') {
      const err = u.searchParams.get('error');
      const code = u.searchParams.get('code');
      const state = u.searchParams.get('state');
      if (err) return send(res, 400, htmlPage('X sign-in cancelled', `<p>X returned: <code>${escHtml(err)}</code></p><p>You can close this tab and return to Publisher.</p>`, false), 'text/html; charset=utf-8');
      if (!code || !state) return send(res, 400, htmlPage('Missing code or state', '<p>Authorization parameters were missing.</p>', false), 'text/html; charset=utf-8');
      try {
        await xExchangeCode(code, state);
        return send(res, 200, htmlPage('X connected', '<p>Tokens saved to <code>~/.config/ding-publisher/x_credentials.json</code>.</p><p>You can close this tab and return to Publisher.</p>', true), 'text/html; charset=utf-8');
      } catch (e) {
        return send(res, 500, htmlPage('X connection failed', `<p>${escHtml(e.message || e)}</p>`, false), 'text/html; charset=utf-8');
      }
    }
    if (u.pathname === '/api/x/upload' && req.method === 'POST') {
      const body = await readJson(req);
      const id = body.id || '';
      const dir = path.resolve(ROOT, id);
      if (!dir.startsWith(ROOT + path.sep) || !fs.existsSync(path.join(dir, 'renders', 'publishing.md'))) return send(res, 404, { error: 'not found' });
      const ep = loadEpisode(id);
      const edits = ep.state?.edits || {};
      const posts = Array.isArray(body.posts) && body.posts.length
        ? body.posts
        : (ep.xPosts.length > 1
          ? ep.xPosts.map((p, i) => edits[`x|Post ${i + 1} of ${ep.xPosts.length}`] ?? p)
          : [edits['x|Post'] ?? ep.xPosts[0] ?? '']);
      const attachVideo = body.attachVideo !== false;
      const variant = body.variant === 'horizontal' ? 'horizontal' : (body.variant === 'vertical' ? 'vertical' : (ep.state?.prefs?.['x.variant'] || 'auto'));
      const videoRole = variant === 'horizontal' && ep.files?.landscapeVideo?.exists ? 'landscapeVideo' : 'video';
      const result = await uploadEpisodeToX(ep, { posts, attachVideo, videoRole });
      const st = readState(dir);
      st.uploads = { ...(st.uploads || {}), x: { ...result, variant: videoRole === 'landscapeVideo' ? 'horizontal' : 'vertical', uploadedAt: new Date().toISOString() } };
      st.done = { ...(st.done || {}), x: true };
      writeState(dir, st);
      return send(res, 200, { ...result, done: st.done });
    }
    if (u.pathname === '/api/meta/status') {
      return send(res, 200, {
        ...metaStatus(),
        disabled: true,
        connected: false,
        igConnected: false,
        fbConnected: false,
        disabledReason: 'Meta API disabled — post IG + FB together in Meta Business Suite (FB /video_reels API throttles Recommendations to ~0.6%).',
      });
    }
    if (u.pathname === '/api/meta/upload' && req.method === 'POST') {
      return send(res, 403, {
        error: 'Meta API upload is disabled (FB /video_reels API throttles Recommendations to ~0.6%). Post IG + FB together in Meta Business Suite.',
      });
    }
    if (u.pathname === '/api/tiktok/status') return send(res, 200, tiktokStatus(u.searchParams.get('env') || ''));
    if (u.pathname === '/api/tiktok/creator-info') {
      try {
        const info = await tiktokCreatorInfo(u.searchParams.get('env') || '');
        return send(res, 200, info);
      } catch (e) {
        return send(res, 400, { error: String(e.message || e) });
      }
    }
    if (u.pathname === '/api/tiktok/publish-status') {
      try {
        const st = await tiktokPublishStatus(u.searchParams.get('publishId') || '', u.searchParams.get('env') || '');
        return send(res, 200, st);
      } catch (e) {
        return send(res, 400, { error: String(e.message || e) });
      }
    }
    if (u.pathname === '/api/tiktok/auth') {
      const env = u.searchParams.get('env') || '';
      const pkceFormat = u.searchParams.get('pkce') || 'hex';
      if (u.searchParams.get('open') === '1') {
        const localUrl = `http://127.0.0.1:${PORT}/api/tiktok/auth?env=${encodeURIComponent(env)}&pkce=${encodeURIComponent(pkceFormat)}`;
        spawn('open', [localUrl], { stdio: 'ignore' }).unref();
        return send(res, 200, { ok: true, url: localUrl });
      }
      const url = tiktokAuthUrl(env, { pkceFormat });
      if (u.searchParams.get('json') === '1') return send(res, 200, { url });
      res.writeHead(302, { Location: url, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (u.pathname === '/api/tiktok/callback') {
      const err = u.searchParams.get('error');
      const code = u.searchParams.get('code');
      const state = u.searchParams.get('state');
      if (err) return send(res, 400, htmlPage('TikTok sign-in cancelled', `<p>TikTok returned: <code>${escHtml(err)}</code></p><p>You can close this tab and return to Ding Publisher.</p>`, false), 'text/html; charset=utf-8');
      if (!code || !state) return send(res, 400, htmlPage('Missing code or state', '<p>Authorization parameters were missing.</p>', false), 'text/html; charset=utf-8');
      try {
        const info = await tiktokExchangeCode(code, state);
        return send(res, 200, htmlPage('TikTok connected', `<p>Tokens saved locally for <code>${escHtml(info.env)}</code>.</p><p>You can close this tab and return to Ding Publisher.</p>`, true), 'text/html; charset=utf-8');
      } catch (e) {
        return send(res, 500, htmlPage('TikTok connection failed', `<p>${escHtml(e.message || e)}</p>`, false), 'text/html; charset=utf-8');
      }
    }
    if (u.pathname === '/api/tiktok/upload' && req.method === 'POST') {
      const body = await readJson(req);
      const id = body.id || '';
      const dir = path.resolve(ROOT, id);
      if (!dir.startsWith(ROOT + path.sep) || !fs.existsSync(path.join(dir, 'renders', 'publishing.md'))) return send(res, 404, { error: 'not found' });
      const ep = loadEpisode(id);
      const defaultCaption = [ep.title, ep.description].filter(Boolean).join('\n\n');
      const caption = typeof body.caption === 'string' ? body.caption : (ep.state?.edits?.['tiktok|Caption (title + description)'] ?? defaultCaption);
      const result = await uploadEpisodeToTikTok(ep, {
        env: body.env || '',
        mode: body.mode === 'direct' ? 'direct' : 'inbox',
        caption,
        privacyLevel: body.privacyLevel || '',
        allowComment: Boolean(body.allowComment),
        allowDuet: Boolean(body.allowDuet),
        allowStitch: Boolean(body.allowStitch),
        brandContentToggle: Boolean(body.brandContentToggle),
        brandOrganicToggle: Boolean(body.brandOrganicToggle),
        videoCoverTimestampMs: typeof body.videoCoverTimestampMs === 'number' ? body.videoCoverTimestampMs : null,
      });
      const st = readState(dir);
      st.uploads = { ...(st.uploads || {}), tiktok: { ...result, privacyLevel: body.privacyLevel || '', uploadedAt: new Date().toISOString() } };
      if (result.mode === 'direct' && body.privacyLevel && body.privacyLevel !== 'SELF_ONLY') {
        st.done = { ...(st.done || {}), tiktok: true };
      }
      writeState(dir, st);
      return send(res, 200, { ...result, done: st.done });
    }
    if (u.pathname === '/api/bilibili/status') return send(res, 200, bilibiliStatus());
    if (u.pathname === '/api/bilibili/upload' && req.method === 'POST') {
      const body = await readJson(req);
      const id = body.id || '';
      const dir = path.resolve(ROOT, id);
      if (!dir.startsWith(ROOT + path.sep) || !fs.existsSync(path.join(dir, 'renders', 'publishing.md'))) return send(res, 404, { error: 'not found' });
      const ep = loadEpisode(id);
      const edits = ep.state?.edits || {};
      const title = typeof body.title === 'string' ? body.title : (edits['bilibili|标题'] ?? ep.zh?.title ?? '');
      const desc = typeof body.desc === 'string' ? body.desc : (edits['bilibili|简介 (no hashtag line)'] ?? ep.zh?.descriptionNoTags ?? '');
      const tags = typeof body.tags === 'string' ? body.tags : (edits['bilibili|Tags (comma-separated)'] ?? (ep.zh?.tags || []).join(','));
      const partition = typeof body.partition === 'string' ? body.partition : (edits['bilibili|分区'] ?? ep.zh?.partition ?? '');
      const variant = body.variant === 'vertical' ? 'vertical' : (body.variant === 'horizontal' ? 'horizontal' : (ep.state?.prefs?.['bilibili.variant'] || 'auto'));
      const result = await uploadEpisodeToBilibili(ep, { title, desc, tags, partition, variant });
      const st = readState(dir);
      st.uploads = { ...(st.uploads || {}), bilibili: { ...result, uploadedAt: new Date().toISOString() } };
      st.done = { ...(st.done || {}), bilibili: true };
      writeState(dir, st);
      return send(res, 200, { ...result, done: st.done });
    }
    if (u.pathname === '/api/file') {                    // cover previews, SRTs, and byte-range video streaming
      const p = inRoot(u.searchParams.get('path') || '');
      if (!p || !MEDIA.test(p) || !fs.existsSync(p)) return send(res, 404, { error: 'not found' });
      const ext = path.extname(p).toLowerCase();
      const mime = MIME[ext] || 'application/octet-stream';
      const stat = fs.statSync(p);
      const range = req.headers.range;
      if (range && /\.(mp4|mov|m4v|wav|m4a)$/i.test(ext)) {
        const m = range.match(/bytes=(\d*)-(\d*)/);
        if (!m) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          return res.end();
        }
        const start = m[1] ? parseInt(m[1], 10) : 0;
        const end = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
        if (start >= stat.size || start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          return res.end();
        }
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Content-Type': mime,
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(p, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': String(stat.size),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(p).pipe(res);
      return;
    }
    if (u.pathname === '/api/reveal' && req.method === 'POST') {
      const body = await readJson(req);
      const p = inRoot(body.path || '');
      if (!p || !fs.existsSync(p)) return send(res, 404, { error: 'not found' });
      spawn('open', ['-R', p], { stdio: 'ignore' }).unref();
      return send(res, 200, { ok: true });
    }
    if (u.pathname === '/api/open' && req.method === 'POST') {
      const body = await readJson(req);
      const url = String(body.url || '');
      if (!/^https:\/\//i.test(url)) return send(res, 400, { error: 'https url required' });
      spawn('open', [url], { stdio: 'ignore' }).unref();
      return send(res, 200, { ok: true });
    }
    // static
    const rel = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
    const f = path.join(PUBLIC, rel);
    if (!f.startsWith(PUBLIC + path.sep) || !fs.existsSync(f)) return send(res, 404, 'not found', 'text/plain');
    return send(res, 200, fs.readFileSync(f), MIME[path.extname(f)] || 'application/octet-stream');
  } catch (e) { send(res, 500, { error: String(e.message || e) }); }
});
server.requestTimeout = 30 * 60 * 1000;
server.listen(PORT, '127.0.0.1', () => { console.log(`Publisher on http://127.0.0.1:${PORT}  (episodes under ${ROOT})`); armQuit(); });
