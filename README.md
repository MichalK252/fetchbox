# Fetchbox

Fetchbox is a fast, minimal media downloader built with Next.js 16 (App Router), TypeScript, `yt-dlp` and `ffmpeg`.

**Live:** https://zgarnij.vercel.app

Paste a link from YouTube, TikTok, Instagram, X/Twitter, Reddit, Vimeo or any of the 1,000+ sites `yt-dlp` supports, pick a quality (or audio only) and download the file.

---

## How it works

The app is **stateless**, so it runs on serverless platforms such as **Vercel** as well as on a normal Node server or in Docker:

1. `POST /api/info` runs `yt-dlp -J` and returns the title, thumbnail, duration and available qualities.
2. `POST /api/download` downloads the chosen quality with `yt-dlp` into the temp directory (`/tmp`), merges video and audio with `ffmpeg` when needed, **streams** the finished file to the browser and deletes it.

There is no database, background worker or persistent disk. The `yt-dlp` standalone Linux binary is downloaded into `./bin` by `npm run build` (`scripts/fetch-ytdlp.mjs`), and `ffmpeg` comes from `ffmpeg-static`. Both are shipped with the serverless functions through `outputFileTracingIncludes` in `next.config.ts`.

---

## Running locally

Requirements: Node.js 20+. On Linux, `npm run build` downloads yt-dlp for you. On macOS or Windows, install yt-dlp yourself so it's on your `PATH` (`brew install yt-dlp` or `winget install yt-dlp`).

```bash
npm install
npm run dev
```

Open http://localhost:3000.

---

## Deploying to Vercel

Import the repository in Vercel, or run `npx vercel --prod`. No extra settings are needed: the build command (`npm run build`) fetches yt-dlp automatically.

Limits to know about:

| Limit | Hobby | Pro |
| --- | --- | --- |
| Max function duration (download + transfer) | 300 s | up to 800 s (raise `maxDuration` in `app/api/download/route.ts`) |
| Temp disk (`/tmp`) | ~500 MB | ~500 MB |

Very long or 4K videos can run past these limits. Pick a lower quality in that case.

### Cookies (YouTube, Instagram, Reddit, Vimeo…)

Sites like YouTube flag traffic from data-center IPs, Vercel's included, and answer with *"Sign in to confirm you're not a bot"* or *"login required"*. Your home connection doesn't hit this, but the server does. The fix is to let the server send a logged-in session, which yt-dlp reads from cookies.

**In the app:** open **Cookies** under the link field and paste cookies exported from your browser:

1. Install a cookie export extension, for example **Get cookies.txt LOCALLY** or **Cookie-Editor**.
2. Open the site (for example youtube.com) and log in. A spare account is the safest choice.
3. Export the cookies as Netscape `cookies.txt` or JSON and paste them into the field.

The cookies are saved only in your browser's `localStorage`. They are sent with each request, written to a private temp file for that one yt-dlp run, and deleted right after.

Cookies are as powerful as a password for the account they come from. Use a spare account, and don't paste them into instances you don't control. YouTube can still block some requests even with cookies. A residential proxy (`YTDLP_PROXY`) helps in that case.

**Server-wide defaults (optional):** set these environment variables in the Vercel project settings:

| Variable | Purpose |
| --- | --- |
| `YTDLP_COOKIES` | Default cookies, used when the user pastes none. Netscape `cookies.txt`, base64 of it, or a JSON export. |
| `YTDLP_PROXY` | Proxy URL for yt-dlp, for example `http://user:pass@host:port`. |
| `YTDLP_EXTRACTOR_ARGS` | Extra `--extractor-args`, for example `youtube:player_client=default,tv`. |

Many sites (TikTok, Wikimedia, news sites…) work without cookies.

### Health check

`GET /api/health` reports whether yt-dlp and ffmpeg are available in the deployment.

---

## Docker

```bash
docker build -t fetchbox .
docker run -p 3000:3000 fetchbox
```

---

## License

MIT License. Developed by Michas223.
