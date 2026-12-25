// Bilibili uploader wrapper using biliup CLI (~/.local/bin/biliup) and ~/.config/ding-publisher/biliup_cookies.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const CFG_DIR = path.join(os.homedir(), '.config', 'ding-publisher');
const COOKIE_PATH = path.join(CFG_DIR, 'biliup_cookies.json');
const BILIUP_BINS = [path.join(os.homedir(), '.local/bin/biliup'), '/opt/homebrew/bin/biliup', '/usr/local/bin/biliup', 'biliup'];

// Map publishing.md "### 分区" labels to Bilibili numeric tid values.
const PARTITION_TID = [
  [/野生技能/i, 122],
  [/人文|历史/i, 228],
  [/科学|科普/i, 201],
  [/社科|法律|心理/i, 207],
  [/财经|商业/i, 209],
  [/校园|学习/i, 208],
  [/美食|烹饪/i, 76],
  [/绘画|手绘|原画/i, 25],
  [/短片|手书|配音/i, 47],
  [/动画|动漫/i, 27],
  [/影视/i, 182],
  [/环球|热点|资讯/i, 203],
  [/计算机|AI|人工智能|编程|软件/i, 230],
  [/科技|数码/i, 95],
  [/知识/i, 122],
];

export function resolveTid(partitionText) {
  const s = String(partitionText || '').trim();
  if (/^\d+$/.test(s)) return Number(s);
  for (const [re, tid] of PARTITION_TID) {
    if (re.test(s)) return tid;
  }
  return 122; // 知识 / 野生技能协会
}

function findBiliup() {
  for (const b of BILIUP_BINS) {
    if (b === 'biliup' || fs.existsSync(b)) return b;
  }
  return null;
}

export function bilibiliStatus() {
  const bin = findBiliup();
  const hasCookie = fs.existsSync(COOKIE_PATH);
  return {
    configured: Boolean(bin),
    connected: Boolean(bin && hasCookie),
    binary: bin || '',
    cookiePath: COOKIE_PATH,
  };
}

export async function uploadEpisodeToBilibili(ep, { title = '', desc = '', tags = '', partition = '', variant = 'auto' } = {}) {
  const bin = findBiliup();
  if (!bin) throw new Error('biliup binary not found (~/.local/bin/biliup).');
  if (!fs.existsSync(COOKIE_PATH)) throw new Error('Missing ~/.config/ding-publisher/biliup_cookies.json — run biliup login first.');

  const fl = ep.files || {};
  const useVertical = variant === 'vertical' && fl.zhVideo?.exists;
  const vid = useVertical ? fl.zhVideo : (fl.zhLandscape?.exists ? fl.zhLandscape : fl.zhVideo);
  if (!vid?.exists) throw new Error('No Chinese video file found on disk.');

  // Bilibili's single cover slot is always landscape (4:3 / 16:9), even for vertical videos.
  const cover = (fl.zhLandscapeCover?.exists && fl.zhLandscapeCover)
    || (fl.landscapeCover?.exists && fl.landscapeCover)
    || (fl.zhCover?.exists && fl.zhCover)
    || (fl.cover?.exists && fl.cover)
    || null;

  const z = ep.zh || {};
  const finalTitle = (title || z.title || ep.title || ep.id).trim().slice(0, 80);
  const finalDesc = (desc || z.descriptionNoTags || z.description || '').trim().slice(0, 2000);
  const finalTags = (tags || (z.tags || []).join(',')).split(/[,，]/).map(s => s.trim()).filter(Boolean).slice(0, 10).join(',');
  const tid = resolveTid(partition || z.partition);

  const args = [
    '-u', COOKIE_PATH,
    'upload',
    '--copyright', '1',
    '--tid', String(tid),
    '--title', finalTitle,
    '--desc', finalDesc,
  ];
  if (finalTags) args.push('--tag', finalTags);
  if (cover?.file) args.push('--cover', cover.file);
  args.push(vid.file);

  const out = await new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += String(d); });
    child.stderr.on('data', d => { stderr += String(d); });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`biliup exited (${code}): ${(stderr || stdout).trim().slice(-400)}`));
    });
  });

  const combined = `${out.stdout}\n${out.stderr}`;
  const bvidMatch = combined.match(/BV[0-9A-Za-z]{10}/);
  const bvid = bvidMatch ? bvidMatch[0] : '';
  return {
    bvid,
    tid,
    variant: (!useVertical && fl.zhLandscape?.exists) ? 'horizontal' : 'vertical',
    coverSet: Boolean(cover?.file),
    videoUrl: bvid ? `https://www.bilibili.com/video/${bvid}` : 'https://member.bilibili.com/platform/upload-manager/article',
    studioUrl: 'https://member.bilibili.com/platform/upload-manager/article',
  };
}
