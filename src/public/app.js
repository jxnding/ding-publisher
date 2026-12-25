// Publisher UI: Overview matrix, one-click API uploads, explicit Vertical vs Horizontal selection,
// split Sent-by-API vs Manual follow-ups, compact asset chips, inline click-to-edit + live char counters,
// and inline <video> + cover preview rail.
const $ = (s, el = document) => el.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'dataset' && v && typeof v === 'object') Object.assign(e.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
};
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const TABS = [
  { id: 'overview', name: 'Overview' },
  { id: 'youtube', name: 'YouTube', api: true },
  { id: 'tiktok', name: 'TikTok', api: true },
  { id: 'meta', name: 'Meta (IG·FB)', api: true },
  { id: 'x', name: 'X', api: true },
  { id: 'bilibili', name: 'Bilibili', api: true },
  { id: 'xhs', name: '小红书', api: false },
  { id: 'douyin', name: '抖音', api: false },
  { id: 'all', name: 'All files & text' },
];

// 8 logical destinations shown in sidebar dots & Overview matrix
const DESTS = [
  { id: 'youtube', short: 'YT', name: 'YouTube', tab: 'youtube', lang: 'en', api: true },
  { id: 'tiktok', short: 'TT', name: 'TikTok', tab: 'tiktok', lang: 'en', api: true },
  { id: 'ig', short: 'IG', name: 'Instagram', tab: 'meta', lang: 'en', api: true },
  { id: 'fb', short: 'FB', name: 'Facebook', tab: 'meta', lang: 'en', api: true },
  { id: 'x', short: 'X', name: 'X', tab: 'x', lang: 'en', api: true },
  { id: 'bilibili', short: 'B站', name: 'Bilibili', tab: 'bilibili', lang: 'zh', api: true },
  { id: 'xhs', short: 'XHS', name: '小红书', tab: 'xhs', lang: 'zh', api: false },
  { id: 'douyin', short: 'DY', name: '抖音', tab: 'douyin', lang: 'zh', api: false },
];

const URL_PARAMS = new URLSearchParams(location.search);
let episodes = [], current = null, ep = null;
let tab = URL_PARAMS.get('tab') || store.get('tab', 'overview');
if (!TABS.some(t => t.id === tab)) tab = 'overview';

let filterMode = store.get('filter-mode', 'all'); // 'unpublished' | 'all'
let sortMode = store.get('sort', 'created');
let previewMode = store.get('preview-mode', 'video'); // 'video' | 'cover'
let acctOpen = false;

// Per-episode cached state for sidebar rendering
let doneMap = {};     // { "<epId>": { youtube: true, ... } }
let uploadsMap = {};  // { "<epId>": { youtube: {...}, ... } }

// Platform connection status & upload in-flight state
let ytStatus = { configured: false, connected: false, expiresAt: null };
let ytPrivacy = store.get('yt-privacy', 'private');
let ytSynthetic = store.get('yt-synthetic', false);
let ytPollTimer = null;

let xStatus = { configured: false, connected: false, account: '', expiresAt: null };
let xPollTimer = null;

let metaStatus = { configured: false, connected: false, igConnected: false, fbConnected: false, igUsername: '', pageName: '', cloudflared: false };
let metaIg = store.get('meta-ig', true);
let metaFb = store.get('meta-fb', true);
let metaFbState = store.get('meta-fb-state', 'PUBLISHED');

let ttEnv = store.get('tt-env', 'sandbox');
let ttMode = store.get('tt-mode', 'direct');
let ttStatus = { configured: false, connected: false, env: ttEnv, availableEnvs: [], appName: '', expiresAt: null };
let ttCreator = null; // creator_info/query response
let ttCreatorErr = '';
let ttCreatorLoading = false;
let ttPollTimer = null;

// Per-session TikTok Direct Post UX state (never pre-selected per TikTok Content Sharing Guidelines)
const ttDirectState = new Map(); // epId -> { privacyLevel, allowComment, allowDuet, allowStitch, discloseCommercial, brandOrganic, brandContent }
function getTtDirect(epId) {
  if (!ttDirectState.has(epId)) {
    ttDirectState.set(epId, {
      privacyLevel: '',
      allowComment: false,
      allowDuet: false,
      allowStitch: false,
      discloseCommercial: false,
      brandOrganic: false,
      brandContent: false,
    });
  }
  return ttDirectState.get(epId);
}
const TT_PRIVACY_LABELS = {
  PUBLIC_TO_EVERYONE: 'Public to everyone',
  MUTUAL_FOLLOW_FRIENDS: 'Friends (mutual followers)',
  FOLLOWER_OF_CREATOR: 'Followers',
  SELF_ONLY: 'Only me (private)',
};

let biliStatus = { configured: false, connected: false, binary: '', cookiePath: '' };

const uploading = { youtube: false, tiktok: false, meta: false, x: false, bilibili: false, batch: false };
const apiErrors = {}; // "<epId>|<plat>" -> error string (persists across renders!)

const copied = new Map();
let copySeq = 0;
const fieldKey = (t, label) => `${ep.id}|${t}|${label}`;
const codePoints = (s) => [...String(s || '')].length;

// ---------------------------------------------------------------- Formatters & Helpers
let toastTimer;
function toast(msg, ms = 1800) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}

const fmtSize = (n) => !n ? '' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
function fmtDur(sec) {
  if (!sec || !Number.isFinite(sec)) return '';
  const s = Math.round(sec);
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`;
}
const api = (p) => fetch(p).then(r => r.json());
function autosize(t) { t.style.height = 'auto'; t.style.height = Math.min(Math.max(t.scrollHeight + 2, 38), 520) + 'px'; }

function ratioLabel(w, h) {
  if (!w || !h) return '';
  const r = w / h;
  if (Math.abs(r - 9 / 16) < 0.04) return '9:16';
  if (Math.abs(r - 16 / 9) < 0.04) return '16:9';
  if (Math.abs(r - 4 / 3) < 0.04) return '4:3';
  if (Math.abs(r - 3 / 4) < 0.04) return '3:4';
  if (Math.abs(r - 4 / 5) < 0.04) return '4:5';
  if (Math.abs(r - 1) < 0.04) return '1:1';
  return w > h ? 'Horiz' : 'Vert';
}

function orientBadge(meta, fallbackOrient = '', compact = false) {
  if (!meta && !fallbackOrient) return null;
  const o = meta?.orientation || fallbackOrient;
  const ratio = meta?.width && meta?.height ? ratioLabel(meta.width, meta.height) : '';
  if (o === 'horizontal') {
    return h('span', { class: 'obadge horiz', style: 'flex:none', title: meta?.width ? `${meta.width}×${meta.height} horizontal` : 'Horizontal' },
      compact ? `▭ ${ratio || 'Horiz'}` : `▭ Horizontal${ratio ? ' ' + ratio : ''}`);
  }
  if (o === 'vertical') {
    return h('span', { class: 'obadge vert', style: 'flex:none', title: meta?.width ? `${meta.width}×${meta.height} vertical` : 'Vertical' },
      compact ? `▯ ${ratio || 'Vert'}` : `▯ Vertical${ratio ? ' ' + ratio : ''}`);
  }
  return h('span', { class: 'obadge', style: 'flex:none' }, compact ? `□ ${ratio || '1:1'}` : `□ Square${ratio ? ' ' + ratio : ''}`);
}

function fileMetaText(f) {
  if (!f || !f.exists) return '';
  const parts = [];
  if (f.meta?.width && f.meta?.height) parts.push(`${f.meta.width}×${f.meta.height}`);
  if (f.meta?.duration) parts.push(fmtDur(f.meta.duration));
  if (f.meta?.cues) parts.push(`${f.meta.cues} cues`);
  if (f.size) parts.push(fmtSize(f.size));
  return parts.join(' · ');
}

async function copy(text, label, key) {
  let ok = true;
  try { await navigator.clipboard.writeText(text); } catch {
    const ta = h('textarea', { style: 'position:fixed;opacity:0' });
    document.body.append(ta); ta.value = text; ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  if (!ok) { toast(`Couldn't copy ${label}`); return; }
  toast(`Copied ${label}`);
  if (key) {
    copied.set(key, ++copySeq);
    markCopied(key);
  }
}

function markCopied(currentKey) {
  document.querySelectorAll('[data-copy-key]').forEach(el => {
    const k = el.dataset.copyKey, on = k === currentKey, was = copied.has(k);
    el.classList.toggle('copied', on);
    el.classList.toggle('was-copied', was && !on);
    const b = el.querySelector('[data-copy-btn]');
    if (b) b.textContent = on ? 'Copied ✓' : (b.dataset.copyBtn || 'Copy');
    const tag = el.querySelector('.f-badge');
    if (tag) tag.textContent = on ? 'on clipboard' : was ? 'copied ✓' : '';
  });
}

// ---------------------------------------------------------------- Episode State & Orientation Resolution
function syncEpisodeSummary(id) {
  const item = episodes.find(x => x.id === id);
  if (item && ep && ep.id === id) {
    item.done = { ...(doneMap[id] || {}) };
    item.uploads = { ...(uploadsMap[id] || {}) };
    item.prefs = { ...(ep.state.prefs || {}) };
  }
}

function saveState() {
  if (!ep) return Promise.resolve();
  ep.state.done = doneMap[ep.id] || {};
  ep.state.prefs = ep.state.prefs || {};
  syncEpisodeSummary(ep.id);
  return fetch('/api/state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: ep.id, state: ep.state }),
  }).then(r => r.json()).then(st => {
    if (st.error) throw new Error(st.error);
  }).catch(e => toast('Save failed: ' + e.message));
}

function setPref(key, val) {
  if (!ep) return;
  ep.state.prefs = { ...(ep.state.prefs || {}), [key]: val };
  saveState();
  render();
}

function toggleDone(platTabId) {
  if (!ep) return;
  const d = { ...(doneMap[ep.id] || {}) };
  d[platTabId] = !d[platTabId];
  if (!d[platTabId]) delete d[platTabId];
  doneMap[ep.id] = d;
  saveState();
  const tName = TABS.find(p => p.id === platTabId)?.name || platTabId;
  toast(`${tName}: ${d[platTabId] ? 'marked Posted ✓' : 'unmarked'}`);
  render();
  renderEpisodes();
}

// Determine which video & cover a platform will actually use right now (accounting for Vertical vs Horizontal choice)
function resolvePlatformAssets(platId, episode = ep) {
  if (!episode) return { video: null, cover: null, secondaryCover: null, variant: 'vertical', canSwitchVariant: false };
  const fl = episode.files || {};
  const prefs = episode.state?.prefs || {};

  if (platId === 'youtube') {
    const hasVert = !!fl.video?.exists;
    const hasHoriz = !!fl.landscapeVideo?.exists;
    const canSwitchVariant = hasVert && hasHoriz;
    const pref = prefs['youtube.variant'] || 'auto';
    let useHoriz = false;
    if (pref === 'horizontal' && hasHoriz) useHoriz = true;
    else if (pref === 'vertical' && hasVert) useHoriz = false;
    else useHoriz = !hasVert && hasHoriz;

    const video = useHoriz ? fl.landscapeVideo : fl.video;
    const isShort = video?.meta ? video.meta.isShort : !useHoriz;
    const cover = isShort
      ? (fl.cover?.exists ? fl.cover : fl.landscapeCover)
      : (fl.landscapeCover?.exists ? fl.landscapeCover : fl.cover);
    return {
      video,
      videoRole: useHoriz ? 'landscapeVideo' : 'video',
      cover,
      coverRole: isShort ? 'cover' : 'landscapeCover',
      variant: useHoriz || video?.meta?.orientation === 'horizontal' ? 'horizontal' : 'vertical',
      isShort,
      canSwitchVariant,
    };
  }

  if (platId === 'x') {
    const hasVert = !!fl.video?.exists;
    const hasHoriz = !!fl.landscapeVideo?.exists;
    const canSwitchVariant = hasVert && hasHoriz;
    const pref = prefs['x.variant'] || 'auto';
    const useHoriz = (pref === 'horizontal' && hasHoriz) || (!hasVert && hasHoriz);
    const video = useHoriz ? fl.landscapeVideo : fl.video;
    return {
      video,
      videoRole: useHoriz ? 'landscapeVideo' : 'video',
      cover: useHoriz ? (fl.landscapeCover || fl.cover) : fl.cover,
      coverRole: useHoriz ? 'landscapeCover' : 'cover',
      variant: useHoriz || video?.meta?.orientation === 'horizontal' ? 'horizontal' : 'vertical',
      canSwitchVariant,
    };
  }

  if (platId === 'bilibili') {
    const hasVert = !!fl.zhVideo?.exists;
    const hasHoriz = !!fl.zhLandscape?.exists;
    const canSwitchVariant = hasVert && hasHoriz;
    const pref = prefs['bilibili.variant'] || 'auto';
    // Bilibili defaults to landscape 16:9 when Chinese landscape exists
    let useHoriz = hasHoriz;
    if (pref === 'vertical' && hasVert) useHoriz = false;
    else if (pref === 'horizontal' && hasHoriz) useHoriz = true;
    const video = useHoriz ? fl.zhLandscape : fl.zhVideo;
    // Bilibili's single cover slot is always landscape (4:3 / 16:9), even for vertical videos.
    const cover = fl.zhLandscapeCover?.exists ? fl.zhLandscapeCover
      : (fl.landscapeCover?.exists ? fl.landscapeCover : (fl.zhCover || fl.cover));
    const coverRole = fl.zhLandscapeCover?.exists ? 'zhLandscapeCover'
      : (fl.landscapeCover?.exists ? 'landscapeCover' : 'zhCover');
    return {
      video,
      videoRole: useHoriz ? 'zhLandscape' : 'zhVideo',
      cover,
      coverRole,
      variant: useHoriz || video?.meta?.orientation === 'horizontal' ? 'horizontal' : 'vertical',
      canSwitchVariant,
    };
  }

  if (platId === 'xhs') {
    const video = fl.zhVideo;
    const cover = fl.zhCover?.exists ? fl.zhCover : fl.cover;
    return {
      video,
      videoRole: 'zhVideo',
      cover,
      coverRole: 'zhCover',
      variant: video?.meta?.orientation || 'vertical',
      canSwitchVariant: false,
    };
  }

  if (platId === 'douyin') {
    const video = fl.zhVideo;
    const cover = fl.zhCover?.exists ? fl.zhCover : fl.cover;
    const secondaryCover = fl.zhLandscapeCover?.exists ? fl.zhLandscapeCover : (fl.landscapeCover?.exists ? fl.landscapeCover : cover);
    return {
      video,
      videoRole: 'zhVideo',
      cover,
      coverRole: 'zhCover',
      secondaryCover,
      secondaryCoverRole: fl.zhLandscapeCover ? 'zhLandscapeCover' : 'landscapeCover',
      variant: video?.meta?.orientation || 'vertical',
      canSwitchVariant: false,
    };
  }

  // TikTok, Meta (IG/FB), Overview default
  const video = fl.video || fl.zhVideo;
  const cover = fl.cover || fl.zhCover;
  return {
    video,
    videoRole: fl.video ? 'video' : 'zhVideo',
    cover,
    coverRole: fl.cover ? 'cover' : 'zhCover',
    variant: video?.meta?.orientation || 'vertical',
    canSwitchVariant: false,
  };
}

// Compute status for each of the 8 destinations on an episode summary or full episode
// Returns: { state: 'live' | 'draft' | 'ready' | 'na', label: string, detail?: string }
function destStatus(destId, summaryOrEp) {
  const id = summaryOrEp.id;
  const done = doneMap[id] || summaryOrEp.done || {};
  const ups = uploadsMap[id] || summaryOrEp.uploads || {};
  const hasEn = summaryOrEp.title !== undefined ? Boolean(summaryOrEp.title || summaryOrEp.description || summaryOrEp.files?.video) : summaryOrEp.hasEn !== false;
  const hasZh = summaryOrEp.zh !== undefined ? Boolean(summaryOrEp.zh || summaryOrEp.files?.zhVideo || summaryOrEp.files?.zhLandscape) : summaryOrEp.hasZh !== false;

  if (destId === 'youtube') {
    if (done.youtube) return { state: 'live', label: 'Posted ✓', detail: ups.youtube?.videoId ? `${ups.youtube.videoId} (${ups.youtube.privacyStatus || 'public'})` : 'Marked posted' };
    if (ups.youtube?.videoId) {
      const p = ups.youtube.privacyStatus || 'private';
      if (p === 'public' || p === 'unlisted') return { state: 'live', label: `Live (${p})`, detail: ups.youtube.videoId };
      return { state: 'draft', label: 'Private draft', detail: `${ups.youtube.videoId} (private)` };
    }
    return hasEn ? { state: 'ready', label: 'Ready' } : { state: 'na', label: 'No EN' };
  }

  if (destId === 'tiktok') {
    if (done.tiktok) return { state: 'live', label: 'Posted ✓', detail: ups.tiktok?.publishId || 'Marked posted' };
    if (ups.tiktok?.publishId) {
      return { state: 'draft', label: ups.tiktok.mode === 'inbox' ? 'Inbox draft' : 'Self-only draft', detail: `${ups.tiktok.env}: ${ups.tiktok.status || 'uploaded'}` };
    }
    return hasEn ? { state: 'ready', label: 'Ready' } : { state: 'na', label: 'No EN' };
  }

  if (destId === 'ig') {
    if (ups.meta?.instagram?.mediaId) return { state: 'live', label: 'Published ✓', detail: `IG ${ups.meta.instagram.mediaId}` };
    if (done.meta) return { state: 'live', label: 'Posted ✓', detail: 'Marked posted' };
    if (ups.meta?.errors?.instagram) return { state: 'ready', label: 'Error', err: ups.meta.errors.instagram };
    return hasEn ? { state: 'ready', label: 'Ready' } : { state: 'na', label: 'No EN' };
  }

  if (destId === 'fb') {
    if (ups.meta?.facebook?.videoId) {
      const st = ups.meta.facebook.videoState;
      if (st === 'DRAFT') return { state: 'draft', label: 'FB Draft', detail: `FB ${ups.meta.facebook.videoId}` };
      return { state: 'live', label: 'Published ✓', detail: `FB ${ups.meta.facebook.videoId}` };
    }
    if (done.meta) return { state: 'live', label: 'Posted ✓', detail: 'Marked posted' };
    if (ups.meta?.errors?.facebook) return { state: 'ready', label: 'Error', err: ups.meta.errors.facebook };
    return hasEn ? { state: 'ready', label: 'Ready' } : { state: 'na', label: 'No EN' };
  }

  if (destId === 'x') {
    if (done.x || ups.x?.tweetId) return { state: 'live', label: 'Posted ✓', detail: ups.x?.tweetId ? `Tweet ${ups.x.tweetId}` : 'Marked posted' };
    return hasEn ? { state: 'ready', label: 'Ready' } : { state: 'na', label: 'No EN' };
  }

  if (destId === 'bilibili') {
    if (done.bilibili || ups.bilibili?.bvid || ups.bilibili?.uploadedAt) {
      return { state: 'live', label: 'Uploaded ✓', detail: ups.bilibili?.bvid || 'Marked posted' };
    }
    return hasZh ? { state: 'ready', label: 'Ready' } : { state: 'na', label: 'No ZH' };
  }

  if (destId === 'xhs') {
    if (done.xhs) return { state: 'live', label: 'Posted ✓', detail: 'Manual' };
    return hasZh ? { state: 'ready', label: 'Manual' } : { state: 'na', label: 'No ZH' };
  }

  if (destId === 'douyin') {
    if (done.douyin) return { state: 'live', label: 'Posted ✓', detail: 'Manual' };
    return hasZh ? { state: 'ready', label: 'Manual' } : { state: 'na', label: 'No ZH' };
  }

  return { state: 'ready', label: 'Ready' };
}

function tabStatus(tabId) {
  if (!ep) return { live: false, draft: false };
  if (tabId === 'meta') {
    const ig = destStatus('ig', ep), fb = destStatus('fb', ep);
    const live = (ig.state === 'live' && (!metaStatus.fbConnected || fb.state === 'live')) || Boolean((doneMap[ep.id] || {}).meta);
    const draft = !live && (ig.state === 'live' || fb.state === 'live' || fb.state === 'draft');
    return { live, draft };
  }
  const d = DESTS.find(x => x.tab === tabId);
  if (!d) return { live: false, draft: false };
  const st = destStatus(d.id, ep);
  return { live: st.state === 'live', draft: st.state === 'draft' };
}

function isEpisodeFullyPublished(e) {
  const applicable = DESTS.filter(d => destStatus(d.id, e).state !== 'na');
  if (!applicable.length) return false;
  return applicable.every(d => destStatus(d.id, e).state === 'live');
}

// ---------------------------------------------------------------- API Status & Upload Actions
async function refreshYtStatus() {
  try { ytStatus = await api('/api/youtube/status'); }
  catch { ytStatus = { configured: false, connected: false, expiresAt: null }; }
}
async function refreshXStatus() {
  try { xStatus = await api('/api/x/status'); }
  catch { xStatus = { configured: false, connected: false, account: '', expiresAt: null }; }
}
async function refreshMetaStatus() {
  try { metaStatus = await api('/api/meta/status'); }
  catch { metaStatus = { configured: false, connected: false, igConnected: false, fbConnected: false, igUsername: '', pageName: '', cloudflared: false }; }
}
async function refreshTtStatus() {
  try { ttStatus = await api('/api/tiktok/status?env=' + encodeURIComponent(ttEnv)); }
  catch { ttStatus = { configured: false, connected: false, env: ttEnv, availableEnvs: [], appName: '', expiresAt: null }; }
  if (ttStatus.connected) {
    await refreshTtCreatorInfo();
  } else {
    ttCreator = null;
    ttCreatorErr = '';
  }
}
async function refreshTtCreatorInfo() {
  if (!ttStatus.connected || ttCreatorLoading) return;
  ttCreatorLoading = true;
  try {
    const res = await api('/api/tiktok/creator-info?env=' + encodeURIComponent(ttEnv));
    if (res.error) { ttCreator = null; ttCreatorErr = res.error; }
    else { ttCreator = res; ttCreatorErr = ''; }
  } catch (e) {
    ttCreator = null;
    ttCreatorErr = String(e.message || e);
  } finally {
    ttCreatorLoading = false;
  }
}
async function refreshBiliStatus() {
  try { biliStatus = await api('/api/bilibili/status'); }
  catch { biliStatus = { configured: false, connected: false, binary: '', cookiePath: '' }; }
}

async function connectYouTube() {
  try {
    const res = await api('/api/youtube/auth?open=1');
    if (res.error) throw new Error(res.error);
    toast('Opened Google sign-in in your browser…');
    clearInterval(ytPollTimer);
    const started = Date.now();
    ytPollTimer = setInterval(async () => {
      if (Date.now() - started > 120000) { clearInterval(ytPollTimer); ytPollTimer = null; return; }
      await refreshYtStatus();
      if (ytStatus.connected) { clearInterval(ytPollTimer); ytPollTimer = null; toast('YouTube connected ✓'); render(); }
    }, 1500);
  } catch (e) { toast('YouTube auth failed: ' + (e.message || e), 3200); }
}

async function connectX() {
  try {
    const res = await api('/api/x/auth?open=1');
    if (res.error) throw new Error(res.error);
    toast('Opened X sign-in in your browser…');
    clearInterval(xPollTimer);
    const started = Date.now();
    xPollTimer = setInterval(async () => {
      if (Date.now() - started > 120000) { clearInterval(xPollTimer); xPollTimer = null; return; }
      await refreshXStatus();
      if (xStatus.connected) { clearInterval(xPollTimer); xPollTimer = null; toast('X connected ✓'); render(); }
    }, 1500);
  } catch (e) { toast('X auth failed: ' + (e.message || e), 3200); }
}

async function connectTikTok() {
  try {
    const res = await api('/api/tiktok/auth?open=1&env=' + encodeURIComponent(ttEnv));
    if (res.error) throw new Error(res.error);
    toast(`Opened TikTok (${ttEnv}) sign-in in your browser…`);
    clearInterval(ttPollTimer);
    const started = Date.now();
    ttPollTimer = setInterval(async () => {
      if (Date.now() - started > 120000) { clearInterval(ttPollTimer); ttPollTimer = null; return; }
      await refreshTtStatus();
      if (ttStatus.connected) { clearInterval(ttPollTimer); ttPollTimer = null; toast(`TikTok (${ttEnv}) connected ✓`); render(); }
    }, 1500);
  } catch (e) { toast('TikTok auth failed: ' + (e.message || e), 3200); }
}

function recordUploadSuccess(epId, plat, payload) {
  const { done, ...rest } = payload;
  const stamp = { ...rest, uploadedAt: new Date().toISOString() };
  if (!uploadsMap[epId]) uploadsMap[epId] = {};
  if (plat === 'meta') {
    const prev = uploadsMap[epId].meta || {};
    uploadsMap[epId].meta = {
      instagram: rest.instagram || prev.instagram || null,
      facebook: rest.facebook || prev.facebook || null,
      errors: rest.errors || {},
      uploadedAt: stamp.uploadedAt,
    };
  } else {
    uploadsMap[epId][plat] = stamp;
  }
  if (done) doneMap[epId] = done;
  if (ep && ep.id === epId) {
    ep.state.uploads = uploadsMap[epId];
    if (done) ep.state.done = done;
  }
  delete apiErrors[`${epId}|${plat}`];
  syncEpisodeSummary(epId);
}

async function uploadYouTube() {
  if (!ep || uploading.youtube) return;
  const targetId = ep.id;
  const assets = resolvePlatformAssets('youtube', ep);
  uploading.youtube = true;
  delete apiErrors[`${targetId}|youtube`];
  render();
  try {
    const res = await fetch('/api/youtube/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: targetId,
        privacyStatus: ytPrivacy,
        containsSyntheticMedia: ytSynthetic,
        variant: assets.variant,
      }),
    });
    const j = await res.json();
    if (!res.ok || j.error) throw new Error(j.error || `HTTP ${res.status}`);
    recordUploadSuccess(targetId, 'youtube', { ...j, variant: assets.variant });
    toast(`Uploaded to YouTube (${ytPrivacy}) ✓`);
    await refreshYtStatus();
  } catch (e) {
    apiErrors[`${targetId}|youtube`] = String(e.message || e);
    toast('YouTube upload failed — see error log', 3000);
  } finally {
    uploading.youtube = false;
    render(); renderEpisodes();
  }
}

function getTtDirectValidation(epObj, st) {
  const errs = [];
  const vidDur = epObj?.files?.video?.meta?.duration || 0;
  const maxDur = ttCreator?.max_video_post_duration_sec || 0;
  if (maxDur && vidDur && vidDur > maxDur) {
    errs.push(`Video duration (${Math.round(vidDur)}s) exceeds creator limit (${maxDur}s).`);
  }
  if (!st.privacyLevel) {
    errs.push('Select who can watch this video before publishing.');
  }
  if (st.discloseCommercial && !st.brandOrganic && !st.brandContent) {
    errs.push('You need to indicate if your content promotes yourself, a third party, or both.');
  }
  if (st.discloseCommercial && st.brandContent && st.privacyLevel === 'SELF_ONLY') {
    errs.push('Branded content visibility cannot be set to private (Only me).');
  }
  return errs;
}

async function uploadTikTok() {
  if (!ep || uploading.tiktok) return;
  const targetId = ep.id;
  const dSt = getTtDirect(targetId);
  if (ttMode === 'direct') {
    const errs = getTtDirectValidation(ep, dSt);
    if (errs.length) { toast(errs[0], 3200); return; }
  }
  uploading.tiktok = true;
  delete apiErrors[`${targetId}|tiktok`];
  render();
  try {
    const payload = {
      id: targetId,
      env: ttEnv,
      mode: ttMode,
    };
    if (ttMode === 'direct') {
      payload.privacyLevel = dSt.privacyLevel;
      payload.allowComment = Boolean(dSt.allowComment && !ttCreator?.comment_disabled);
      payload.allowDuet = Boolean(dSt.allowDuet && !ttCreator?.duet_disabled);
      payload.allowStitch = Boolean(dSt.allowStitch && !ttCreator?.stitch_disabled);
      payload.brandOrganicToggle = Boolean(dSt.discloseCommercial && dSt.brandOrganic);
      payload.brandContentToggle = Boolean(dSt.discloseCommercial && dSt.brandContent);
    }
    const res = await fetch('/api/tiktok/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = await res.json();
    if (!res.ok || j.error) throw new Error(j.error || `HTTP ${res.status}`);
    recordUploadSuccess(targetId, 'tiktok', j);
    toast(j.mode === 'inbox' ? 'Sent to TikTok Inbox ✓' : 'Submitted to TikTok — processing may take a few minutes ✓', 3600);
    await refreshTtStatus();
  } catch (e) {
    apiErrors[`${targetId}|tiktok`] = String(e.message || e);
    toast('TikTok upload failed — see error log', 3000);
  } finally {
    uploading.tiktok = false;
    render(); renderEpisodes();
  }
}

async function checkTikTokPublishStatus(publishId) {
  if (!ep || !publishId) return;
  try {
    const j = await api(`/api/tiktok/publish-status?publishId=${encodeURIComponent(publishId)}&env=${encodeURIComponent(ttEnv)}`);
    if (j.error) throw new Error(j.error);
    if (ep.state?.uploads?.tiktok) {
      ep.state.uploads.tiktok.status = j.status || ep.state.uploads.tiktok.status;
    }
    toast(`TikTok status: ${j.status || 'OK'}`);
    render();
  } catch (e) {
    toast('Status check failed: ' + (e.message || e), 2600);
  }
}

async function uploadMeta(explicitTargets = null) {
  if (!ep || uploading.meta) return;
  const targets = explicitTargets || [
    metaIg && metaStatus.igConnected ? 'instagram' : '',
    metaFb && metaStatus.fbConnected ? 'facebook' : '',
  ].filter(Boolean);
  if (!targets.length) { toast('Enable Instagram and/or Facebook first'); return; }
  const targetId = ep.id;
  uploading.meta = true;
  delete apiErrors[`${targetId}|meta`];
  render();
  try {
    const res = await fetch('/api/meta/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: targetId, targets, fbState: metaFbState }),
    });
    const j = await res.json();
    if (!res.ok || j.error) throw new Error(j.error || `HTTP ${res.status}`);
    recordUploadSuccess(targetId, 'meta', j);
    if (j.errors && Object.keys(j.errors).length) {
      apiErrors[`${targetId}|meta`] = Object.entries(j.errors).map(([k, v]) => `${k}: ${v}`).join(' · ');
    }
    const doneParts = [j.instagram ? 'IG' : '', j.facebook ? 'FB' : ''].filter(Boolean).join(' + ');
    toast(`Uploaded to ${doneParts} ✓`);
  } catch (e) {
    apiErrors[`${targetId}|meta`] = String(e.message || e);
    toast('Meta upload failed — see error log', 3000);
  } finally {
    uploading.meta = false;
    render(); renderEpisodes();
  }
}

async function uploadX() {
  if (!ep || uploading.x) return;
  const targetId = ep.id;
  const assets = resolvePlatformAssets('x', ep);
  uploading.x = true;
  delete apiErrors[`${targetId}|x`];
  render();
  try {
    const res = await fetch('/api/x/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: targetId, attachVideo: !!assets.video?.exists, variant: assets.variant }),
    });
    const j = await res.json();
    if (!res.ok || j.error) throw new Error(j.error || `HTTP ${res.status}`);
    recordUploadSuccess(targetId, 'x', { ...j, variant: assets.variant });
    toast('Posted to X ✓');
    await refreshXStatus();
  } catch (e) {
    apiErrors[`${targetId}|x`] = String(e.message || e);
    toast('X upload failed — see error log', 3000);
  } finally {
    uploading.x = false;
    render(); renderEpisodes();
  }
}

async function uploadBilibili() {
  if (!ep || uploading.bilibili) return;
  const targetId = ep.id;
  const assets = resolvePlatformAssets('bilibili', ep);
  uploading.bilibili = true;
  delete apiErrors[`${targetId}|bilibili`];
  render();
  try {
    const res = await fetch('/api/bilibili/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: targetId, variant: assets.variant }),
    });
    const j = await res.json();
    if (!res.ok || j.error) throw new Error(j.error || `HTTP ${res.status}`);
    recordUploadSuccess(targetId, 'bilibili', j);
    toast('Uploaded to Bilibili ✓');
  } catch (e) {
    apiErrors[`${targetId}|bilibili`] = String(e.message || e);
    toast('Bilibili upload failed — see error log', 3000);
  } finally {
    uploading.bilibili = false;
    render(); renderEpisodes();
  }
}

function getBatchReadyTasks() {
  if (!ep) return [];
  const tasks = [];
  const ytA = resolvePlatformAssets('youtube', ep);
  if (ytStatus.connected && ytA.video?.exists && !ep.state?.uploads?.youtube?.videoId && !(doneMap[ep.id]?.youtube)) {
    tasks.push({ id: 'youtube', name: 'YouTube', run: () => uploadYouTube() });
  }
  const ttA = resolvePlatformAssets('tiktok', ep);
  if (ttMode === 'inbox' && ttStatus.connected && ttA.video?.exists && !ep.state?.uploads?.tiktok?.publishId && !(doneMap[ep.id]?.tiktok)) {
    tasks.push({ id: 'tiktok', name: 'TikTok', run: () => uploadTikTok() });
  }
  const metaA = resolvePlatformAssets('meta', ep);
  if (metaStatus.connected && metaA.video?.exists && !(doneMap[ep.id]?.meta)) {
    const needIg = metaIg && metaStatus.igConnected && !ep.state?.uploads?.meta?.instagram?.mediaId;
    const needFb = metaFb && metaStatus.fbConnected && !ep.state?.uploads?.meta?.facebook?.videoId;
    if (needIg || needFb) {
      const targets = [needIg ? 'instagram' : '', needFb ? 'facebook' : ''].filter(Boolean);
      tasks.push({ id: 'meta', name: targets.map(t => t === 'instagram' ? 'IG' : 'FB').join('+'), run: () => uploadMeta(targets) });
    }
  }
  const edits = ep.state?.edits || {};
  const hasXPost = ep.xPosts?.length > 1
    ? ep.xPosts.some((p, i) => (edits[`x|Post ${i + 1} of ${ep.xPosts.length}`] ?? p).trim())
    : Boolean((edits['x|Post'] ?? ep.xPosts?.[0] ?? '').trim());
  if (xStatus.connected && hasXPost && !ep.state?.uploads?.x?.tweetId && !(doneMap[ep.id]?.x)) {
    tasks.push({ id: 'x', name: 'X', run: () => uploadX() });
  }
  const biliA = resolvePlatformAssets('bilibili', ep);
  if (biliStatus.connected && biliA.video?.exists && !ep.state?.uploads?.bilibili?.bvid && !ep.state?.uploads?.bilibili?.uploadedAt && !(doneMap[ep.id]?.bilibili)) {
    tasks.push({ id: 'bilibili', name: 'Bilibili', run: () => uploadBilibili() });
  }
  return tasks;
}

async function uploadAllReadyApi() {
  const tasks = getBatchReadyTasks();
  if (!tasks.length || uploading.batch) return;
  uploading.batch = true;
  render();
  try {
    await Promise.allSettled(tasks.map(t => t.run()));
  } finally {
    uploading.batch = false;
    render(); renderEpisodes();
  }
}

// ---------------------------------------------------------------- Accounts Popover (Setup out of tab bar)
function accountsWidget() {
  const statuses = [
    ytStatus.connected ? 'ok' : (ytStatus.configured ? 'warn' : ''),
    ttStatus.connected ? 'ok' : (ttStatus.configured ? 'warn' : ''),
    metaStatus.connected ? 'ok' : (metaStatus.configured ? 'warn' : ''),
    xStatus.connected ? 'ok' : (xStatus.configured ? 'warn' : ''),
    biliStatus.connected ? 'ok' : (biliStatus.configured ? 'warn' : ''),
  ];
  const connectedCount = statuses.filter(s => s === 'ok').length;

  const wrap = h('div', { class: 'acct-wrap' });
  const btn = h('button', {
    class: 'b',
    onclick: (e) => {
      e.stopPropagation();
      acctOpen = !acctOpen;
      render();
    },
  },
    `Accounts (${connectedCount}/5)`,
    h('span', { class: 'acct-dot-row' }, statuses.map(s => h('span', { class: 'adot' + (s ? ' ' + s : '') })))
  );
  wrap.append(btn);

  if (acctOpen) {
    const pop = h('div', { class: 'acct-pop', onclick: (e) => e.stopPropagation() },
      h('div', { class: 'acct-pop-h' },
        h('span', {}, 'API Connections'),
        h('button', { class: 'b ghost sm', onclick: () => { acctOpen = false; render(); } }, 'Close'))
    );

    // YouTube
    pop.append(h('div', { class: 'acct-item' },
      h('div', { class: 'acct-info' },
        h('div', { class: 'acct-name' }, h('span', { class: 'adot ' + (ytStatus.connected ? 'ok' : 'warn') }), 'YouTube'),
        h('div', { class: 'acct-sub' }, !ytStatus.configured ? 'Missing youtube_client_secret.json' : (ytStatus.connected ? 'OAuth token active' : 'Not signed in'))),
      ytStatus.configured ? h('div', { class: 'acct-acts' },
        h('button', { class: 'b sm' + (ytStatus.connected ? '' : ' pri'), onclick: connectYouTube }, ytStatus.connected ? 'Reconnect' : 'Connect')) : null
    ));

    // TikTok
    const ttActs = h('div', { class: 'acct-acts' });
    if (ttStatus.availableEnvs?.length > 1) {
      const sel = h('select', {
        class: 'api-sel',
        style: 'padding:3px 6px;font-size:11px',
        onchange: async (e) => { ttEnv = e.target.value; store.set('tt-env', ttEnv); await refreshTtStatus(); render(); },
      }, ttStatus.availableEnvs.map(v => h('option', { value: v }, v === 'sandbox' ? 'Sandbox' : 'Prod')));
      sel.value = ttEnv;
      ttActs.append(sel);
    }
    if (ttStatus.configured) {
      ttActs.append(h('button', { class: 'b sm' + (ttStatus.connected ? '' : ' pri'), onclick: connectTikTok }, ttStatus.connected ? 'Reconnect' : 'Connect'));
    }
    pop.append(h('div', { class: 'acct-item' },
      h('div', { class: 'acct-info' },
        h('div', { class: 'acct-name' }, h('span', { class: 'adot ' + (ttStatus.connected ? 'ok' : 'warn') }), 'TikTok'),
        h('div', { class: 'acct-sub' }, !ttStatus.configured ? 'Missing tiktok_credentials.json' : `${ttStatus.env} · ${ttStatus.connected ? 'connected' : 'not connected'}`)),
      ttActs
    ));

    // Meta
    const metaSub = !metaStatus.configured
      ? 'Missing meta_credentials.json'
      : ([metaStatus.igConnected ? `IG @${metaStatus.igUsername || 'ok'}` : '', metaStatus.fbConnected ? `FB ${metaStatus.pageName || 'ok'}` : ''].filter(Boolean).join(' · ') || 'Not connected');
    pop.append(h('div', { class: 'acct-item' },
      h('div', { class: 'acct-info' },
        h('div', { class: 'acct-name' }, h('span', { class: 'adot ' + (metaStatus.connected ? 'ok' : 'warn') }), 'Meta (IG & FB)'),
        h('div', { class: 'acct-sub' }, metaSub + (metaStatus.connected ? (metaStatus.cloudflared ? ' · cloudflared ✓' : ' · no cloudflared') : ''))),
      h('div', { class: 'acct-acts' },
        h('button', { class: 'b sm', onclick: async () => { await refreshMetaStatus(); toast('Refreshed Meta status'); render(); } }, 'Refresh'))
    ));

    // X
    pop.append(h('div', { class: 'acct-item' },
      h('div', { class: 'acct-info' },
        h('div', { class: 'acct-name' }, h('span', { class: 'adot ' + (xStatus.connected ? 'ok' : 'warn') }), 'X (Twitter)'),
        h('div', { class: 'acct-sub' }, !xStatus.configured ? 'Missing x_credentials.json' : (xStatus.connected ? `Connected${xStatus.account ? ' (' + xStatus.account + ')' : ''}` : 'Not signed in'))),
      xStatus.configured ? h('div', { class: 'acct-acts' },
        h('button', { class: 'b sm' + (xStatus.connected ? '' : ' pri'), onclick: connectX }, xStatus.connected ? 'Reconnect' : 'Connect')) : null
    ));

    // Bilibili
    pop.append(h('div', { class: 'acct-item' },
      h('div', { class: 'acct-info' },
        h('div', { class: 'acct-name' }, h('span', { class: 'adot ' + (biliStatus.connected ? 'ok' : 'warn') }), 'Bilibili (biliup)'),
        h('div', { class: 'acct-sub' }, !biliStatus.configured ? 'Missing ~/.local/bin/biliup' : (biliStatus.connected ? 'biliup_cookies.json active' : 'Missing biliup_cookies.json'))),
      h('div', { class: 'acct-acts' },
        h('button', { class: 'b sm', onclick: async () => { await refreshBiliStatus(); toast('Refreshed Bilibili status'); render(); } }, 'Refresh'))
    ));

    wrap.append(pop);
  }
  return wrap;
}

document.addEventListener('click', () => {
  if (acctOpen) { acctOpen = false; render(); }
});

// ---------------------------------------------------------------- File Picker Modal (Choose / Change Asset)
const FILE_KIND = {
  video: 'video', landscapeVideo: 'video', zhVideo: 'video', zhLandscape: 'video',
  cover: 'image', landscapeCover: 'image', zhCover: 'image', zhLandscapeCover: 'image',
};
const CANON = {
  video: 'Delivery video',
  landscapeVideo: 'Widescreen 16:9',
  zhVideo: 'Chinese version',
  zhLandscape: 'Chinese landscape',
  cover: 'Cover (selected)',
  landscapeCover: 'Cover (widescreen)',
  zhCover: 'Cover (Chinese)',
  zhLandscapeCover: 'Cover (Chinese landscape)',
};

function candidates(role) {
  const kind = FILE_KIND[role], seen = new Set();
  const pool = [...ep.rows, ...ep.others];
  return pool.filter(r => {
    if (!r.exists || !r.file || seen.has(r.file)) return false;
    const img = /\.(jpe?g|png)$/i.test(r.name), vid = /\.(mp4|mov|m4v)$/i.test(r.name);
    if (kind === 'image' ? !img : !vid) return false;
    const isZh = /chinese/i.test(r.name) || /chinese/i.test(r.label || '');
    const isLand = r.meta?.orientation === 'horizontal' || /landscape|widescreen|wide|16x9|4x3/i.test(r.name) || /landscape|widescreen|16:9|4:3/i.test(r.label || '');
    if ((role === 'zhVideo' || role === 'zhLandscape') && !isZh && ep.files?.zhVideo?.file !== ep.files?.video?.file) {
      // Allow picking bilingual shared video if user wants, so only filter if Chinese files exist
      const anyZh = pool.some(x => /\.(mp4|mov|m4v)$/i.test(x.name) && (/chinese/i.test(x.name) || /chinese/i.test(x.label || '')));
      if (anyZh) return false;
    }
    if (role === 'zhLandscape' && !isLand) return false;
    if (role === 'landscapeVideo' && !isLand) return false;
    seen.add(r.file);
    return true;
  });
}

function pickFile(role) {
  const list = candidates(role);
  const back = h('div', { class: 'modal-back' });
  const close = () => { document.removeEventListener('keydown', onKey); back.remove(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('click', (e) => { if (e.target === back) close(); });

  const box = h('div', { class: 'modal', role: 'dialog' },
    h('div', { class: 'modal-h' }, `Choose ${CANON[role] || role}`, h('button', { class: 'b sm', onclick: close }, 'Cancel'))
  );
  if (!list.length) {
    box.append(h('div', { class: 'modal-empty' }, 'No matching files in renders/. Export or drop the file there, then choose again.'));
  }
  const grid = h('div', { class: 'picks' });
  for (const r of list) {
    const metaStr = [r.meta?.width ? `${r.meta.width}×${r.meta.height}` : '', fmtSize(r.size)].filter(Boolean).join(' · ');
    const item = h('button', {
      class: 'pick',
      onclick: async () => {
        close();
        const res = await fetch('/api/assign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: ep.id, role, file: r.file }),
        });
        const j = await res.json();
        if (!res.ok || j.error) { toast('Save failed: ' + (j.error || res.status)); return; }
        toast(`${CANON[role]} → ${j.name}`);
        await open(ep.id);
      },
    },
      h('div', { class: 'pick-name' }, r.name),
      h('div', { class: 'pick-meta' }, [r.label, metaStr].filter(Boolean).join(' · '))
    );
    if (FILE_KIND[role] === 'image') {
      item.prepend(h('img', {
        class: r.meta?.orientation === 'horizontal' ? 'horiz' : '',
        src: '/api/file?path=' + encodeURIComponent(r.file),
        alt: '',
      }));
    }
    grid.append(item);
  }
  box.append(grid);
  back.append(box);
  document.body.append(back);
}

// ---------------------------------------------------------------- Compact Asset Rows & Inline Editable Copy Cards
function assetStrip(items) {
  const valid = items.filter(Boolean);
  if (!valid.length) return null;
  const wrap = h('div', { class: 'asset-strip' });
  for (const a of valid) {
    const f = a.file;
    const exists = Boolean(f && f.exists);
    const key = a.key || fieldKey(tab, `asset:${a.label}`);
    const onClip = copied.has(key) && copied.get(key) === copySeq;
    const wasClip = copied.has(key) && !onClip;

    const row = h('div', {
      class: 'asset-row' + (!exists ? ' missing' : '') + (onClip ? ' copied' : wasClip ? ' was-copied' : ''),
      dataset: { copyKey: key },
    });

    row.append(h('div', { class: 'asset-role' }, a.label));

    const mid = h('div', { class: 'asset-file' });
    if (exists) {
      if (f.meta?.orientation) mid.append(orientBadge(f.meta, '', true));
      mid.append(h('span', { class: 'asset-name', title: f.file }, f.name));
      const mText = fileMetaText(f);
      if (mText) mid.append(h('span', { class: 'asset-meta' }, mText));
      if (a.note) mid.append(h('span', { class: 'asset-meta', style: 'color:var(--warn)' }, a.note));
    } else {
      mid.append(h('span', { class: 'asset-meta' }, f ? `${f.name} (missing on disk)` : (a.emptyText || 'Not assigned in publishing.md')));
    }
    row.append(mid);

    const acts = h('div', { class: 'asset-acts' });
    if (a.role && FILE_KIND[a.role]) {
      acts.append(h('button', { class: 'b sm' + (!exists && a.manualPrimary ? ' pri' : ''), onclick: () => pickFile(a.role) }, exists ? 'Change' : 'Choose'));
    }
    if (exists) {
      acts.append(h('button', {
        class: 'b sm',
        title: 'Show in Finder',
        onclick: () => fetch('/api/reveal', { method: 'POST', body: JSON.stringify({ path: f.file }) }).then(() => toast('Revealed in Finder')),
      }, 'Reveal'));
      // Primary emphasis ONLY on Manual-only platforms/sections where user actually pastes file paths (⌘⇧G)
      const copyCls = a.manualPrimary ? 'b sm pri' : 'b ghost sm';
      acts.append(h('button', {
        class: copyCls,
        dataset: { copyBtn: 'Copy path' },
        title: f.file,
        onclick: () => copy(f.file, `${a.label} path`, key),
      }, onClip ? 'Copied ✓' : 'Copy path'));
    }
    row.append(acts);
    wrap.append(row);
  }
  return wrap;
}

function makeCounterEl(text, limit) {
  if (!limit) return null;
  const n = codePoints(text);
  const cls = n > limit ? ' over' : (n >= Math.floor(limit * 0.88) ? ' near' : '');
  return h('span', { class: 'char-cnt' + cls, title: `Limit: ${limit} characters` }, `${n}/${limit}`);
}

function textCard(f) {
  const sk = f.stateKey || `${tab}|${f.label}`;
  const orig = f.text || '';
  const saved = ep.state?.edits?.[sk];
  let curText = saved != null ? saved : orig;
  let isEdited = saved != null;

  const key = f.key || `${ep.id}|${sk}`;
  const onClip = () => copied.has(key) && copied.get(key) === copySeq;
  const editable = f.editable !== false;

  const card = h('div', {
    class: 'field' + (!curText ? ' missing' : '') + (onClip() ? ' copied' : copied.has(key) ? ' was-copied' : ''),
    dataset: { copyKey: key },
  });

  const drawView = () => {
    card.replaceChildren();
    card.classList.remove('editing');
    card.classList.toggle('missing', !curText);

    const topLeft = h('div', { class: 'f-label' },
      f.label,
      f.note && !isEdited ? h('span', { class: 'note' }, f.note) : null,
      isEdited ? h('span', { class: 'f-edited' }, 'edited') : null,
      h('span', { class: 'f-badge' }, onClip() ? 'on clipboard' : copied.has(key) ? 'copied ✓' : '')
    );
    const counter = makeCounterEl(curText, f.limit);
    const top = h('div', { class: 'f-top' }, topLeft, counter);

    const body = h('div', {
      class: 'f-text' + (editable ? ' editable' : ' readonly') + (!curText ? ' empty-hint' : ''),
      title: editable ? 'Click to edit inline' : 'Click to copy',
      onclick: () => {
        if (editable) startEdit();
        else if (curText) copy(curText, f.label, key);
      },
    }, curText || (editable ? 'Click to write…' : '— empty'));

    const main = h('div', { class: 'f-main' }, top, body);

    const acts = h('div', { class: 'f-act' });
    if (isEdited && editable) {
      acts.append(h('button', {
        class: 'b ghost sm',
        title: 'Restore original text from publishing.md',
        onclick: async (e) => {
          e.stopPropagation();
          delete ep.state.edits[sk];
          curText = orig;
          isEdited = false;
          await saveState();
          copied.delete(key);
          toast('Restored original');
          drawView();
        },
      }, 'Reset'));
    }
    if (curText) {
      // Primary button ONLY for Manual fields that must be pasted by hand; quiet secondary for API-handled fields!
      const btnCls = f.manualPrimary ? 'b sm pri' : 'b ghost sm';
      acts.append(h('button', {
        class: btnCls,
        dataset: { copyBtn: 'Copy' },
        onclick: (e) => { e.stopPropagation(); copy(curText, f.label, key); },
      }, onClip() ? 'Copied ✓' : 'Copy'));
    }
    card.append(main, acts);
  };

  const startEdit = () => {
    card.replaceChildren();
    card.classList.add('editing');
    card.classList.remove('missing');

    const counterWrap = h('span', {});
    const updateCounter = (val) => {
      counterWrap.replaceChildren();
      const c = makeCounterEl(val, f.limit);
      if (c) counterWrap.append(c);
    };
    updateCounter(curText);

    const top = h('div', { class: 'f-top' },
      h('div', { class: 'f-label' }, f.label, isEdited ? h('span', { class: 'f-edited' }, 'edited') : null),
      counterWrap
    );

    const ta = h('textarea', { class: 'f-edit', spellcheck: 'true' });
    ta.value = curText;

    let cancelled = false;
    let saving = false;

    const commit = async () => {
      if (cancelled || saving) return;
      saving = true;
      const v = ta.value.replace(/\s+$/g, '');
      const changed = v !== curText;
      if (v === orig) {
        delete ep.state.edits[sk];
        isEdited = false;
      } else {
        ep.state.edits[sk] = v;
        isEdited = true;
      }
      curText = v;
      if (changed) {
        await saveState();
        copied.delete(key);
        toast(v === orig ? 'Reverted to publishing.md' : 'Saved ✓', 1100);
      }
      drawView();
    };

    ta.addEventListener('input', () => {
      autosize(ta);
      updateCounter(ta.value);
    });
    ta.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        ta.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelled = true;
        drawView();
      }
    });
    ta.addEventListener('blur', () => {
      setTimeout(() => { if (!cancelled) commit(); }, 80);
    });

    const bar = h('div', { class: 'f-edit-bar' },
      h('span', {}, 'Click outside or ⌘↵ to save · Esc to cancel'),
      orig && ta.value !== orig ? h('button', {
        class: 'b ghost sm',
        onmousedown: (e) => e.preventDefault(),
        onclick: () => { ta.value = orig; autosize(ta); updateCounter(ta.value); ta.focus(); },
      }, 'Restore original') : null
    );

    card.append(h('div', { class: 'f-main' }, top, ta, bar));
    autosize(ta);
    ta.focus();
  };

  drawView();
  return card;
}

// ---------------------------------------------------------------- Tab Action Header Bar
function variantSwitcher(prefKey, currentVariant, labels = { vertical: '▯ Vertical', horizontal: '▭ Horizontal' }) {
  return h('div', { class: 'var-seg', title: 'Choose whether to upload Vertical or Horizontal video' },
    h('button', {
      type: 'button',
      class: currentVariant === 'vertical' ? 'on' : '',
      onclick: () => setPref(prefKey, 'vertical'),
    }, labels.vertical),
    h('button', {
      type: 'button',
      class: currentVariant === 'horizontal' ? 'on' : '',
      onclick: () => setPref(prefKey, 'horizontal'),
    }, labels.horizontal)
  );
}

function postedHeaderToggle(platTabId) {
  const isDone = Boolean((doneMap[ep.id] || {})[platTabId]);
  const st = tabStatus(platTabId);
  return h('div', { class: 'pub-right' },
    st.draft && !isDone ? h('span', { class: 'status-pill draft' }, '● Draft uploaded') : null,
    h('label', { class: 'posted-toggle' + (isDone ? ' on' : ''), title: 'Mark this platform as publicly posted' },
      h('input', { type: 'checkbox', checked: isDone ? '' : null, onchange: () => toggleDone(platTabId) }),
      isDone ? 'Posted ✓' : 'Mark Posted')
  );
}

function platformHeaderBar(platId) {
  const bar = h('div', { class: 'pub-bar' });
  const row = h('div', { class: 'pub-row' });
  const left = h('div', { class: 'pub-left' });
  const assets = resolvePlatformAssets(platId, ep);
  const errMsg = apiErrors[`${ep.id}|${platId}`];

  if (platId === 'youtube') {
    const hasVideo = !!assets.video?.exists;
    left.append(
      assets.canSwitchVariant
        ? variantSwitcher('youtube.variant', assets.variant, { vertical: '▯ Short 9:16', horizontal: '▭ Wide 16:9' })
        : orientBadge(assets.video?.meta, assets.variant)
    );
    if (ytStatus.connected) {
      const sel = h('select', {
        class: 'api-sel',
        onchange: (e) => { ytPrivacy = e.target.value; store.set('yt-privacy', ytPrivacy); },
      },
        h('option', { value: 'private' }, 'Private (Draft)'),
        h('option', { value: 'unlisted' }, 'Unlisted'),
        h('option', { value: 'public' }, 'Public')
      );
      sel.value = ytPrivacy;
      const syn = h('label', { class: 'api-chk', title: 'Disclose altered/synthetic media' },
        h('input', { type: 'checkbox', checked: ytSynthetic ? '' : null, onchange: (e) => { ytSynthetic = e.target.checked; store.set('yt-synthetic', ytSynthetic); } }),
        'Synthetic'
      );
      const upBtn = h('button', {
        class: 'b pri',
        disabled: (!hasVideo || uploading.youtube) ? '' : null,
        onclick: uploadYouTube,
      }, uploading.youtube ? 'Uploading…' : `Upload ${assets.isShort ? 'Short' : '16:9'}`);
      left.append(sel, syn, upBtn);
    } else {
      left.append(h('button', { class: 'b pri', onclick: () => { acctOpen = true; render(); } }, 'Connect YouTube…'));
    }
    row.append(left, postedHeaderToggle('youtube'));
    bar.append(row);

    const lastUp = ep.state?.uploads?.youtube;
    if (lastUp?.videoId) {
      const notes = [
        lastUp.privacyStatus,
        lastUp.variant || (lastUp.isShort ? 'Short' : '16:9'),
        lastUp.thumbnailSet ? 'cover ✓' : lastUp.thumbnailNote,
        lastUp.captionsSet ? 'EN srt ✓' : lastUp.captionsNote,
        lastUp.zhCaptionsSet ? 'ZH srt ✓' : '',
      ].filter(Boolean).join(' · ');
      bar.append(h('div', { class: 'pub-log' },
        h('span', {}, `Uploaded: ${lastUp.videoId} (${notes})`),
        h('div', { class: 'pub-log-acts' },
          h('button', { class: 'b sm', onclick: () => fetch('/api/open', { method: 'POST', body: JSON.stringify({ url: lastUp.studioUrl }) }) }, 'Open Studio ↗'),
          h('button', { class: 'b ghost sm', onclick: () => copy(lastUp.watchUrl, 'YouTube link') }, 'Copy link'))
      ));
    }
  }

  else if (platId === 'tiktok') {
    const hasVideo = !!assets.video?.exists;
    left.append(orientBadge(assets.video?.meta, 'vertical'));
    if (ttStatus.connected) {
      const dSt = getTtDirect(ep.id);
      const directErrs = ttMode === 'direct' ? getTtDirectValidation(ep, dSt) : [];
      const modeSel = h('select', {
        class: 'api-sel',
        onchange: (e) => { ttMode = e.target.value; store.set('tt-mode', ttMode); render(); },
      },
        h('option', { value: 'direct' }, 'Direct Post'),
        h('option', { value: 'inbox' }, 'Inbox Draft (finish in TikTok app)')
      );
      modeSel.value = ttMode;
      const canPost = hasVideo && !uploading.tiktok && directErrs.length === 0;
      left.append(modeSel, h('button', {
        class: 'b pri',
        disabled: canPost ? null : '',
        title: directErrs[0] || '',
        onclick: uploadTikTok,
      }, uploading.tiktok ? 'Publishing…' : (ttMode === 'direct' ? `Publish to TikTok (${ttStatus.env})` : `Send Draft to TikTok (${ttStatus.env})`)));
    } else {
      left.append(h('button', { class: 'b pri', onclick: () => { acctOpen = true; render(); } }, 'Connect TikTok…'));
    }
    row.append(left, postedHeaderToggle('tiktok'));
    bar.append(row);

    const lastUp = ep.state?.uploads?.tiktok;
    if (lastUp?.publishId) {
      bar.append(h('div', { class: 'pub-log' },
        h('span', {}, `Submitted (${lastUp.env}): ${lastUp.publishId} · ${lastUp.mode === 'inbox' ? 'Inbox draft' : 'Direct post'} · ${lastUp.status || 'PROCESSING'} — Content may take a few minutes to process and appear on your TikTok profile.`),
        h('button', { class: 'b sm', onclick: () => checkTikTokPublishStatus(lastUp.publishId) }, 'Refresh status')
      ));
    }
  }

  else if (platId === 'meta') {
    const hasVideo = !!assets.video?.exists;
    left.append(orientBadge(assets.video?.meta, 'vertical'));
    if (metaStatus.connected) {
      if (metaStatus.igConnected) {
        left.append(h('label', { class: 'api-chk' },
          h('input', { type: 'checkbox', checked: metaIg ? '' : null, onchange: (e) => { metaIg = e.target.checked; store.set('meta-ig', metaIg); } }),
          'Instagram'));
      }
      if (metaStatus.fbConnected) {
        left.append(h('label', { class: 'api-chk' },
          h('input', { type: 'checkbox', checked: metaFb ? '' : null, onchange: (e) => { metaFb = e.target.checked; store.set('meta-fb', metaFb); } }),
          'Facebook'));
        const sel = h('select', {
          class: 'api-sel',
          onchange: (e) => { metaFbState = e.target.value; store.set('meta-fb-state', metaFbState); },
        },
          h('option', { value: 'PUBLISHED' }, 'FB: Publish'),
          h('option', { value: 'DRAFT' }, 'FB: Draft')
        );
        sel.value = metaFbState;
        left.append(sel);
      }
      left.append(h('button', {
        class: 'b pri',
        disabled: (!hasVideo || uploading.meta) ? '' : null,
        onclick: () => uploadMeta(),
      }, uploading.meta ? 'Uploading…' : 'Upload Reels to Meta'));
    } else {
      left.append(h('button', { class: 'b pri', onclick: () => { acctOpen = true; render(); } }, 'Check Meta Account…'));
    }
    row.append(left, postedHeaderToggle('meta'));
    bar.append(row);

    const lastUp = ep.state?.uploads?.meta;
    if (lastUp && (lastUp.instagram || lastUp.facebook)) {
      const parts = [
        lastUp.instagram ? `IG ${lastUp.instagram.mediaId}${lastUp.instagram.thumbnailSet ? ' (cover ✓)' : ''}` : '',
        lastUp.facebook ? `FB ${lastUp.facebook.videoId} (${lastUp.facebook.videoState}${lastUp.facebook.thumbnailSet ? ', cover ✓' : ''})` : '',
      ].filter(Boolean).join(' · ');
      bar.append(h('div', { class: 'pub-log' },
        h('span', {}, `Uploaded: ${parts}`),
        h('div', { class: 'pub-log-acts' },
          lastUp.instagram?.url ? h('button', { class: 'b sm', onclick: () => fetch('/api/open', { method: 'POST', body: JSON.stringify({ url: lastUp.instagram.url }) }) }, 'Open IG ↗') : null,
          lastUp.facebook?.url ? h('button', { class: 'b sm', onclick: () => fetch('/api/open', { method: 'POST', body: JSON.stringify({ url: lastUp.facebook.url }) }) }, 'Open FB ↗') : null)
      ));
    }
  }

  else if (platId === 'x') {
    const edits = ep.state?.edits || {};
    const hasPost = ep.xPosts?.length > 1
      ? ep.xPosts.some((p, i) => (edits[`x|Post ${i + 1} of ${ep.xPosts.length}`] ?? p).trim())
      : Boolean((edits['x|Post'] ?? ep.xPosts?.[0] ?? '').trim());
    left.append(
      assets.canSwitchVariant
        ? variantSwitcher('x.variant', assets.variant, { vertical: '▯ Vertical (9:16)', horizontal: '▭ Landscape (16:9)' })
        : orientBadge(assets.video?.meta, assets.variant)
    );
    if (xStatus.connected) {
      const label = uploading.x
        ? 'Posting to X…'
        : (ep.xPosts.length > 1 ? `Post Thread (${ep.xPosts.length}) to X` : `Post ${assets.variant === 'horizontal' ? '16:9' : '9:16'} to X`);
      left.append(h('button', {
        class: 'b pri',
        disabled: (!hasPost || uploading.x) ? '' : null,
        onclick: uploadX,
      }, label));
    } else {
      left.append(h('button', { class: 'b pri', onclick: () => { acctOpen = true; render(); } }, 'Connect X…'));
    }
    row.append(left, postedHeaderToggle('x'));
    bar.append(row);

    const lastUp = ep.state?.uploads?.x;
    if (lastUp?.tweetId) {
      const notes = [lastUp.postCount > 1 ? `${lastUp.postCount} posts` : '1 post', lastUp.mediaId ? `${lastUp.variant || 'video'} ✓` : 'text only'].join(' · ');
      bar.append(h('div', { class: 'pub-log' },
        h('span', {}, `Posted: ${lastUp.tweetId} (${notes})`),
        h('div', { class: 'pub-log-acts' },
          h('button', { class: 'b sm', onclick: () => fetch('/api/open', { method: 'POST', body: JSON.stringify({ url: lastUp.tweetUrl }) }) }, 'Open on X ↗'),
          h('button', { class: 'b ghost sm', onclick: () => copy(lastUp.tweetUrl, 'X post link') }, 'Copy link'))
      ));
    }
  }

  else if (platId === 'bilibili') {
    const hasVideo = !!assets.video?.exists;
    left.append(
      assets.canSwitchVariant
        ? variantSwitcher('bilibili.variant', assets.variant, { horizontal: '▭ Landscape (16:9)', vertical: '▯ Vertical (9:16)' })
        : orientBadge(assets.video?.meta, assets.variant)
    );
    if (!ep.files?.zhLandscape?.exists && ep.files?.zhVideo?.exists) {
      left.append(h('span', { class: 'obadge warn', title: 'No Chinese landscape row in publishing.md — uploading vertical video' }, 'No 16:9 cut (using 9:16)'));
    }
    if (biliStatus.connected) {
      left.append(h('button', {
        class: 'b pri',
        disabled: (!hasVideo || uploading.bilibili) ? '' : null,
        onclick: uploadBilibili,
      }, uploading.bilibili ? 'Uploading…' : `Upload ${assets.variant === 'horizontal' ? '16:9' : '9:16'} to Bilibili`));
    } else {
      left.append(h('button', { class: 'b pri', onclick: () => { acctOpen = true; render(); } }, 'Check Bilibili Account…'));
    }
    row.append(left, postedHeaderToggle('bilibili'));
    bar.append(row);

    const lastUp = ep.state?.uploads?.bilibili;
    if (lastUp?.bvid || lastUp?.uploadedAt) {
      bar.append(h('div', { class: 'pub-log' },
        h('span', {}, `Uploaded: ${lastUp.bvid || 'submitted'} · tid ${lastUp.tid}${lastUp.variant ? ' · ' + lastUp.variant : ''}${lastUp.coverSet ? ' · cover ✓' : ''}`),
        h('div', { class: 'pub-log-acts' },
          h('button', { class: 'b sm', onclick: () => fetch('/api/open', { method: 'POST', body: JSON.stringify({ url: lastUp.videoUrl || lastUp.studioUrl }) }) }, lastUp.bvid ? 'Open Bilibili ↗' : 'Open Studio ↗'))
      ));
    }
  }

  else if (platId === 'xhs' || platId === 'douyin') {
    const creatorUrl = platId === 'xhs' ? 'https://creator.xiaohongshu.com/publish/publish' : 'https://creator.douyin.com/creator-micro/content/upload';
    left.append(
      orientBadge(assets.video?.meta, 'vertical'),
      h('span', { class: 'status-pill' }, 'Manual web upload'),
      h('button', {
        class: 'b',
        onclick: () => fetch('/api/open', { method: 'POST', body: JSON.stringify({ url: creatorUrl }) }),
      }, `Open ${platId === 'xhs' ? '小红书' : '抖音'} Studio ↗`)
    );
    row.append(left, postedHeaderToggle(platId));
    bar.append(row);
  }

  if (errMsg) {
    bar.append(h('div', { class: 'pub-log err' },
      h('span', {}, `Error: ${errMsg}`),
      h('button', { class: 'b ghost sm', onclick: () => { delete apiErrors[`${ep.id}|${platId}`]; render(); } }, 'Dismiss')
    ));
  }

  return bar;
}

// ---------------------------------------------------------------- Overview / Publish All Tab
function renderOverviewTab() {
  const wrap = h('div');
  const readyTasks = getBatchReadyTasks();
  const liveCount = DESTS.filter(d => destStatus(d.id, ep).state === 'live').length;
  const draftCount = DESTS.filter(d => destStatus(d.id, ep).state === 'draft').length;
  const applicableCount = DESTS.filter(d => destStatus(d.id, ep).state !== 'na').length;

  // Top Hero Summary + One-Click Upload All
  const hero = h('div', { class: 'ov-hero' },
    h('div', { class: 'ov-hero-info' },
      h('h2', {}, `${liveCount} of ${applicableCount} platforms published` + (draftCount ? ` · ${draftCount} in draft` : '')),
      h('div', { class: 'ov-hero-sub' },
        readyTasks.length
          ? `Ready for one-click API upload: ${readyTasks.map(t => t.name).join(' · ')}`
          : 'All connected API platforms have been uploaded or posted. Use Manual tabs for 小红书 / 抖音 or Studio follow-ups.')
    ),
    h('div', { class: 'ov-hero-acts' },
      readyTasks.length ? h('button', {
        class: 'b pri',
        disabled: uploading.batch ? '' : null,
        onclick: uploadAllReadyApi,
      }, uploading.batch ? 'Uploading batch…' : `Upload All Ready APIs (${readyTasks.length})`) : null
    )
  );
  wrap.append(hero);

  // 7-Tab / 8-Platform Matrix
  const grid = h('div', { class: 'ov-grid' });
  const edits = ep.state?.edits || {};
  const z = ep.zh || {};
  const enCaption = [ep.title, ep.description].filter(Boolean).join('\n\n');

  const rows = [
    {
      id: 'youtube',
      name: 'YouTube',
      kind: 'Data API v3',
      tab: 'youtube',
      st: destStatus('youtube', ep),
      assets: resolvePlatformAssets('youtube', ep),
      preview: edits['youtube|Title'] ?? ep.title,
      err: apiErrors[`${ep.id}|youtube`],
      action: () => {
        const up = ep.state?.uploads?.youtube;
        if (uploading.youtube) return h('button', { class: 'b sm', disabled: '' }, 'Uploading…');
        if (up?.studioUrl) return h('button', { class: 'b sm', onclick: () => fetch('/api/open', { method: 'POST', body: JSON.stringify({ url: up.studioUrl }) }) }, 'Studio ↗');
        if (ytStatus.connected && resolvePlatformAssets('youtube', ep).video?.exists) {
          return h('button', { class: 'b sm pri', onclick: uploadYouTube }, `Upload (${ytPrivacy})`);
        }
        return null;
      },
    },
    {
      id: 'tiktok',
      name: 'TikTok',
      kind: `Content API (${ttMode})`,
      tab: 'tiktok',
      st: destStatus('tiktok', ep),
      assets: resolvePlatformAssets('tiktok', ep),
      preview: (edits['tiktok|Caption (title + description)'] ?? enCaption).split('\n')[0],
      err: apiErrors[`${ep.id}|tiktok`],
      action: () => {
        if (uploading.tiktok) return h('button', { class: 'b sm', disabled: '' }, 'Uploading…');
        if (!ep.state?.uploads?.tiktok?.publishId && ttStatus.connected && resolvePlatformAssets('tiktok', ep).video?.exists) {
          if (ttMode === 'direct') {
            return h('button', { class: 'b sm pri', onclick: () => { tab = 'tiktok'; store.set('tab', tab); render(); } }, 'Review & Publish →');
          }
          return h('button', { class: 'b sm pri', onclick: uploadTikTok }, 'Send Draft (inbox)');
        }
        return null;
      },
    },
    {
      id: 'ig',
      name: 'Instagram Reels',
      kind: 'Meta Graph API',
      tab: 'meta',
      st: destStatus('ig', ep),
      assets: resolvePlatformAssets('meta', ep),
      preview: (edits['meta|Text (title + description)'] ?? enCaption).split('\n')[0],
      err: ep.state?.uploads?.meta?.errors?.instagram || apiErrors[`${ep.id}|meta`],
      action: () => {
        const up = ep.state?.uploads?.meta?.instagram;
        if (uploading.meta) return h('button', { class: 'b sm', disabled: '' }, 'Uploading…');
        if (up?.url) return h('button', { class: 'b sm', onclick: () => fetch('/api/open', { method: 'POST', body: JSON.stringify({ url: up.url }) }) }, 'Open IG ↗');
        if (metaStatus.igConnected && resolvePlatformAssets('meta', ep).video?.exists) {
          return h('button', { class: 'b sm pri', onclick: () => uploadMeta(['instagram']) }, 'Upload IG');
        }
        return null;
      },
    },
    {
      id: 'fb',
      name: 'Facebook Reels',
      kind: `Meta Graph API (${metaFbState === 'DRAFT' ? 'Draft' : 'Publish'})`,
      tab: 'meta',
      st: destStatus('fb', ep),
      assets: resolvePlatformAssets('meta', ep),
      preview: (edits['meta|Text (title + description)'] ?? enCaption).split('\n')[0],
      err: ep.state?.uploads?.meta?.errors?.facebook || (!metaStatus.fbConnected ? '' : apiErrors[`${ep.id}|meta`]),
      action: () => {
        const up = ep.state?.uploads?.meta?.facebook;
        if (uploading.meta) return h('button', { class: 'b sm', disabled: '' }, 'Uploading…');
        if (up?.url) return h('button', { class: 'b sm', onclick: () => fetch('/api/open', { method: 'POST', body: JSON.stringify({ url: up.url }) }) }, 'Open FB ↗');
        if (metaStatus.fbConnected && resolvePlatformAssets('meta', ep).video?.exists) {
          return h('button', { class: 'b sm pri', onclick: () => uploadMeta(['facebook']) }, 'Upload FB');
        }
        return null;
      },
    },
    {
      id: 'x',
      name: 'X (Twitter)',
      kind: 'X API v2',
      tab: 'x',
      st: destStatus('x', ep),
      assets: resolvePlatformAssets('x', ep),
      preview: (edits['x|Post'] ?? edits[`x|Post 1 of ${ep.xPosts?.length}`] ?? ep.xPosts?.[0] ?? '').split('\n')[0],
      err: apiErrors[`${ep.id}|x`],
      action: () => {
        const up = ep.state?.uploads?.x;
        if (uploading.x) return h('button', { class: 'b sm', disabled: '' }, 'Posting…');
        if (up?.tweetUrl) return h('button', { class: 'b sm', onclick: () => fetch('/api/open', { method: 'POST', body: JSON.stringify({ url: up.tweetUrl }) }) }, 'Open X ↗');
        if (xStatus.connected && (ep.xPosts?.length || edits['x|Post'])) {
          return h('button', { class: 'b sm pri', onclick: uploadX }, 'Post to X');
        }
        return null;
      },
    },
    {
      id: 'bilibili',
      name: 'Bilibili',
      kind: 'biliup CLI',
      tab: 'bilibili',
      st: destStatus('bilibili', ep),
      assets: resolvePlatformAssets('bilibili', ep),
      preview: edits['bilibili|标题'] ?? z.title,
      err: apiErrors[`${ep.id}|bilibili`],
      action: () => {
        const up = ep.state?.uploads?.bilibili;
        if (uploading.bilibili) return h('button', { class: 'b sm', disabled: '' }, 'Uploading…');
        if (up?.videoUrl) return h('button', { class: 'b sm', onclick: () => fetch('/api/open', { method: 'POST', body: JSON.stringify({ url: up.videoUrl }) }) }, 'Open B站 ↗');
        if (biliStatus.connected && resolvePlatformAssets('bilibili', ep).video?.exists) {
          return h('button', { class: 'b sm pri', onclick: uploadBilibili }, 'Upload B站');
        }
        return null;
      },
    },
    {
      id: 'xhs',
      name: '小红书',
      kind: 'Manual web upload',
      tab: 'xhs',
      st: destStatus('xhs', ep),
      assets: resolvePlatformAssets('xhs', ep),
      preview: edits['xhs|标题'] ?? (z.titleXhs || z.title),
      err: (() => {
        const t = edits['xhs|标题'] ?? (z.titleXhs || z.title || '');
        return codePoints(t) > 20 ? `Title is ${codePoints(t)}/20 chars` : '';
      })(),
      action: () => h('button', {
        class: 'b sm',
        onclick: () => { tab = 'xhs'; store.set('tab', tab); render(); },
      }, 'Copy & Post →'),
    },
    {
      id: 'douyin',
      name: '抖音',
      kind: 'Manual web upload',
      tab: 'douyin',
      st: destStatus('douyin', ep),
      assets: resolvePlatformAssets('douyin', ep),
      preview: edits['douyin|作品标题'] ?? (z.titleDouyin || z.title),
      err: (() => {
        const t = edits['douyin|作品标题'] ?? (z.titleDouyin || z.title || '');
        return codePoints(t) > 30 ? `Title is ${codePoints(t)}/30 chars` : '';
      })(),
      action: () => h('button', {
        class: 'b sm',
        onclick: () => { tab = 'douyin'; store.set('tab', tab); render(); },
      }, 'Copy & Post →'),
    },
  ];

  for (const r of rows) {
    const pillCls = r.st.state === 'live' ? 'live' : r.st.state === 'draft' ? 'draft' : r.err ? 'err' : '';
    const vFile = r.assets.video;
    const card = h('div', { class: 'ov-card' },
      h('div', { class: 'ov-plat' },
        h('div', { class: 'ov-plat-name' }, r.name),
        h('div', { class: 'ov-plat-kind' }, r.kind)
      ),
      h('div', { class: 'ov-mid' },
        h('div', { class: 'ov-spec-row' },
          h('span', { class: 'status-pill ' + pillCls }, r.st.label),
          r.assets.canSwitchVariant
            ? variantSwitcher(`${r.tab}.variant`, r.assets.variant, { vertical: '▯ 9:16', horizontal: '▭ 16:9' })
            : (vFile?.exists ? orientBadge(vFile.meta, r.assets.variant) : h('span', { class: 'obadge warn' }, 'No video')),
          vFile?.exists ? h('span', { class: 'ov-detail' }, `${vFile.name} (${fileMetaText(vFile)})`) : null
        ),
        r.preview ? h('div', { class: 'ov-title-prev' }, r.preview) : null,
        r.err ? h('div', { class: 'ov-detail err' }, r.err) : (r.st.detail ? h('div', { class: 'ov-detail' }, r.st.detail) : null)
      ),
      h('div', { class: 'ov-acts' },
        r.action(),
        h('button', {
          class: 'b ghost sm',
          onclick: () => { tab = r.tab; store.set('tab', tab); render(); },
        }, 'Edit tab')
      )
    );
    grid.append(card);
  }

  wrap.append(grid);
  return wrap;
}

// ---------------------------------------------------------------- Split Platform Tabs (Sent by API vs Manual Follow-ups)
function sectionBlock(title, subtitle, ...children) {
  const kids = children.flat().filter(Boolean);
  if (!kids.length) return null;
  return h('div', { class: 'sec-block' },
    h('div', { class: 'sec-head' },
      h('div', { class: 'sec-title' }, title),
      subtitle ? h('div', { class: 'sec-sub' }, subtitle) : null
    ),
    ...kids
  );
}

function renderPlatformBody(platId) {
  const wrap = h('div');
  wrap.append(platformHeaderBar(platId));

  const fl = ep.files || {};
  const z = ep.zh || {};
  const assets = resolvePlatformAssets(platId, ep);
  const caption = [ep.title, ep.description].filter(Boolean).join('\n\n');

  if (platId === 'youtube') {
    wrap.append(
      sectionBlock(
        'Sent by API',
        'Click any text to edit inline · Uploaded automatically',
        assetStrip([
          { label: assets.isShort ? 'Video (Short)' : 'Video (16:9)', file: assets.video, role: assets.videoRole },
          { label: assets.isShort ? 'Cover (9:16)' : 'Cover (16:9)', file: assets.cover, role: assets.coverRole },
          { label: 'Captions (EN)', file: fl.srt },
          fl.zhSrt?.exists ? { label: 'Captions (ZH)', file: fl.zhSrt } : null,
        ]),
        textCard({ label: 'Title', stateKey: 'youtube|Title', text: ep.title, limit: 100 }),
        textCard({ label: 'Description', stateKey: 'youtube|Description', text: ep.description, limit: 5000 })
      ),
      sectionBlock(
        'Manual follow-up in YouTube Studio',
        'Not supported by YouTube Data API v3',
        textCard({ label: 'Related video', stateKey: 'youtube|Related video', text: ep.related, manualPrimary: true })
      )
    );
    return wrap;
  }

  if (platId === 'tiktok') {
    if (ttMode === 'direct') {
      const dSt = getTtDirect(ep.id);
      const privacyOpts = (ttCreator?.privacy_level_options && ttCreator.privacy_level_options.length)
        ? ttCreator.privacy_level_options
        : ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'];
      const directErrs = getTtDirectValidation(ep, dSt);
      const vidDur = assets.video?.meta?.duration || 0;
      const maxDur = ttCreator?.max_video_post_duration_sec || 0;

      // Creator info bar
      const creatorRow = h('div', { class: 'tt-creator-row' });
      if (ttStatus.connected) {
        if (ttCreator) {
          if (ttCreator.creator_avatar_url) {
            creatorRow.append(h('img', { class: 'tt-avatar', src: ttCreator.creator_avatar_url, alt: '' }));
          }
          creatorRow.append(
            h('div', { class: 'tt-creator-meta' },
              h('div', { class: 'tt-creator-name' }, `Posting as ${ttCreator.creator_nickname || ttCreator.creator_username || 'TikTok Creator'}`),
              h('div', { class: 'tt-creator-sub' },
                `${ttCreator.creator_username ? '@' + ttCreator.creator_username + ' · ' : ''}Max video duration: ${maxDur ? maxDur + 's' : '—'}${vidDur ? ` · Current video: ${Math.round(vidDur)}s` : ''}`
              )
            ),
            h('button', { class: 'b sm ghost', onclick: async () => { await refreshTtCreatorInfo(); render(); } }, 'Refresh creator info')
          );
        } else {
          creatorRow.append(
            h('div', { class: 'tt-creator-meta' },
              h('div', { class: 'tt-creator-name' }, ttCreatorLoading ? 'Loading TikTok creator info…' : 'Creator info not loaded'),
              ttCreatorErr ? h('div', { class: 'tt-warn-inline' }, ttCreatorErr) : null
            ),
            h('button', { class: 'b sm', onclick: async () => { await refreshTtCreatorInfo(); render(); } }, 'Fetch creator info')
          );
        }
      } else {
        creatorRow.append(
          h('div', { class: 'tt-creator-meta' },
            h('div', { class: 'tt-creator-name' }, 'Connect your TikTok account to fetch creator posting permissions'),
            h('div', { class: 'tt-creator-sub' }, 'Sign in via TikTok OAuth in Accounts before Direct Posting.')
          ),
          h('button', { class: 'b sm pri', onclick: connectTikTok }, 'Connect TikTok')
        );
      }

      // Privacy selector (NO default pre-selected)
      const privSel = h('select', {
        class: 'tt-select',
        onchange: (e) => { dSt.privacyLevel = e.target.value; render(); },
      },
        h('option', { value: '' }, 'Select privacy level…'),
        ...privacyOpts.map((opt) => {
          const disablePrivate = opt === 'SELF_ONLY' && dSt.discloseCommercial && dSt.brandContent;
          return h('option', {
            value: opt,
            disabled: disablePrivate ? '' : null,
            title: disablePrivate ? 'Branded content visibility cannot be set to private.' : '',
          }, TT_PRIVACY_LABELS[opt] || opt);
        })
      );
      privSel.value = dSt.privacyLevel;

      // Interaction toggles (ALL unchecked by default; respect creator_info disabled flags)
      const interRow = h('div', { class: 'tt-checks' },
        h('label', { class: 'tt-chk' + (ttCreator?.comment_disabled ? ' disabled' : ''), title: ttCreator?.comment_disabled ? 'Disabled in creator TikTok settings' : '' },
          h('input', {
            type: 'checkbox',
            checked: (!ttCreator?.comment_disabled && dSt.allowComment) ? '' : null,
            disabled: ttCreator?.comment_disabled ? '' : null,
            onchange: (e) => { dSt.allowComment = e.target.checked; render(); },
          }),
          'Allow Comment'
        ),
        h('label', { class: 'tt-chk' + (ttCreator?.duet_disabled ? ' disabled' : ''), title: ttCreator?.duet_disabled ? 'Disabled in creator TikTok settings' : '' },
          h('input', {
            type: 'checkbox',
            checked: (!ttCreator?.duet_disabled && dSt.allowDuet) ? '' : null,
            disabled: ttCreator?.duet_disabled ? '' : null,
            onchange: (e) => { dSt.allowDuet = e.target.checked; render(); },
          }),
          'Allow Duet'
        ),
        h('label', { class: 'tt-chk' + (ttCreator?.stitch_disabled ? ' disabled' : ''), title: ttCreator?.stitch_disabled ? 'Disabled in creator TikTok settings' : '' },
          h('input', {
            type: 'checkbox',
            checked: (!ttCreator?.stitch_disabled && dSt.allowStitch) ? '' : null,
            disabled: ttCreator?.stitch_disabled ? '' : null,
            onchange: (e) => { dSt.allowStitch = e.target.checked; render(); },
          }),
          'Allow Stitch'
        )
      );

      // Commercial Content Disclosure (OFF by default)
      const commWrap = h('div', { class: 'tt-comm' },
        h('label', { class: 'tt-toggle-row' },
          h('input', {
            type: 'checkbox',
            checked: dSt.discloseCommercial ? '' : null,
            onchange: (e) => {
              dSt.discloseCommercial = e.target.checked;
              if (!dSt.discloseCommercial) { dSt.brandOrganic = false; dSt.brandContent = false; }
              render();
            },
          }),
          h('span', { class: 'tt-toggle-title' }, 'Disclose commercial content'),
          h('span', { class: 'tt-toggle-hint' }, 'Turn on to disclose that this video promotes goods or services in exchange for something of value.')
        )
      );
      if (dSt.discloseCommercial) {
        const commChoices = h('div', { class: 'tt-comm-choices' },
          h('label', { class: 'tt-comm-opt' },
            h('input', {
              type: 'checkbox',
              checked: dSt.brandOrganic ? '' : null,
              onchange: (e) => { dSt.brandOrganic = e.target.checked; render(); },
            }),
            h('div', {},
              h('div', { class: 'tt-comm-name' }, 'Your brand'),
              h('div', { class: 'tt-comm-desc' }, 'You are promoting yourself or your own business. This content will be classified as Brand Organic.')
            )
          ),
          h('label', { class: 'tt-comm-opt' + (dSt.privacyLevel === 'SELF_ONLY' ? ' disabled' : ''), title: dSt.privacyLevel === 'SELF_ONLY' ? 'Branded content visibility cannot be set to private.' : '' },
            h('input', {
              type: 'checkbox',
              checked: dSt.brandContent ? '' : null,
              disabled: dSt.privacyLevel === 'SELF_ONLY' ? '' : null,
              onchange: (e) => {
                dSt.brandContent = e.target.checked;
                if (dSt.brandContent && dSt.privacyLevel === 'SELF_ONLY') dSt.privacyLevel = '';
                render();
              },
            }),
            h('div', {},
              h('div', { class: 'tt-comm-name' }, 'Branded content'),
              h('div', { class: 'tt-comm-desc' }, 'You are promoting another brand or a third party. This content will be classified as Branded Content.')
            )
          )
        );
        commWrap.append(commChoices);
        if (dSt.brandContent) {
          commWrap.append(h('div', { class: 'tt-label-preview' }, "Your photo/video will be labeled as 'Paid partnership'"));
        } else if (dSt.brandOrganic) {
          commWrap.append(h('div', { class: 'tt-label-preview' }, "Your photo/video will be labeled as 'Promotional content'"));
        }
      }

      // Music Usage Confirmation / Branded Content Policy declaration
      const openLink = (url) => (e) => { e.preventDefault(); fetch('/api/open', { method: 'POST', body: JSON.stringify({ url }) }); };
      const decl = h('div', { class: 'tt-declaration' });
      if (dSt.discloseCommercial && dSt.brandContent) {
        decl.append(
          'By posting, you agree to TikTok\'s ',
          h('a', { href: 'https://www.tiktok.com/legal/page/global/bc-policy/en', onclick: openLink('https://www.tiktok.com/legal/page/global/bc-policy/en') }, 'Branded Content Policy'),
          ' and ',
          h('a', { href: 'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en', onclick: openLink('https://www.tiktok.com/legal/page/global/music-usage-confirmation/en') }, 'Music Usage Confirmation'),
          '.'
        );
      } else {
        decl.append(
          'By posting, you agree to TikTok\'s ',
          h('a', { href: 'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en', onclick: openLink('https://www.tiktok.com/legal/page/global/music-usage-confirmation/en') }, 'Music Usage Confirmation'),
          '.'
        );
      }

      const directPanel = h('div', { class: 'tt-direct-card' },
        creatorRow,
        h('div', { class: 'tt-field' },
          h('div', { class: 'tt-label' }, 'Who can watch this video *'),
          privSel
        ),
        h('div', { class: 'tt-field' },
          h('div', { class: 'tt-label' }, 'Allow users to'),
          interRow
        ),
        commWrap,
        decl,
        directErrs.length ? h('div', { class: 'tt-warn-inline' }, directErrs[0]) : null,
        h('div', { class: 'tt-submit-row' },
          h('button', {
            class: 'b pri',
            disabled: (ttStatus.connected && assets.video?.exists && !uploading.tiktok && directErrs.length === 0) ? null : '',
            title: directErrs[0] || '',
            onclick: uploadTikTok,
          }, uploading.tiktok ? 'Publishing to TikTok…' : `Publish to TikTok (${ttStatus.env || ttEnv})`),
          h('span', { class: 'tt-proc-note' }, 'After posting, TikTok may take a few minutes to process and display your video.')
        )
      );

      wrap.append(
        sectionBlock(
          'TikTok Direct Post Settings',
          'Review creator permissions, privacy, interactions, and disclosure before publishing',
          directPanel
        ),
        sectionBlock(
          'Sent by API (Direct Post)',
          'Video file and editable caption sent directly via TikTok Content Posting API v2',
          assetStrip([{ label: 'Video', file: assets.video, role: 'video' }]),
          textCard({ label: 'Caption (title + description)', stateKey: 'tiktok|Caption (title + description)', text: caption, limit: 2200 })
        ),
        sectionBlock(
          'Optional follow-up in TikTok App',
          'Custom cover frame selection',
          assetStrip([{ label: 'Cover', file: assets.cover, role: 'cover', manualPrimary: true }])
        )
      );
    } else {
      wrap.append(
        sectionBlock(
          'Sent by API (Inbox Draft mode)',
          'Sends MP4 straight to your TikTok app inbox notifications for final editing',
          assetStrip([{ label: 'Video', file: assets.video, role: 'video' }])
        ),
        sectionBlock(
          'Manual follow-up in TikTok App',
          'Paste caption & pick cover when finishing the Inbox draft',
          textCard({ label: 'Caption (title + description)', stateKey: 'tiktok|Caption (title + description)', text: caption, limit: 2200, manualPrimary: true }),
          assetStrip([{ label: 'Cover', file: assets.cover, role: 'cover', manualPrimary: true }])
        )
      );
    }
    return wrap;
  }

  if (platId === 'meta') {
    wrap.append(
      sectionBlock(
        'Sent by API (Instagram & Facebook Reels)',
        metaStatus.cloudflared ? 'Video, caption, FB binary cover, and IG cloudflared cover' : 'Video, caption, and FB cover (install cloudflared for IG cover)',
        assetStrip([
          { label: 'Reel Video', file: assets.video, role: 'video' },
          { label: 'Cover', file: assets.cover, role: 'cover', note: !metaStatus.cloudflared ? 'FB only (no cloudflared)' : '' },
        ]),
        textCard({ label: 'Text (title + description)', stateKey: 'meta|Text (title + description)', text: caption, limit: 2200 })
      ),
      sectionBlock(
        'Manual follow-ups',
        'Optional poll & SRT captions in app / Meta Business Suite',
        fl.srt ? assetStrip([{ label: 'Captions (.srt)', file: fl.srt, manualPrimary: true }]) : null,
        textCard({ label: 'Poll question', stateKey: 'meta|Poll question', text: ep.poll?.question || '', manualPrimary: true }),
        textCard({ label: 'Poll option 1', stateKey: 'meta|Poll option 1', text: ep.poll?.options?.[0] || '', limit: 60, manualPrimary: true }),
        textCard({ label: 'Poll option 2', stateKey: 'meta|Poll option 2', text: ep.poll?.options?.[1] || '', limit: 60, manualPrimary: true })
      )
    );
    return wrap;
  }

  if (platId === 'x') {
    const postCards = ep.xPosts?.length
      ? ep.xPosts.map((p, i) => {
          const lbl = ep.xPosts.length > 1 ? `Post ${i + 1} of ${ep.xPosts.length}` : 'Post';
          return textCard({ label: lbl, stateKey: `x|${lbl}`, text: p, limit: 280, note: '280 = fold preview' });
        })
      : [textCard({ label: 'Post', stateKey: 'x|Post', text: '', limit: 280, note: 'No ## Post (X / Twitter) in publishing.md' })];

    wrap.append(
      sectionBlock(
        'Sent by API (X API v2)',
        'Chunked MP4 attached to 1st post + reply thread',
        assetStrip([{ label: 'Video (Post 1)', file: assets.video, role: assets.videoRole }]),
        ...postCards
      ),
      fl.srt ? sectionBlock(
        'Manual follow-up (X Media Studio)',
        'Optional .srt upload',
        assetStrip([{ label: 'Subtitles (.srt)', file: fl.srt, manualPrimary: true }])
      ) : null
    );
    return wrap;
  }

  if (platId === 'bilibili') {
    wrap.append(
      sectionBlock(
        'Sent by biliup CLI',
        'Video, 16:9/vertical cover, title, description, tags, and partition tid',
        assetStrip([
          { label: assets.variant === 'horizontal' ? 'Video (16:9 ZH)' : 'Video (9:16 ZH)', file: assets.video, role: assets.videoRole },
          { label: '封面 (Cover)', file: assets.cover, role: assets.coverRole },
        ]),
        textCard({ label: '标题', stateKey: 'bilibili|标题', text: z.title || '', limit: 80 }),
        textCard({ label: '简介 (no hashtag line)', stateKey: 'bilibili|简介 (no hashtag line)', text: z.descriptionNoTags || '', limit: 2000 }),
        textCard({ label: 'Tags (comma-separated)', stateKey: 'bilibili|Tags (comma-separated)', text: (z.tags || []).join(',') }),
        textCard({ label: '分区', stateKey: 'bilibili|分区', text: z.partition || '' })
      ),
      sectionBlock(
        'Manual follow-ups in Bilibili Studio',
        'CC subtitles & creator declaration',
        fl.zhSrt ? assetStrip([{ label: 'Chinese .srt', file: fl.zhSrt, manualPrimary: true }]) : null,
        z.statement ? textCard({ label: '创作声明', stateKey: 'bilibili|创作声明', text: z.statement, manualPrimary: true }) : null
      )
    );
    return wrap;
  }

  if (platId === 'xhs') {
    wrap.append(
      sectionBlock(
        'Manual Upload — 小红书 Creator Studio',
        'Copy path (⌘⇧G in file picker) & paste copy below',
        assetStrip([
          { label: 'Video (ZH)', file: assets.video, role: 'zhVideo', manualPrimary: true },
          { label: '封面 (3:4 / 9:16)', file: assets.cover, role: 'zhCover', manualPrimary: true },
        ]),
        textCard({ label: '标题', stateKey: 'xhs|标题', text: z.titleXhs || z.title || '', limit: 20, manualPrimary: true }),
        textCard({ label: '简介 + hashtags', stateKey: 'xhs|简介 + hashtags', text: z.description || '', limit: 1000, manualPrimary: true }),
        textCard({ label: '投票 question', stateKey: 'xhs|投票 question', text: z.poll?.question || '', manualPrimary: true }),
        textCard({ label: '投票 option 1', stateKey: 'xhs|投票 option 1', text: z.poll?.options?.[0] || '', manualPrimary: true }),
        textCard({ label: '投票 option 2', stateKey: 'xhs|投票 option 2', text: z.poll?.options?.[1] || '', manualPrimary: true }),
        z.declaration ? textCard({ label: '内容类型声明', stateKey: 'xhs|内容类型声明', text: z.declaration, manualPrimary: true }) : null
      )
    );
    return wrap;
  }

  if (platId === 'douyin') {
    wrap.append(
      sectionBlock(
        'Manual Upload — 抖音 Creator Studio',
        'Set BOTH vertical 3:4 and horizontal 4:3 covers',
        assetStrip([
          { label: 'Video (ZH)', file: assets.video, role: 'zhVideo', manualPrimary: true },
          { label: '封面 (竖 3:4)', file: assets.cover, role: 'zhCover', manualPrimary: true },
          { label: '封面 (横 4:3)', file: assets.secondaryCover, role: assets.secondaryCoverRole, manualPrimary: true },
        ]),
        textCard({ label: '作品标题', stateKey: 'douyin|作品标题', text: z.titleDouyin || z.title || '', limit: 30, manualPrimary: true }),
        textCard({ label: '作品简介 + hashtags', stateKey: 'douyin|作品简介 + hashtags', text: z.description || '', limit: 1000, manualPrimary: true }),
        textCard({
          label: '自主声明',
          stateKey: 'douyin|自主声明',
          text: z.selfDeclaration || '内容为个人观点或见解',
          note: z.selfDeclaration ? '' : 'default commentary declaration',
          manualPrimary: true,
        })
      )
    );
    return wrap;
  }

  // 'all' tab: all renders/ files as compact chips + full transcript & master fields
  const seen = new Set();
  const allFileItems = [...ep.rows.filter(r => r.exists), ...ep.others]
    .filter(r => !seen.has(r.file) && seen.add(r.file))
    .map(r => ({ label: r.label || 'Media file', file: r, manualPrimary: true }));

  wrap.append(
    sectionBlock('All Media in renders/', `${allFileItems.length} files`, assetStrip(allFileItems)),
    sectionBlock(
      'Master Copy & Transcript',
      'Read-only mirror of publishing.md & platform edits',
      textCard({ label: 'Title', stateKey: 'youtube|Title', text: ep.title, editable: false, manualPrimary: true }),
      ep.altTitle ? textCard({ label: 'Alternate title', text: ep.altTitle, editable: false, manualPrimary: true }) : null,
      textCard({ label: 'Description', stateKey: 'youtube|Description', text: ep.description, editable: false, manualPrimary: true }),
      ep.cover ? textCard({ label: 'Cover text', text: ep.cover, editable: false, manualPrimary: true }) : null,
      z.title ? textCard({ label: '中文 标题', stateKey: 'bilibili|标题', text: z.title, editable: false, manualPrimary: true }) : null,
      z.description ? textCard({ label: '中文 简介', stateKey: 'xhs|简介 + hashtags', text: z.description, editable: false, manualPrimary: true }) : null,
      ep.transcript ? textCard({ label: 'Transcript', text: ep.transcript, editable: false, manualPrimary: true }) : null
    )
  );
  return wrap;
}

// ---------------------------------------------------------------- Right Rail: Inline Video Player + Cover Preview
function renderRightRail() {
  const right = h('div', { class: 'side-r' });
  const activePlat = ['overview', 'all'].includes(tab) ? (ep.files?.video ? 'youtube' : 'bilibili') : tab;
  const assets = resolvePlatformAssets(activePlat, ep);
  const vid = assets.video?.exists ? assets.video : (ep.files?.video?.exists ? ep.files.video : ep.files?.zhVideo);
  const cov = assets.cover?.exists ? assets.cover : (ep.files?.cover?.exists ? ep.files.cover : ep.files?.zhCover);
  const cov2 = assets.secondaryCover?.exists && (!cov || assets.secondaryCover.file !== cov.file)
    ? assets.secondaryCover
    : ((['overview', 'youtube', 'all'].includes(tab) && ep.files?.landscapeCover?.exists && (!cov || ep.files.landscapeCover.file !== cov.file))
      ? ep.files.landscapeCover
      : null);

  if (!vid && !cov) return right;

  const box = h('div', { class: 'preview-box' });
  const mode = (previewMode === 'video' && vid?.exists) ? 'video' : (cov?.exists ? 'cover' : 'video');

  if (vid?.exists && cov?.exists) {
    box.append(h('div', { class: 'preview-tabs' },
      h('button', {
        type: 'button',
        class: mode === 'video' ? 'on' : '',
        onclick: () => { previewMode = 'video'; store.set('preview-mode', 'video'); render(); },
      }, '▶ Video'),
      h('button', {
        type: 'button',
        class: mode === 'cover' ? 'on' : '',
        onclick: () => { previewMode = 'cover'; store.set('preview-mode', 'cover'); render(); },
      }, 'Cover' + (cov2 ? 's' : ''))
    ));
  }

  if (mode === 'video' && vid?.exists) {
    const videoEl = h('video', {
      class: 'vid-player',
      src: '/api/file?path=' + encodeURIComponent(vid.file),
      controls: '',
      playsinline: '',
      preload: 'metadata',
      poster: cov?.exists ? '/api/file?path=' + encodeURIComponent(cov.file) : null,
    });
    box.append(
      videoEl,
      h('div', { class: 'preview-meta' },
        h('div', { class: 'preview-meta-row' },
          orientBadge(vid.meta, assets.variant),
          h('span', {}, fileMetaText(vid))
        ),
        h('div', {}, vid.name)
      )
    );
    // Compact secondary thumbnail preview beneath video so cover is always visible at a glance
    if (cov?.exists) {
      box.append(
        h('div', { style: 'border-top:1px solid var(--line);padding-top:8px;margin-top:2px;display:flex;gap:8px;align-items:center' },
          h('img', {
            src: '/api/file?path=' + encodeURIComponent(cov.file),
            alt: 'cover',
            style: 'width:46px;height:62px;object-fit:cover;border-radius:5px;border:1px solid var(--line);flex:none;cursor:pointer',
            onclick: () => { previewMode = 'cover'; store.set('preview-mode', 'cover'); render(); },
          }),
          h('div', { class: 'preview-meta', style: 'flex:1;min-width:0' },
            h('div', { style: 'font-weight:600;color:var(--ink)' }, 'Active Cover'),
            h('div', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, cov.name),
            h('div', {}, fileMetaText(cov))
          )
        )
      );
    }
  } else if (cov?.exists) {
    box.append(
      h('img', { class: 'cover', src: '/api/file?path=' + encodeURIComponent(cov.file), alt: 'cover' }),
      h('div', { class: 'preview-meta' },
        h('div', { class: 'preview-meta-row' }, orientBadge(cov.meta), h('span', {}, fileMetaText(cov))),
        h('div', {}, cov.name)
      )
    );
    if (cov2?.exists) {
      box.append(
        h('img', { class: 'cover', style: 'margin-top:6px', src: '/api/file?path=' + encodeURIComponent(cov2.file), alt: 'secondary cover' }),
        h('div', { class: 'preview-meta' },
          h('div', { class: 'preview-meta-row' }, orientBadge(cov2.meta), h('span', {}, fileMetaText(cov2))),
          h('div', {}, cov2.name)
        )
      );
    }
  }

  right.append(box);
  return right;
}

// ---------------------------------------------------------------- Format Lint Strip & Main Render
function issuesStrip() {
  const probs = ep.issues.filter(i => i.level === 'problem'), notes = ep.issues.filter(i => i.level === 'note');
  if (!ep.issues.length) return h('div', { class: 'chk ok' }, '✓ publishing.md format verified');
  const box = h('details', { class: 'chk' + (probs.length ? ' bad' : ''), open: store.get('chk-open', false) ? '' : null });
  box.addEventListener('toggle', () => store.set('chk-open', box.open));
  box.append(
    h('summary', {}, probs.length ? `${probs.length} format problem${probs.length > 1 ? 's' : ''}` : 'Format ok', notes.length ? ` · ${notes.length} note${notes.length > 1 ? 's' : ''}` : ''),
    h('ul', {}, probs.map(i => h('li', { class: 'p' }, i.msg)), notes.map(i => h('li', { class: 'n' }, i.msg)))
  );
  return box;
}

let lastTabClick = { id: '', t: 0 };

function render() {
  const main = $('#main');
  main.replaceChildren();
  if (!ep) {
    main.append(h('div', { id: 'empty' }, 'Pick an episode from the sidebar.'));
    return;
  }

  // Episode master formats summary in header
  const fl = ep.files || {};
  const hasVertVid = Boolean(fl.video?.exists || fl.zhVideo?.exists);
  const hasHorizVid = Boolean(fl.landscapeVideo?.exists || fl.zhLandscape?.exists);

  main.append(
    h('div', { class: 'head' },
      h('div', { class: 'head-title' },
        h('h1', {}, ep.name),
        h('span', { class: 'sub' }, ep.id + '/renders'),
        hasVertVid ? orientBadge((fl.video || fl.zhVideo)?.meta, 'vertical') : null,
        hasHorizVid ? orientBadge((fl.landscapeVideo || fl.zhLandscape)?.meta, 'horizontal') : null
      ),
      h('div', { class: 'btns' },
        h('button', { class: 'b', onclick: () => copy(ep.rendersDir, 'renders folder path') }, 'Copy folder'),
        h('button', { class: 'b', onclick: () => fetch('/api/reveal', { method: 'POST', body: JSON.stringify({ path: ep.rendersDir + '/publishing.md' }) }) }, 'Finder ↗'),
        accountsWidget()
      )
    ),
    issuesStrip(),
    h('div', { class: 'tabs', title: 'Double-click a platform tab to toggle Posted ✓' },
      TABS.map(p => {
        const st = ['overview', 'all'].includes(p.id) ? { live: false, draft: false } : tabStatus(p.id);
        const assets = !['overview', 'all'].includes(p.id) ? resolvePlatformAssets(p.id, ep) : null;
        const orientTag = assets?.canSwitchVariant ? (assets.variant === 'horizontal' ? '16:9' : '9:16') : '';
        return h('button', {
          class: 'tab' + (p.id === tab ? ' on' : '') + (st.live ? ' posted' : st.draft ? ' drafted' : ''),
          onclick: () => {
            const now = Date.now(), dbl = lastTabClick.id === p.id && now - lastTabClick.t < 420;
            lastTabClick = { id: p.id, t: dbl ? 0 : now };
            if (dbl && !['overview', 'all'].includes(p.id)) { toggleDone(p.id); return; }
            if (p.id !== tab) {
              tab = p.id;
              store.set('tab', tab);
              render();
            }
          },
        },
          p.name,
          orientTag ? h('span', { class: 'tab-o' }, orientTag) : null,
          st.live ? h('span', { class: 'tick' }, '✓') : (st.draft ? h('span', { class: 'dtick', title: 'Draft uploaded' }, '●') : null)
        );
      })
    )
  );

  const leftCol = tab === 'overview' ? renderOverviewTab() : renderPlatformBody(tab);
  const rightCol = renderRightRail();
  main.append(h('div', { class: 'cols' }, leftCol, rightCol));
}

// ---------------------------------------------------------------- Sidebar Episode List, Filter & Platform Dots
const MONTH = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
const DAY = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

function sortedEpisodes() {
  const list = [...episodes];
  if (sortMode === 'created') list.sort((a, b) => b.created - a.created);
  else if (sortMode === 'updated') list.sort((a, b) => b.mtime - a.mtime);
  else if (sortMode === 'name') list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  else {
    const order = [];
    episodes.forEach(e => { if (!order.includes(e.group)) order.push(e.group); });
    list.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || b.mtime - a.mtime);
  }
  return list;
}

function renderFilterButtons() {
  document.querySelectorAll('#filter button[data-filter]').forEach(btn => {
    btn.classList.toggle('on', btn.dataset.filter === filterMode);
  });
}

function renderEpisodes() {
  renderFilterButtons();
  const q = $('#search').value.trim().toLowerCase();
  const nav = $('#episodes');
  nav.replaceChildren();

  const unpubCount = episodes.filter(e => !isEpisodeFullyPublished(e)).length;
  const countEl = $('#ep-count');
  if (countEl) countEl.textContent = `${unpubCount} active / ${episodes.length}`;

  const filtered = sortedEpisodes().filter(e => {
    if (q && !e.id.toLowerCase().includes(q)) return false;
    if (filterMode === 'unpublished' && e.id !== current && isEpisodeFullyPublished(e)) return false;
    return true;
  });

  if (!filtered.length) {
    nav.append(h('div', { style: 'padding:20px 12px;color:var(--mute);font-size:12.5px;text-align:center' },
      filterMode === 'unpublished' ? 'All matching episodes are published!' : 'No matching episodes.'));
    return;
  }

  let lastGrp = null;
  for (const e of filtered) {
    const t = sortMode === 'updated' ? e.mtime : e.created;
    const g = sortMode === 'folder' ? (e.group || 'top level') : sortMode === 'name' ? null : MONTH(t);
    if (g && g !== lastGrp) { nav.append(h('div', { class: 'grp' }, g)); lastGrp = g; }

    const dots = h('div', { class: 'ep-dots' },
      DESTS.map(d => {
        const st = destStatus(d.id, e);
        const cls = st.state === 'live' ? ' live' : st.state === 'draft' ? ' draft' : st.state === 'na' ? ' na' : '';
        return h('span', { class: 'pdot' + cls, title: `${d.name}: ${st.label}` }, d.short);
      })
    );

    const row = h('button', {
      class: 'ep' + (e.id === current ? ' on' : ''),
      title: e.id,
      onclick: () => open(e.id),
    },
      h('div', { class: 'ep-top' },
        h('span', { class: 'n' }, e.name),
        sortMode !== 'folder' && sortMode !== 'name' ? h('span', { class: 'd' }, DAY(t)) : null
      ),
      h('div', { class: 'ep-bot' },
        dots,
        e.hasLandscape ? h('span', { class: 'ep-orient', title: 'Has both vertical & landscape cuts' }, '▯+▭') : null
      )
    );
    nav.append(row);
  }
}

async function open(id) {
  if (!id) return;
  current = id;
  store.set('last', id);
  renderEpisodes();
  ep = await api('/api/episode?id=' + encodeURIComponent(id));
  doneMap[id] = ep.state.done || {};
  uploadsMap[id] = ep.state.uploads || {};
  syncEpisodeSummary(id);
  if (!ep.title && !ep.description && ep.zh && !['overview', 'bilibili', 'xhs', 'douyin', 'all'].includes(tab)) {
    tab = 'overview';
  }
  render();
  renderEpisodes();
}

// ---------------------------------------------------------------- Boot
if (!URL_PARAMS.get('shot')) {
  try { new EventSource('/api/alive'); } catch {}
}

(async () => {
  [episodes] = await Promise.all([
    api('/api/episodes'),
    refreshYtStatus(),
    refreshXStatus(),
    refreshMetaStatus(),
    refreshTtStatus(),
    refreshBiliStatus(),
  ]);
  episodes.forEach(e => {
    doneMap[e.id] = e.done || {};
    uploadsMap[e.id] = e.uploads || {};
  });

  $('#search').addEventListener('input', renderEpisodes);
  document.querySelectorAll('#filter button[data-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      filterMode = btn.dataset.filter;
      store.set('filter-mode', filterMode);
      renderEpisodes();
    });
  });

  const sel = $('#sort');
  if (![...sel.options].some(o => o.value === sortMode)) sortMode = 'created';
  sel.value = sortMode;
  sel.addEventListener('change', () => {
    sortMode = sel.value;
    store.set('sort', sortMode);
    renderEpisodes();
  });

  // Left sidebar collapse / restore toggle (persisted + Cmd+\ shortcut)
  const applySideHidden = (hidden) => {
    document.body.classList.toggle('side-hidden', !!hidden);
    store.set('side-hidden', !!hidden);
  };
  applySideHidden(store.get('side-hidden', false));
  $('#side-hide')?.addEventListener('click', () => applySideHidden(true));
  $('#side-show')?.addEventListener('click', () => applySideHidden(false));
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
      e.preventDefault();
      applySideHidden(!document.body.classList.contains('side-hidden'));
    }
  });

  renderEpisodes();
  const reqEp = URL_PARAMS.get('ep');
  const last = reqEp || store.get('last', null);
  open(episodes.find(e => e.id === last) ? last : episodes[0]?.id);
})();
