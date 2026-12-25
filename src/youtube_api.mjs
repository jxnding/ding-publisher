// Official YouTube Data API v3 uploader for Publisher (zero external npm deps).
// Reads OAuth Desktop client from ~/.config/ding-publisher/youtube_client_secret.json
// and stores refresh/access tokens in ~/.config/ding-publisher/youtube_token.json (mode 600).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CFG_DIR = path.join(os.homedir(), '.config', 'ding-publisher');
const SECRET_PATH = path.join(CFG_DIR, 'youtube_client_secret.json');
const TOKEN_PATH = path.join(CFG_DIR, 'youtube_token.json');
const REDIRECT_URI = 'http://127.0.0.1:4400/api/youtube/callback';
const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
].join(' ');

function readSecret() {
  if (!fs.existsSync(SECRET_PATH)) return null;
  const raw = JSON.parse(fs.readFileSync(SECRET_PATH, 'utf8'));
  return raw.installed || raw.web || null;
}

function readToken() {
  if (!fs.existsSync(TOKEN_PATH)) return null;
  try { return JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8')); } catch { return null; }
}

function saveToken(tok) {
  fs.mkdirSync(CFG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(tok, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(TOKEN_PATH, 0o600);
}

export function youtubeStatus() {
  const sec = readSecret();
  const tok = readToken();
  return {
    configured: Boolean(sec?.client_id && sec?.client_secret),
    connected: Boolean(tok?.refresh_token),
    expiresAt: tok?.expires_at || null,
  };
}

export function youtubeAuthUrl() {
  const sec = readSecret();
  if (!sec) throw new Error('Missing ~/.config/ding-publisher/youtube_client_secret.json');
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', sec.client_id);
  u.searchParams.set('redirect_uri', REDIRECT_URI);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', SCOPES);
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent');
  return u.toString();
}

export async function youtubeExchangeCode(code) {
  const sec = readSecret();
  if (!sec) throw new Error('Missing YouTube client secret');
  const body = new URLSearchParams({
    code,
    client_id: sec.client_id,
    client_secret: sec.client_secret,
    redirect_uri: REDIRECT_URI,
    grant_type: 'authorization_code',
  });
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await r.json();
  if (!r.ok || !data.access_token) throw new Error(data.error_description || data.error || 'Token exchange failed');
  const prev = readToken() || {};
  const merged = {
    ...prev,
    ...data,
    refresh_token: data.refresh_token || prev.refresh_token,
    expires_at: Date.now() + (data.expires_in || 3600) * 1000 - 60000,
  };
  saveToken(merged);
  return merged;
}

async function getAccessToken() {
  const sec = readSecret();
  const tok = readToken();
  if (!sec || !tok?.refresh_token) throw new Error('YouTube not connected yet — click Connect YouTube first.');
  if (tok.access_token && tok.expires_at && Date.now() < tok.expires_at) return tok.access_token;

  const body = new URLSearchParams({
    client_id: sec.client_id,
    client_secret: sec.client_secret,
    refresh_token: tok.refresh_token,
    grant_type: 'refresh_token',
  });
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await r.json();
  if (!r.ok || !data.access_token) throw new Error(data.error_description || data.error || 'Token refresh failed');
  const updated = {
    ...tok,
    access_token: data.access_token,
    expires_at: Date.now() + (data.expires_in || 3600) * 1000 - 60000,
  };
  saveToken(updated);
  return updated.access_token;
}

export function probeVideo(filePath) {
  try {
    const out = execFileSync('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,duration',
      '-of', 'json', filePath,
    ], { encoding: 'utf8', timeout: 5000 });
    const s = JSON.parse(out)?.streams?.[0];
    if (!s) return null;
    const width = Number(s.width || 0);
    const height = Number(s.height || 0);
    const duration = Number(s.duration || 0);
    return { width, height, duration, isShort: height >= width && (duration <= 0 || duration <= 180) };
  } catch {
    return null;
  }
}

export async function uploadEpisodeToYouTube(ep, { privacyStatus = 'private', containsSyntheticMedia = false, videoRole = 'video' } = {}) {
  const accessToken = await getAccessToken();
  const vid = (videoRole === 'landscapeVideo' && ep.files?.landscapeVideo?.exists) ? ep.files.landscapeVideo : ep.files?.video;
  if (!vid?.exists) throw new Error('No Delivery video file found on disk.');
  const meta = probeVideo(vid.file);
  const shortForm = meta ? meta.isShort : (videoRole !== 'landscapeVideo');

  const videoBuf = fs.readFileSync(vid.file);
  const hashTags = [...String(ep.description || '').matchAll(/#([\p{L}\p{N}_]+)/gu)].map(m => m[1]);
  const tags = [];
  let tagChars = 0;
  for (const t of hashTags) {
    if (tags.includes(t)) continue;
    if (tagChars + t.length + 1 > 450) break;
    tags.push(t);
    tagChars += t.length + 1;
  }
  const metadata = {
    snippet: {
      title: (ep.title || ep.id).slice(0, 100),
      description: ep.description || '',
      categoryId: '22', // People & Blogs
      ...(tags.length ? { tags } : {}),
    },
    status: {
      privacyStatus,
      selfDeclaredMadeForKids: false,
      containsSyntheticMedia: Boolean(containsSyntheticMedia),
    },
  };

  // 1. Initiate resumable upload
  const initRes = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(videoBuf.length),
        'X-Upload-Content-Type': 'video/mp4',
      },
      body: JSON.stringify(metadata),
    }
  );
  if (!initRes.ok) {
    const errText = await initRes.text();
    throw new Error(`YouTube upload init failed (${initRes.status}): ${errText.slice(0, 300)}`);
  }
  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) throw new Error('YouTube did not return a resumable upload URL.');

  // 2. Upload MP4 bytes
  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Length': String(videoBuf.length),
      'Content-Type': 'video/mp4',
    },
    body: videoBuf,
  });
  const putData = await putRes.json();
  if (!putRes.ok || !putData.id) {
    throw new Error(`YouTube video upload failed (${putRes.status}): ${JSON.stringify(putData).slice(0, 300)}`);
  }
  const videoId = putData.id;
  const result = {
    videoId,
    isShort: shortForm,
    studioUrl: `https://studio.youtube.com/video/${videoId}/edit`,
    watchUrl: shortForm ? `https://www.youtube.com/shorts/${videoId}` : `https://youtu.be/${videoId}`,
    privacyStatus: putData.status?.privacyStatus || privacyStatus,
    thumbnailSet: false,
    thumbnailNote: '',
    captionsSet: false,
    captionsNote: '',
  };

  // 3. Set custom thumbnail: vertical cover for Shorts, widescreen cover for long-form
  const thumb = shortForm
    ? (ep.files?.cover?.exists ? ep.files.cover : ep.files?.landscapeCover)
    : (ep.files?.landscapeCover?.exists ? ep.files.landscapeCover : ep.files?.cover);
  if (thumb?.exists) {
    const tBuf = fs.readFileSync(thumb.file);
    const mime = /\.png$/i.test(thumb.file) ? 'image/png' : 'image/jpeg';
    const tRes = await fetch(
      `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': mime },
        body: tBuf,
      }
    );
    if (tRes.ok) {
      result.thumbnailSet = true;
    } else {
      result.thumbnailNote = `Thumbnail skipped (${tRes.status})`;
    }
  }

  // 4. Upload English (and Chinese if present) SRT captions
  async function uploadSrtTrack(srtFile, language, name) {
    if (!srtFile?.exists) return { ok: false, skipped: true };
    const srtBuf = fs.readFileSync(srtFile.file);
    const boundary = 'foodie_yt_caption_boundary_' + Date.now() + '_' + language;
    const metaPart = JSON.stringify({ snippet: { videoId, language, name, isDraft: false } });
    const bodyBuf = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaPart}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`),
      srtBuf,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const cRes = await fetch(
      'https://www.googleapis.com/upload/youtube/v3/captions?part=snippet&uploadType=multipart',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: bodyBuf,
      }
    );
    return { ok: cRes.ok, status: cRes.status, skipped: false };
  }

  const enCap = await uploadSrtTrack(ep.files?.srt, 'en', 'English');
  if (!enCap.skipped) {
    if (enCap.ok) result.captionsSet = true;
    else result.captionsNote = `EN captions skipped (${enCap.status})`;
  }
  const zhCap = await uploadSrtTrack(ep.files?.zhSrt, 'zh-Hans', 'Chinese (Simplified)');
  if (!zhCap.skipped && zhCap.ok) result.zhCaptionsSet = true;

  return result;
}
