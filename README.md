# Ding Publisher

**Local-first multi-platform video publishing desktop app for independent creators.**

Official product page: **[https://zxding.com/publisher/](https://zxding.com/publisher/)**

Ding Publisher scans a local folder of video projects (`<episode>/renders/publishing.md`), previews your vertical/landscape renders, covers, captions, and subtitles side by side, and lets you publish directly through official platform OAuth APIs—keeping all OAuth tokens and media files strictly on your own computer.

## Supported Platforms

- **TikTok (Content Posting API v2):** OAuth 2.0 PKCE sign-in, live creator permission lookup (`creator_info/query`), Direct Post with explicit privacy selection, interaction controls (Comment / Duet / Stitch), commercial content disclosure, Music Usage Confirmation, and Inbox Draft upload.
- **YouTube (Data API v3):** Resumable MP4 upload, custom thumbnail upload, and `.srt` caption tracks.
- **X (API v2):** Chunked video upload + single post or reply threads.
- **Bilibili:** Automated vertical/landscape video + cover upload via `biliup`.
- **Manual Copy & Reveal Cards:** One-click clipboard copy and Finder reveal for Xiaohongshu (小红书), Douyin (抖音), and Meta Business Suite.

## Quick Start (macOS App)

1. Download **`Ding-Publisher-v1.0.0-macOS.zip`** from [Releases](https://github.com/jxnding/ding-publisher/releases) or [zxding.com/publisher](https://zxding.com/publisher/).
2. Unzip and open **`Ding Publisher.app`** (requires Node.js 20+: `brew install node`).
3. On first launch, Ding Publisher initializes a sample workspace at `~/Documents/DingPublisher` (use **File → Open Workspace Folder…** or set `PUBLISHER_ROOT=/path/to/videos` to point at your own project folder).
4. Click **Accounts** in the top bar to connect your TikTok, YouTube, or X account via official OAuth.

## Run from Source

```bash
git clone https://github.com/jxnding/ding-publisher.git
cd ding-publisher
PUBLISHER_ROOT=./examples node src/server.mjs
# Open http://127.0.0.1:4400
```

## Privacy & Local Credentials

Ding Publisher has **no central backend or third-party cloud database**. OAuth access/refresh tokens are stored exclusively on your local disk under `~/.config/ding-publisher/` (`chmod 600`).

- Privacy Policy: [https://zxding.com/privacy/](https://zxding.com/privacy/)
- Terms of Service: [https://zxding.com/terms/](https://zxding.com/terms/)
- Data Deletion: [https://zxding.com/data-deletion/](https://zxding.com/data-deletion/)
