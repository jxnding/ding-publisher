// Official TikTok Content Posting API v2 uploader for Ding Publisher (zero external npm deps).
// Reads client_key/client_secret from ~/.config/ding-publisher/ (or ~/.config/ding-publisher/ if present)
// and stores OAuth tokens locally with mode 600.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function resolveConfigDir() {
  if (process.env.PUBLISHER_CONFIG_DIR) return path.resolve(process.env.PUBLISHER_CONFIG_DIR);
  const foodieDir = path.join(os.homedir(), '.config', 'ding-publisher');
  const dingDir = path.join(os.homedir(), '.config', 'ding-publisher');
  if (fs.existsSync(path.join(dingDir, 'tiktok_credentials.json'))) return dingDir;
  if (fs.existsSync(path.join(foodieDir, 'tiktok_credentials.json'))) return foodieDir;
  return dingDir;
}
const CFG_DIR = resolveConfigDir();
const CREDS_PATH = path.join(CFG_DIR, 'tiktok_credentials.json');
const TOKEN_PATH = path.join(CFG_DIR, 'tiktok_token.json');
const DEFAULT_REDIRECT = 'http://127.0.0.1:4400/api/tiktok/callback';
const SCOPES = 'user.info.basic,video.upload,video.publish';
const SINGLE_CHUNK_MAX = 64 * 1024 * 1024;
const MULTI_CHUNK_SIZE = 10 * 1024 * 1024;

const pendingStates = new Map(); // state -> { env, createdAt }

function readCreds() {
  if (!fs.existsSync(CREDS_PATH)) return null;
  try { return JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8')); } catch { return null; }
}

function readTokens() {
  if (!fs.existsSync(TOKEN_PATH)) return {};
  try { return JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8')); } catch { return {}; }
}

function saveTokens(toks) {
  fs.mkdirSync(CFG_DIR, { recursive: true, mode: 0o700 });
  const tmp = TOKEN_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(toks, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, TOKEN_PATH);
}

function pickEnv(requested) {
  const c = readCreds();
  if (requested === 'production' && c?.production?.client_key) return 'production';
  if (requested === 'sandbox' && c?.sandbox?.client_key) return 'sandbox';
  if (c?.sandbox?.client_key) return 'sandbox';
  if (c?.production?.client_key) return 'production';
  return 'sandbox';
}

function getAppCfg(env) {
  const c = readCreds();
  if (!c) return null;
  const sub = c[env] || c.sandbox || c.production || c;
  return sub?.client_key && sub?.client_secret ? sub : null;
}

export function tiktokStatus(requestedEnv) {
  const c = readCreds();
  const toks = readTokens();
  const env = pickEnv(requestedEnv || toks.defaultEnv);
  const cfg = getAppCfg(env);
  const tok = toks[env] || null;
  return {
    configured: Boolean(cfg),
    connected: Boolean(tok?.access_token || tok?.refresh_token),
    env,
    availableEnvs: ['sandbox', 'production'].filter(k => Boolean(c?.[k]?.client_key)),
    appName: cfg?.name || '',
    expiresAt: tok?.expires_at || null,
  };
}

export function tiktokAuthUrl(requestedEnv, { pkceFormat = 'hex' } = {}) {
  const env = pickEnv(requestedEnv);
  const cfg = getAppCfg(env);
  if (!cfg) throw new Error('Missing ~/.config/ding-publisher/tiktok_credentials.json');
  const verifier = crypto.randomBytes(48).toString('base64url'); // 64 unreserved chars
  const digestFmt = pkceFormat === 'base64url' ? 'base64url' : 'hex';
  const challenge = crypto.createHash('sha256').update(verifier).digest(digestFmt);
  const state = crypto.randomBytes(16).toString('hex');
  pendingStates.set(state, { env, verifier, createdAt: Date.now() });
  for (const [k, v] of pendingStates) if (Date.now() - v.createdAt > 15 * 60 * 1000) pendingStates.delete(k);

  const redirectUri = cfg.redirect_uri || DEFAULT_REDIRECT;
  return (
    'https://www.tiktok.com/v2/auth/authorize/' +
    `?client_key=${encodeURIComponent(cfg.client_key)}` +
    `&response_type=code` +
    `&scope=${SCOPES}` +
    `&redirect_uri=${redirectUri}` +
    `&state=${state}` +
    `&code_challenge=${challenge}` +
    `&code_challenge_method=S256`
  );
}

export async function tiktokExchangeCode(code, state) {
  const entry = pendingStates.get(state);
  if (!entry) throw new Error('Invalid or expired TikTok OAuth state — click Connect TikTok again.');
  pendingStates.delete(state);
  const env = entry.env;
  const cfg = getAppCfg(env);
  if (!cfg) throw new Error(`Missing TikTok ${env} credentials.`);

  const body = new URLSearchParams({
    client_key: cfg.client_key,
    client_secret: cfg.client_secret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: cfg.redirect_uri || DEFAULT_REDIRECT,
    code_verifier: entry.verifier,
  });
  const r = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) {
    throw new Error(data.error_description || data.error?.message || data.error || `TikTok token exchange failed (${r.status})`);
  }
  const toks = readTokens();
  toks.defaultEnv = env;
  toks[env] = {
    ...(toks[env] || {}),
    ...data,
    expires_at: Date.now() + (data.expires_in || 86400) * 1000 - 60000,
  };
  saveTokens(toks);
  return { env, openId: data.open_id || '' };
}

async function getAccessToken(env, forceRefresh = false) {
  const cfg = getAppCfg(env);
  const toks = readTokens();
  const tok = toks[env];
  if (!cfg || !tok?.refresh_token) {
    throw new Error(`TikTok (${env}) not connected yet — click Connect TikTok first.`);
  }
  if (!forceRefresh && tok.access_token && tok.expires_at && Date.now() < tok.expires_at) {
    return tok.access_token;
  }

  const body = new URLSearchParams({
    client_key: cfg.client_key,
    client_secret: cfg.client_secret,
    grant_type: 'refresh_token',
    refresh_token: tok.refresh_token,
  });
  const r = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) {
    throw new Error(data.error_description || data.error?.message || data.error || `TikTok token refresh failed (${r.status})`);
  }
  toks[env] = {
    ...tok,
    ...data,
    refresh_token: data.refresh_token || tok.refresh_token,
    expires_at: Date.now() + (data.expires_in || 86400) * 1000 - 60000,
  };
  saveTokens(toks);
  return toks[env].access_token;
}

export async function tiktokCreatorInfo(requestedEnv) {
  const toks = readTokens();
  const env = pickEnv(requestedEnv || toks.defaultEnv);
  const token = await getAccessToken(env);
  const r = await fetch('https://open.tiktokapis.com/v2/post/publish/creator_info/query/', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: '{}',
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || (data.error?.code && data.error.code !== 'ok')) {
    const msg = data.error?.message || data.error?.code || `TikTok creator_info query failed (${r.status})`;
    throw new Error(msg);
  }
  return { env, ...(data.data || {}) };
}

export async function tiktokPublishStatus(publishId, requestedEnv) {
  if (!publishId) throw new Error('Missing publishId');
  const toks = readTokens();
  const env = pickEnv(requestedEnv || toks.defaultEnv);
  const token = await getAccessToken(env);
  const r = await fetch('https://open.tiktokapis.com/v2/post/publish/status/fetch/', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify({ publish_id: publishId }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || (data.error?.code && data.error.code !== 'ok')) {
    throw new Error(data.error?.message || data.error?.code || `Status fetch failed (${r.status})`);
  }
  return { env, publishId, ...(data.data || {}) };
}

export async function uploadEpisodeToTikTok(ep, {
  env: reqEnv,
  mode = 'inbox',
  caption = '',
  privacyLevel = '',
  allowComment = false,
  allowDuet = false,
  allowStitch = false,
  brandContentToggle = false,
  brandOrganicToggle = false,
  videoCoverTimestampMs = null,
} = {}) {
  const toks = readTokens();
  const env = pickEnv(reqEnv || toks.defaultEnv);
  const token = await getAccessToken(env);
  const vid = ep.files?.video;
  if (!vid?.exists) throw new Error('No Delivery video file found on disk.');

  const isDirect = mode === 'direct';
  if (isDirect) {
    if (!privacyLevel) {
      throw new Error('Please explicitly select a TikTok Privacy Level before publishing.');
    }
    if (brandContentToggle && privacyLevel === 'SELF_ONLY') {
      throw new Error('Branded content visibility cannot be set to private (Only me).');
    }
  }

  const videoBuf = fs.readFileSync(vid.file);
  const videoSize = videoBuf.length;
  const single = videoSize <= SINGLE_CHUNK_MAX;
  const chunkSize = single ? videoSize : MULTI_CHUNK_SIZE;
  const totalChunks = single ? 1 : Math.floor(videoSize / chunkSize);

  const initUrl = isDirect
    ? 'https://open.tiktokapis.com/v2/post/publish/video/init/'
    : 'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/';

  const payload = {
    source_info: {
      source: 'FILE_UPLOAD',
      video_size: videoSize,
      chunk_size: chunkSize,
      total_chunk_count: totalChunks,
    },
  };
  if (isDirect) {
    payload.post_info = {
      title: (caption || ep.title || ep.id).slice(0, 2200),
      privacy_level: privacyLevel,
      disable_duet: !allowDuet,
      disable_comment: !allowComment,
      disable_stitch: !allowStitch,
      brand_content_toggle: Boolean(brandContentToggle),
      brand_organic_toggle: Boolean(brandOrganicToggle),
    };
    if (typeof videoCoverTimestampMs === 'number' && videoCoverTimestampMs >= 0) {
      payload.post_info.video_cover_timestamp_ms = Math.round(videoCoverTimestampMs);
    }
  }

  // 1. Initialize upload
  const initRes = await fetch(initUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify(payload),
  });
  const initData = await initRes.json().catch(() => ({}));
  if (!initRes.ok || (initData.error?.code && initData.error.code !== 'ok')) {
    const msg = initData.error?.message || initData.error?.code || JSON.stringify(initData).slice(0, 300);
    throw new Error(`TikTok upload init failed (${initRes.status}): ${msg}`);
  }
  const publishId = initData.data?.publish_id;
  const uploadUrl = initData.data?.upload_url;
  if (!publishId || !uploadUrl) throw new Error('TikTok did not return publish_id / upload_url.');

  // 2. PUT video bytes in chunks
  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize;
    const endExcl = i === totalChunks - 1 ? videoSize : (i + 1) * chunkSize;
    const chunk = videoBuf.subarray(start, endExcl);
    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Range': `bytes ${start}-${endExcl - 1}/${videoSize}`,
        'Content-Length': String(chunk.length),
      },
      body: chunk,
    });
    if (!putRes.ok && putRes.status !== 201 && putRes.status !== 206) {
      const errText = await putRes.text().catch(() => '');
      throw new Error(`TikTok chunk ${i + 1}/${totalChunks} upload failed (${putRes.status}): ${errText.slice(0, 300)}`);
    }
  }

  // 3. Best-effort status check
  let status = 'PROCESSING_UPLOAD';
  try {
    const stRes = await fetch('https://open.tiktokapis.com/v2/post/publish/status/fetch/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({ publish_id: publishId }),
    });
    const stData = await stRes.json().catch(() => ({}));
    if (stData.data?.status) status = stData.data.status;
  } catch {}

  return {
    publishId,
    env,
    mode: isDirect ? 'direct' : 'inbox',
    status,
  };
}
