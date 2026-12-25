// Official X (Twitter) API v2 uploader for Publisher (zero external npm deps).
// Reads/updates OAuth 2.0 User Context credentials in ~/.config/ding-publisher/x_credentials.json (mode 600).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CFG_DIR = path.join(os.homedir(), '.config', 'ding-publisher');
const CREDS_PATH = path.join(CFG_DIR, 'x_credentials.json');
const DEFAULT_REDIRECT = 'http://127.0.0.1:4400/api/x/callback';
const SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'media.write', 'offline.access'].join(' ');
const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB chunks for /2/media/upload/{id}/append

const pendingPkce = new Map(); // state -> { verifier, createdAt }

function readCreds() {
  if (!fs.existsSync(CREDS_PATH)) return null;
  try { return JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8')); } catch { return null; }
}

function saveCreds(creds) {
  fs.mkdirSync(CFG_DIR, { recursive: true, mode: 0o700 });
  const tmp = CREDS_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(creds, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, CREDS_PATH);
}

function basicAuthHeader(creds) {
  return 'Basic ' + Buffer.from(`${creds.client_id}:${creds.client_secret}`).toString('base64');
}

export function xStatus() {
  const c = readCreds();
  return {
    configured: Boolean(c?.client_id && c?.client_secret),
    connected: Boolean(c?.access_token || c?.refresh_token),
    account: c?.account || '',
    expiresAt: c?.expires_at || null,
  };
}

export function xAuthUrl() {
  const c = readCreds();
  if (!c?.client_id || !c?.client_secret) throw new Error('Missing ~/.config/ding-publisher/x_credentials.json');
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');
  pendingPkce.set(state, { verifier, createdAt: Date.now() });
  // prune stale states (> 15 min)
  for (const [k, v] of pendingPkce) if (Date.now() - v.createdAt > 15 * 60 * 1000) pendingPkce.delete(k);

  const u = new URL('https://x.com/i/oauth2/authorize');
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', c.client_id);
  u.searchParams.set('redirect_uri', c.redirect_uri || DEFAULT_REDIRECT);
  u.searchParams.set('scope', SCOPES);
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

export async function xExchangeCode(code, state) {
  const c = readCreds();
  if (!c?.client_id || !c?.client_secret) throw new Error('Missing X credentials');
  const entry = pendingPkce.get(state);
  if (!entry) throw new Error('Invalid or expired OAuth state — click Connect X again.');
  pendingPkce.delete(state);

  const body = new URLSearchParams({
    code,
    grant_type: 'authorization_code',
    client_id: c.client_id,
    redirect_uri: c.redirect_uri || DEFAULT_REDIRECT,
    code_verifier: entry.verifier,
  });
  const r = await fetch('https://api.x.com/2/oauth2/token', {
    method: 'POST',
    headers: {
      Authorization: basicAuthHeader(c),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  const data = await r.json();
  if (!r.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `X token exchange failed (${r.status})`);
  }
  const merged = {
    ...c,
    access_token: data.access_token,
    refresh_token: data.refresh_token || c.refresh_token,
    scope: data.scope || c.scope || '',
    expires_at: Date.now() + (data.expires_in || 7200) * 1000 - 60000,
  };
  saveCreds(merged);
  return merged;
}

async function refreshAccessToken(c) {
  if (!c?.refresh_token) throw new Error('X refresh token missing — click Connect X to sign in again.');
  const body = new URLSearchParams({
    refresh_token: c.refresh_token,
    grant_type: 'refresh_token',
    client_id: c.client_id,
  });
  const r = await fetch('https://api.x.com/2/oauth2/token', {
    method: 'POST',
    headers: {
      Authorization: basicAuthHeader(c),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  const data = await r.json();
  if (!r.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `X token refresh failed (${r.status})`);
  }
  const updated = {
    ...c,
    access_token: data.access_token,
    refresh_token: data.refresh_token || c.refresh_token, // X rotates refresh_token on every refresh
    scope: data.scope || c.scope || '',
    expires_at: Date.now() + (data.expires_in || 7200) * 1000 - 60000,
  };
  saveCreds(updated);
  return updated.access_token;
}

async function getAccessToken(forceRefresh = false) {
  const c = readCreds();
  if (!c?.client_id || !c?.client_secret) throw new Error('Missing ~/.config/ding-publisher/x_credentials.json');
  if (!c.access_token && !c.refresh_token) throw new Error('X not connected yet — click Connect X first.');
  if (!forceRefresh && c.access_token && (!c.expires_at || Date.now() < c.expires_at)) {
    return c.access_token;
  }
  return refreshAccessToken(c);
}

async function xFetch(url, makeInit) {
  let token = await getAccessToken(false);
  let res = await fetch(url, makeInit(token));
  if (res.status === 401) {
    token = await getAccessToken(true);
    res = await fetch(url, makeInit(token));
  }
  return res;
}

async function uploadVideoToX(videoPath) {
  const buf = fs.readFileSync(videoPath);
  const mediaType = /\.mov$/i.test(videoPath) ? 'video/quicktime' : 'video/mp4';

  // 1. Initialize
  const initRes = await xFetch('https://api.x.com/2/media/upload/initialize', (token) => ({
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      media_type: mediaType,
      total_bytes: buf.length,
      media_category: 'tweet_video',
    }),
  }));
  const initData = await initRes.json().catch(() => ({}));
  if (!initRes.ok) {
    throw new Error(`X media init failed (${initRes.status}): ${JSON.stringify(initData).slice(0, 300)}`);
  }
  const mediaId = initData.data?.id || initData.id;
  if (!mediaId) throw new Error('X media init did not return a media ID.');

  // 2. Append chunks (4 MB each)
  const totalChunks = Math.ceil(buf.length / CHUNK_SIZE);
  const filename = path.basename(videoPath);
  for (let i = 0; i < totalChunks; i++) {
    const chunk = buf.subarray(i * CHUNK_SIZE, Math.min((i + 1) * CHUNK_SIZE, buf.length));
    const appendRes = await xFetch(`https://api.x.com/2/media/upload/${encodeURIComponent(mediaId)}/append`, (token) => {
      const form = new FormData();
      form.append('segment_index', String(i));
      form.append('media', new Blob([chunk], { type: mediaType }), filename);
      return {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      };
    });
    if (!appendRes.ok) {
      const errText = await appendRes.text().catch(() => '');
      throw new Error(`X media append chunk ${i + 1}/${totalChunks} failed (${appendRes.status}): ${errText.slice(0, 300)}`);
    }
  }

  // 3. Finalize
  const finRes = await xFetch(`https://api.x.com/2/media/upload/${encodeURIComponent(mediaId)}/finalize`, (token) => ({
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
  }));
  const finData = await finRes.json().catch(() => ({}));
  if (!finRes.ok) {
    throw new Error(`X media finalize failed (${finRes.status}): ${JSON.stringify(finData).slice(0, 300)}`);
  }

  // 4. Poll processing status until succeeded
  let proc = finData.data?.processing_info || finData.processing_info;
  const deadline = Date.now() + 5 * 60 * 1000;
  while (proc && proc.state !== 'succeeded') {
    if (proc.state === 'failed') {
      const msg = proc.error?.message || proc.error?.name || JSON.stringify(proc.error || proc);
      throw new Error(`X video processing failed: ${msg}`);
    }
    if (Date.now() > deadline) throw new Error('Timed out waiting for X video processing.');
    const waitMs = Math.min(15, Math.max(2, Number(proc.check_after_secs || 3))) * 1000;
    await new Promise(r => setTimeout(r, waitMs));
    const stRes = await xFetch(
      `https://api.x.com/2/media/upload?command=STATUS&media_id=${encodeURIComponent(mediaId)}`,
      (token) => ({ method: 'GET', headers: { Authorization: `Bearer ${token}` } })
    );
    const stData = await stRes.json().catch(() => ({}));
    if (!stRes.ok) {
      throw new Error(`X media status check failed (${stRes.status}): ${JSON.stringify(stData).slice(0, 300)}`);
    }
    proc = stData.data?.processing_info || stData.processing_info;
  }

  return mediaId;
}

export async function uploadEpisodeToX(ep, { posts = [], attachVideo = true, videoRole = 'video' } = {}) {
  const cleanPosts = (posts.length ? posts : (ep.xPosts || [])).map(s => String(s || '').trim()).filter(Boolean);
  if (!cleanPosts.length) throw new Error('No X post text found — add a ## Post (X / Twitter) section or edit the Post card first.');

  let mediaId = null;
  if (attachVideo) {
    const vid = (videoRole === 'landscapeVideo' && ep.files?.landscapeVideo?.exists) ? ep.files.landscapeVideo : ep.files?.video;
    if (!vid?.exists) throw new Error('No Delivery video file found on disk.');
    mediaId = await uploadVideoToX(vid.file);
  }

  const tweetIds = [];
  let prevId = null;
  for (let i = 0; i < cleanPosts.length; i++) {
    const payload = { text: cleanPosts[i] };
    if (i === 0 && mediaId) payload.media = { media_ids: [mediaId] };
    if (prevId) payload.reply = { in_reply_to_tweet_id: prevId };

    const tRes = await xFetch('https://api.x.com/2/tweets', (token) => ({
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    }));
    const tData = await tRes.json().catch(() => ({}));
    if (!tRes.ok || !tData.data?.id) {
      throw new Error(`X post ${i + 1}/${cleanPosts.length} failed (${tRes.status}): ${JSON.stringify(tData).slice(0, 300)}`);
    }
    prevId = tData.data.id;
    tweetIds.push(prevId);
  }

  const handle = (readCreds()?.account || 'i').replace(/^@/, '');
  return {
    tweetIds,
    tweetId: tweetIds[0],
    tweetUrl: `https://x.com/${handle}/status/${tweetIds[0]}`,
    mediaId,
    postCount: tweetIds.length,
  };
}
