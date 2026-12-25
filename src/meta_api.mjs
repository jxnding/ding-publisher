// Official Meta Graph API uploader for Instagram Reels & Facebook Page Reels (zero external npm deps).
// Reads credentials from ~/.config/ding-publisher/meta_credentials.json (mode 600).
// Uses direct binary resumable uploads to rupload.facebook.com for video,
// direct binary POST /{video_id}/thumbnails for Facebook covers,
// and an ephemeral cloudflared HTTPS tunnel (torn down right after publish) for Instagram cover_url.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const CFG_DIR = path.join(os.homedir(), '.config', 'ding-publisher');
const CREDS_PATH = path.join(CFG_DIR, 'meta_credentials.json');
const GRAPH_VER = 'v21.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VER}`;
const CLOUDFLARED_BINS = ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', 'cloudflared'];

function findCloudflared() {
  for (const b of CLOUDFLARED_BINS) {
    if (b === 'cloudflared' || fs.existsSync(b)) return b;
  }
  return null;
}

function readCreds() {
  if (!fs.existsSync(CREDS_PATH)) return null;
  try { return JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8')); } catch { return null; }
}

export function metaStatus() {
  const c = readCreds();
  const igConnected = Boolean(c?.ig_user_id && (c?.user_access_token || c?.page_access_token));
  const fbConnected = Boolean(c?.page_id && c?.page_access_token);
  return {
    configured: Boolean(c?.app_id && (c?.user_access_token || c?.page_access_token)),
    connected: igConnected || fbConnected,
    igConnected,
    fbConnected,
    igUsername: c?.ig_username || '',
    pageName: c?.page_name || '',
    cloudflared: Boolean(findCloudflared()),
  };
}

async function graphPostForm(url, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const msg = data.error?.error_user_msg || data.error?.message || JSON.stringify(data).slice(0, 300);
    throw new Error(`Meta API error (${res.status}): ${msg}`);
  }
  return data;
}

function ensureJpegFile(srcPath) {
  if (/\.jpe?g$/i.test(srcPath)) return { jpgPath: srcPath, temp: false };
  const tmpPath = path.join(os.tmpdir(), `foodie_ig_cover_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.jpg`);
  execFileSync('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '92', srcPath, '--out', tmpPath], {
    stdio: 'ignore',
    timeout: 15000,
  });
  return { jpgPath: tmpPath, temp: true };
}

// Serve a single JPEG over an ephemeral trycloudflare.com HTTPS URL for the duration of fn(coverUrl),
// then immediately tear down the tunnel, HTTP server, and temp JPEG.
async function withTempCoverUrl(coverPath, fn) {
  const bin = findCloudflared();
  if (!coverPath || !fs.existsSync(coverPath) || !bin) return fn(null, !bin ? 'cloudflared not installed' : '');

  let jpgInfo = null;
  let server = null;
  let tunnel = null;
  try {
    jpgInfo = ensureJpegFile(coverPath);
    const jpgBuf = fs.readFileSync(jpgInfo.jpgPath);
    const secret = crypto.randomBytes(16).toString('hex') + '.jpg';

    server = http.createServer((req, res) => {
      if (req.url === '/' + secret) {
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': String(jpgBuf.length), 'Cache-Control': 'no-store' });
        return res.end(jpgBuf);
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();

    const tunnelUrl = await new Promise((resolve, reject) => {
      tunnel = spawn(bin, ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; reject(new Error('cloudflared tunnel timed out')); }
      }, 20000);
      const onData = (chunk) => {
        const s = String(chunk);
        const m = s.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (m && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(m[0]);
        }
      };
      tunnel.stdout.on('data', onData);
      tunnel.stderr.on('data', onData);
      tunnel.once('error', (err) => {
        if (!settled) { settled = true; clearTimeout(timer); reject(err); }
      });
      tunnel.once('exit', (code) => {
        if (!settled) { settled = true; clearTimeout(timer); reject(new Error(`cloudflared exited (${code})`)); }
      });
    });

    // Brief pause so Cloudflare edge DNS/routing is ready before Meta's crawler fetches cover_url
    await new Promise(r => setTimeout(r, 2000));
    return await fn(`${tunnelUrl}/${secret}`, '');
  } catch (e) {
    // Fall back to publishing without cover_url if tunnel failed
    return await fn(null, `Cover tunnel failed: ${e.message || e}`);
  } finally {
    if (tunnel && !tunnel.killed) { try { tunnel.kill('SIGTERM'); } catch {} }
    if (server) { try { server.close(); } catch {} }
    if (jpgInfo?.temp) { try { fs.unlinkSync(jpgInfo.jpgPath); } catch {} }
  }
}

async function uploadReelToInstagram(c, videoBuf, caption, coverPath) {
  const token = c.user_access_token || c.page_access_token;
  if (!c.ig_user_id || !token) throw new Error('Instagram credentials missing in meta_credentials.json');

  return withTempCoverUrl(coverPath, async (coverUrl, coverNote) => {
    // 1. Create resumable Reel container
    const initParams = {
      upload_type: 'resumable',
      media_type: 'REELS',
      caption: (caption || '').slice(0, 2200),
      access_token: token,
    };
    if (coverUrl) initParams.cover_url = coverUrl;
    const initData = await graphPostForm(`${GRAPH_BASE}/${encodeURIComponent(c.ig_user_id)}/media`, initParams);
    const containerId = initData.id;
    const uploadUri = initData.uri || `https://rupload.facebook.com/ig-api-upload/${GRAPH_VER}/${containerId}`;
    if (!containerId) throw new Error('Instagram did not return a container ID.');

    // 2. Upload MP4 bytes directly to rupload.facebook.com
    const upRes = await fetch(uploadUri, {
      method: 'POST',
      headers: {
        Authorization: `OAuth ${token}`,
        offset: '0',
        file_size: String(videoBuf.length),
        'Content-Type': 'application/octet-stream',
      },
      body: videoBuf,
    });
    const upData = await upRes.json().catch(() => ({}));
    if (!upRes.ok || upData.error || upData.success === false) {
      const msg = upData.error?.message || upData.debug_info?.message || JSON.stringify(upData).slice(0, 300);
      throw new Error(`Instagram video upload failed (${upRes.status}): ${msg}`);
    }

    // 3. Poll container processing status until FINISHED
    const deadline = Date.now() + 5 * 60 * 1000;
    let statusCode = 'IN_PROGRESS';
    while (statusCode !== 'FINISHED') {
      if (Date.now() > deadline) throw new Error('Timed out waiting for Instagram Reel processing.');
      await new Promise(r => setTimeout(r, 4000));
      const stRes = await fetch(
        `${GRAPH_BASE}/${encodeURIComponent(containerId)}?fields=status_code,status&access_token=${encodeURIComponent(token)}`
      );
      const stData = await stRes.json().catch(() => ({}));
      if (!stRes.ok || stData.error) {
        throw new Error(`Instagram status check failed: ${stData.error?.message || stRes.status}`);
      }
      statusCode = stData.status_code || 'IN_PROGRESS';
      if (statusCode === 'ERROR' || statusCode === 'EXPIRED') {
        throw new Error(`Instagram Reel processing failed (${statusCode}): ${stData.status || ''}`);
      }
    }

    // 4. Publish container
    const pubData = await graphPostForm(`${GRAPH_BASE}/${encodeURIComponent(c.ig_user_id)}/media_publish`, {
      creation_id: containerId,
      access_token: token,
    });
    const mediaId = pubData.id;

    // 5. Fetch permalink (best-effort)
    let url = c.ig_username ? `https://www.instagram.com/${c.ig_username}/reels/` : 'https://www.instagram.com/';
    try {
      const pRes = await fetch(`${GRAPH_BASE}/${encodeURIComponent(mediaId)}?fields=permalink&access_token=${encodeURIComponent(token)}`);
      const pData = await pRes.json();
      if (pData.permalink) url = pData.permalink;
    } catch {}

    return {
      mediaId,
      containerId,
      url,
      thumbnailSet: Boolean(coverUrl),
      thumbnailNote: coverNote || '',
    };
  });
}

async function uploadThumbnailToFacebook(token, videoId, coverPath) {
  if (!coverPath || !fs.existsSync(coverPath)) return { thumbnailSet: false, thumbnailNote: '' };
  const buf = fs.readFileSync(coverPath);
  const mime = /\.png$/i.test(coverPath) ? 'image/png' : 'image/jpeg';
  const form = new FormData();
  form.append('access_token', token);
  form.append('is_preferred', 'true');
  form.append('source', new Blob([buf], { type: mime }), path.basename(coverPath));
  const res = await fetch(`${GRAPH_BASE}/${encodeURIComponent(videoId)}/thumbnails`, {
    method: 'POST',
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error || data.success === false) {
    const msg = data.error?.message || `HTTP ${res.status}`;
    return { thumbnailSet: false, thumbnailNote: `Thumbnail skipped (${msg.slice(0, 120)})` };
  }
  return { thumbnailSet: true, thumbnailNote: '' };
}

async function uploadReelToFacebook(c, videoBuf, caption, title, videoState = 'PUBLISHED', coverPath = '') {
  const token = c.page_access_token;
  if (!c.page_id || !token) throw new Error('Facebook Page credentials missing in meta_credentials.json');

  // 1. Start upload phase
  const startData = await graphPostForm(`${GRAPH_BASE}/${encodeURIComponent(c.page_id)}/video_reels`, {
    upload_phase: 'start',
    access_token: token,
  });
  const videoId = startData.video_id;
  const uploadUrl = startData.upload_url || `https://rupload.facebook.com/video-upload/${GRAPH_VER}/${videoId}`;
  if (!videoId) throw new Error('Facebook did not return a video_id.');

  // 2. Upload MP4 bytes
  const upRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${token}`,
      offset: '0',
      file_size: String(videoBuf.length),
      'Content-Type': 'application/octet-stream',
    },
    body: videoBuf,
  });
  const upData = await upRes.json().catch(() => ({}));
  if (!upRes.ok || upData.error || upData.success === false) {
    const msg = upData.error?.message || upData.debug_info?.message || JSON.stringify(upData).slice(0, 300);
    throw new Error(`Facebook video upload failed (${upRes.status}): ${msg}`);
  }

  // 3. Finish & publish (or draft)
  const finishParams = {
    upload_phase: 'finish',
    video_id: videoId,
    video_state: ['PUBLISHED', 'DRAFT'].includes(videoState) ? videoState : 'PUBLISHED',
    description: caption || '',
    access_token: token,
  };
  if (title) finishParams.title = title.slice(0, 255);
  await graphPostForm(`${GRAPH_BASE}/${encodeURIComponent(c.page_id)}/video_reels`, finishParams);

  // 4. Upload custom cover thumbnail directly via /{video_id}/thumbnails
  const thumbRes = await uploadThumbnailToFacebook(token, videoId, coverPath);

  return {
    videoId,
    videoState: finishParams.video_state,
    url: `https://www.facebook.com/reel/${videoId}`,
    ...thumbRes,
  };
}

export async function uploadEpisodeToMeta(ep, { caption = '', title = '', targets = ['instagram', 'facebook'], fbState = 'PUBLISHED' } = {}) {
  const c = readCreds();
  if (!c) throw new Error('Missing ~/.config/ding-publisher/meta_credentials.json');
  const vid = ep.files?.video;
  if (!vid?.exists) throw new Error('No Delivery video file found on disk.');

  const videoBuf = fs.readFileSync(vid.file);
  const coverPath = ep.files?.cover?.exists ? ep.files.cover.file : '';
  const text = caption || [ep.title, ep.description].filter(Boolean).join('\n\n');
  const want = new Set(targets);
  const out = { instagram: null, facebook: null, errors: {} };

  if (want.has('instagram')) {
    try {
      out.instagram = await uploadReelToInstagram(c, videoBuf, text, coverPath);
    } catch (e) {
      out.errors.instagram = String(e.message || e);
    }
  }
  if (want.has('facebook')) {
    try {
      out.facebook = await uploadReelToFacebook(c, videoBuf, text, title || ep.title || '', fbState, coverPath);
    } catch (e) {
      out.errors.facebook = String(e.message || e);
    }
  }

  if (!out.instagram && !out.facebook) {
    const msgs = Object.entries(out.errors).map(([k, v]) => `${k}: ${v}`).join(' | ');
    throw new Error(msgs || 'No Meta targets succeeded.');
  }
  return out;
}
