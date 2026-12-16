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

### YouTube, Instagram, Reddit, Vimeo: server cookies and proxy

Sites like YouTube flag traffic from data-center IPs, Vercel's included, and answer with *"Sign in to confirm you're not a bot"*. Your home connection doesn't hit this, but the server does. The server has to send a logged-in session (cookies), ideally through a residential proxy.

This is set up **once by the site owner**, so visitors don't need to do anything.

#### 1. Export cookies from a spare account (one time)

1. Create a spare Google account. Don't use your main one: cookies give full access to the account.
2. Open a private/incognito window and log in to youtube.com with it.
3. Install **Get cookies.txt LOCALLY**, click *Export* and save `cookies.txt`.
4. Close the incognito window **without logging out**. Logging out invalidates the cookies.
5. Uninstall the extension.

#### 2. Add them to Vercel

1. In the Vercel project, open **Settings → Environment Variables**.
2. Add `YTDLP_COOKIES` and paste the whole contents of `cookies.txt`. Mark it *Sensitive*.
3. Redeploy (**Deployments → … → Redeploy**).
4. Open `/api/health`. `"server_cookies": true` means the cookies were loaded.

A single `cookies.txt` can hold cookies for several sites. Export again while logged in to Instagram, Reddit and so on, and combine the lines.

#### 3. Add a residential proxy if YouTube still blocks

YouTube can block a data-center IP even with valid cookies. Set `YTDLP_PROXY` to a residential proxy URL, for example `http://user:pass@host:port`.

#### Maintenance

Cookies expire or get revoked after a few weeks. When YouTube errors come back, repeat step 1 and update the variable.

| Variable | Purpose |
| --- | --- |
| `YTDLP_COOKIES` | Server cookies: Netscape `cookies.txt`, base64 of it, or a JSON export. |
| `YTDLP_PROXY` | Proxy URL for yt-dlp. |
| `YTDLP_EXTRACTOR_ARGS` | Extra `--extractor-args`, for example `youtube:player_client=default,tv`. |

#### Advanced: visitor cookies

Under the link field there is a hidden *"Advanced: use your own cookies"* option. A visitor can paste their own cookies there. They are kept only in that browser's `localStorage`, sent with each request, written to a temp file for a single yt-dlp run and deleted right after. Visitor cookies take priority over `YTDLP_COOKIES`.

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
