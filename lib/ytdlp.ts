/**
 * lib/ytdlp.ts
 *
 * Server-only wrapper around the yt-dlp CLI, designed to run inside a
 * serverless function (Vercel) as well as on a normal Node server.
 *
 * Serverless constraints this file handles:
 *   • The only writable directory is the OS temp dir (/tmp on Vercel),
 *     so the yt-dlp cache, cookies and downloads all live there.
 *   • yt-dlp is shipped as a standalone binary in ./bin (downloaded at
 *     build time by scripts/fetch-ytdlp.mjs). If the deployed file lost
 *     its executable bit we copy it to /tmp and chmod it.
 *   • There is no `node` on PATH inside the function, so we hand yt-dlp
 *     the absolute path of the running Node binary for YouTube's
 *     JavaScript challenges.
 *
 * Optional environment variables:
 *   YTDLP_COOKIES          Default cookies (Netscape cookies.txt, base64 or
 *                          JSON export) used when the user pastes none
 *   YTDLP_PROXY            Proxy URL passed to --proxy (e.g. a residential proxy)
 *   YTDLP_EXTRACTOR_ARGS   Extra --extractor-args value
 *   YTDLP_PATH             Absolute path to a yt-dlp binary to use instead
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ffmpegStatic from "ffmpeg-static";

// ─── Public types ───────────────────────────────────────────────────

export interface VideoFormat {
  format_id: string;
  ext: string;
  /** Label such as "1080p", "720p60" or "Audio". */
  resolution: string;
  height: number | null;
  fps: number | null;
  filesize: number | null;
  vcodec: string | null;
  /** True when the stream already contains audio (no merge needed). */
  has_audio: boolean;
  /** True for audio-only options. */
  audio_only: boolean;
}

export interface VideoMetadata {
  title: string;
  thumbnail: string | null;
  duration: number | null;
  extractor: string | null;
  webpage_url: string;
  formats: VideoFormat[];
}

export class YtDlpError extends Error {
  status: number;
  constructor(message: string, status = 422) {
    super(message);
    this.name = "YtDlpError";
    this.status = status;
  }
}

// ─── Paths & binaries ───────────────────────────────────────────────

const TMP_ROOT = path.join(os.tmpdir(), "fetchbox");
export const DOWNLOADS_ROOT = path.join(TMP_ROOT, "downloads");
const CACHE_DIR = path.join(TMP_ROOT, "cache");
const BIN_DIR = path.join(TMP_ROOT, "bin");

function isExecutable(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Return an executable path for a bundled binary. If the bundled file
 * exists but is not executable (read-only deployment bundle), copy it
 * into /tmp once and chmod it there.
 */
function ensureExecutable(bundled: string, name: string): string | null {
  if (!fs.existsSync(bundled)) return null;
  if (isExecutable(bundled)) return bundled;
  const copy = path.join(BIN_DIR, name);
  if (!isExecutable(copy)) {
    fs.mkdirSync(BIN_DIR, { recursive: true });
    fs.copyFileSync(bundled, copy);
    fs.chmodSync(copy, 0o755);
  }
  return copy;
}

let ytDlpPathCache: string | null = null;
function ytDlpPath(): string {
  if (ytDlpPathCache) return ytDlpPathCache;
  const fromEnv = process.env.YTDLP_PATH;
  const bundled = path.join(process.cwd(), "bin", "yt-dlp");
  ytDlpPathCache =
    (fromEnv && fs.existsSync(fromEnv) ? fromEnv : null) ??
    ensureExecutable(bundled, "yt-dlp") ??
    "yt-dlp"; // fall back to PATH (local development)
  return ytDlpPathCache;
}

let ffmpegPathCache: string | null | undefined;
function ffmpegPath(): string | null {
  if (ffmpegPathCache !== undefined) return ffmpegPathCache;
  const candidates = [
    typeof ffmpegStatic === "string" ? ffmpegStatic : null,
    path.join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg"),
  ].filter((p): p is string => !!p);
  for (const c of candidates) {
    const exe = ensureExecutable(c, "ffmpeg");
    if (exe) return (ffmpegPathCache = exe);
  }
  return (ffmpegPathCache = null); // yt-dlp will look for ffmpeg on PATH
}

// ─── Cookies ────────────────────────────────────────────────────────
//
// Some sites (YouTube, Instagram, Reddit, Vimeo…) refuse requests coming
// from data-center IPs unless they carry a logged-in session. yt-dlp reads
// that session from a Netscape-format cookies.txt file.
//
// Cookies can come from two places:
//   • the user, pasted into the UI and sent with each request (never stored
//     on the server — written to a temp file and deleted right after), or
//   • the YTDLP_COOKIES environment variable, as a server-wide default.

const MAX_COOKIES_LENGTH = 512 * 1024;

interface JsonCookie {
  domain?: string;
  hostOnly?: boolean;
  path?: string;
  secure?: boolean;
  expirationDate?: number;
  expires?: number;
  name?: string;
  value?: string;
}

/**
 * Accept cookies as Netscape cookies.txt text, base64 of it, or the JSON
 * array that browser extensions such as Cookie-Editor export, and return
 * Netscape text that yt-dlp understands.
 */
export function normalizeCookies(input: string): string {
  let text = input.trim();
  if (!text) throw new YtDlpError("The cookies field is empty.", 400);
  if (text.length > MAX_COOKIES_LENGTH) {
    throw new YtDlpError("The cookies are too large (max 512 KB).", 400);
  }

  // base64-encoded cookies.txt
  if (!text.includes("\t") && !text.startsWith("[") && /^[A-Za-z0-9+/=\s]+$/.test(text)) {
    const decoded = Buffer.from(text, "base64").toString("utf8");
    if (decoded.includes("\t")) text = decoded.trim();
  }

  // JSON export (array of cookie objects)
  if (text.startsWith("[")) {
    let list: JsonCookie[];
    try {
      list = JSON.parse(text);
    } catch {
      throw new YtDlpError("The cookies look like JSON but could not be parsed.", 400);
    }
    const lines = list
      .filter((c) => c && c.domain && c.name !== undefined)
      .map((c) => {
        const domain = c.domain!;
        const includeSub = !c.hostOnly && domain.startsWith(".") ? "TRUE" : c.hostOnly ? "FALSE" : "TRUE";
        const expiry = Math.floor(c.expirationDate ?? c.expires ?? 0);
        return [domain, includeSub, c.path || "/", c.secure ? "TRUE" : "FALSE", String(Math.max(0, expiry)), c.name, c.value ?? ""].join("\t");
      });
    if (!lines.length) throw new YtDlpError("No usable cookies were found in the JSON.", 400);
    text = lines.join("\n");
  }

  const rows = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("# "));
  const valid = rows.filter((l) => l.replace(/^#HttpOnly_/, "").split("\t").length >= 7);
  if (!valid.length) {
    throw new YtDlpError(
      "The cookies must be in Netscape cookies.txt format (or a JSON export from Cookie-Editor).",
      400,
    );
  }
  return `# Netscape HTTP Cookie File\n${text.replace(/\r\n/g, "\n")}\n`;
}

/** Server-wide cookies from YTDLP_COOKIES, written to /tmp once. */
let envCookiesPathCache: string | null | undefined;
function envCookiesPath(): string | null {
  if (envCookiesPathCache !== undefined) return envCookiesPathCache;
  const raw = process.env.YTDLP_COOKIES?.trim();
  if (!raw) return (envCookiesPathCache = null);
  try {
    fs.mkdirSync(TMP_ROOT, { recursive: true });
    const p = path.join(TMP_ROOT, "env-cookies.txt");
    fs.writeFileSync(p, normalizeCookies(raw), { mode: 0o600 });
    return (envCookiesPathCache = p);
  } catch (err) {
    console.error("[ytdlp] Ignoring invalid YTDLP_COOKIES:", err instanceof Error ? err.message : err);
    return (envCookiesPathCache = null);
  }
}

/** Arguments shared by every yt-dlp invocation. */
function baseArgs(cookiesFile: string | null): string[] {
  const args = [
    "--no-playlist",
    "--playlist-items", "1",
    "--no-warnings",
    "--no-progress",
    "--no-color",
    "--cache-dir", CACHE_DIR,
    "--socket-timeout", "20",
    "--retries", "3",
    "--extractor-retries", "2",
    "--js-runtimes", `node:${process.execPath}`,
  ];
  const ff = ffmpegPath();
  if (ff) args.push("--ffmpeg-location", ff);
  if (cookiesFile) args.push("--cookies", cookiesFile);
  if (process.env.YTDLP_PROXY) args.push("--proxy", process.env.YTDLP_PROXY);
  if (process.env.YTDLP_EXTRACTOR_ARGS) {
    args.push("--extractor-args", process.env.YTDLP_EXTRACTOR_ARGS);
  }
  return args;
}

export interface RunOptions {
  signal?: AbortSignal;
  /** Cookies supplied by the user for this request only. */
  cookies?: string | null;
}

// ─── Process runner ─────────────────────────────────────────────────

async function run(args: string[], { signal, cookies }: RunOptions = {}): Promise<string> {
  // User cookies go into a private temp file that is removed afterwards.
  let requestDir: string | null = null;
  let cookiesFile = envCookiesPath();
  if (cookies?.trim()) {
    const content = normalizeCookies(cookies); // validate before touching disk
    fs.mkdirSync(TMP_ROOT, { recursive: true });
    requestDir = fs.mkdtempSync(path.join(TMP_ROOT, "req-"));
    cookiesFile = path.join(requestDir, "cookies.txt");
    fs.writeFileSync(cookiesFile, content, { mode: 0o600 });
  }
  try {
    return await spawnYtDlp([...baseArgs(cookiesFile), ...args], signal);
  } finally {
    if (requestDir) fs.rmSync(requestDir, { recursive: true, force: true });
  }
}

function spawnYtDlp(argv: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const child = spawn(ytDlpPath(), argv, {
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        // PyInstaller unpacks itself into TMPDIR; HOME may be read-only.
        TMPDIR: os.tmpdir(),
        HOME: process.env.HOME && isWritable(process.env.HOME) ? process.env.HOME : os.tmpdir(),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const onAbort = () => child.kill("SIGKILL");
    signal?.addEventListener("abort", onAbort, { once: true });

    const out: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => {
      stderr += c.toString();
      if (stderr.length > 64_000) stderr = stderr.slice(-64_000);
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      signal?.removeEventListener("abort", onAbort);
      reject(
        err.code === "ENOENT"
          ? new YtDlpError("yt-dlp is not available on the server.", 500)
          : new YtDlpError(`Failed to start yt-dlp: ${err.message}`, 500),
      );
    });

    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) return reject(new YtDlpError("Request cancelled.", 499));
      if (code === 0) return resolve(Buffer.concat(out).toString("utf8"));
      reject(friendlyError(stderr, code));
    });
  });
}

function isWritable(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Turn yt-dlp's stderr into a short, actionable message. */
export function friendlyError(stderr: string, code: number | null): YtDlpError {
  const errorLines = stderr
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("ERROR:"))
    .map((l) => l.replace(/^ERROR:\s*/, ""));
  const raw = errorLines.at(-1) ?? stderr.trim().split("\n").at(-1) ?? `yt-dlp exited with code ${code}`;
  const text = stderr.toLowerCase();

  if (text.includes("confirm you") && text.includes("not a bot")) {
    return new YtDlpError(
      "YouTube is blocking this server (\"confirm you're not a bot\"). " +
        "Open \"Cookies\" under the link field and paste cookies from a browser that is logged in to YouTube.",
      403,
    );
  }
  if (text.includes("unsupported url")) {
    return new YtDlpError("This website or link is not supported.", 400);
  }
  if (
    text.includes("--cookies") ||
    text.includes("logged-in") ||
    text.includes("authentication is required")
  ) {
    const site = raw.match(/^\[(\w+)\]/)?.[1] ?? "This site";
    return new YtDlpError(
      `${site} only allows downloads for logged-in users from this server. ` +
        `Open "Cookies" under the link field and paste cookies from a browser that is logged in to ${site}.`,
      403,
    );
  }
  if (text.includes("private video") || text.includes("login required") || text.includes("sign in to")) {
    return new YtDlpError(`This video requires login: ${raw}`, 403);
  }
  if (text.includes("video unavailable") || text.includes("http error 404")) {
    return new YtDlpError(`Video unavailable: ${raw}`, 404);
  }
  if (text.includes("no space left on device") || text.includes("errno 28")) {
    return new YtDlpError(
      "The video is too large for the server's temporary storage. Try a lower quality.",
      413,
    );
  }
  if (text.includes("requested format is not available")) {
    return new YtDlpError("That quality is no longer available — please fetch the link again.", 409);
  }
  return new YtDlpError(raw.slice(0, 500), 422);
}

// ─── Metadata ───────────────────────────────────────────────────────

interface RawFormat {
  format_id?: string;
  ext?: string;
  height?: number | null;
  width?: number | null;
  fps?: number | null;
  resolution?: string | null;
  filesize?: number | null;
  filesize_approx?: number | null;
  vcodec?: string | null;
  acodec?: string | null;
  tbr?: number | null;
  abr?: number | null;
  protocol?: string | null;
  format_note?: string | null;
}

interface RawInfo extends RawFormat {
  _type?: string;
  title?: string;
  thumbnail?: string | null;
  thumbnails?: { url?: string }[] | null;
  duration?: number | null;
  extractor_key?: string | null;
  webpage_url?: string | null;
  formats?: RawFormat[];
  entries?: RawInfo[];
}

function pickEntry(info: RawInfo): RawInfo {
  if (info._type === "playlist" && info.entries?.length) {
    return info.entries.find((e) => e && (e.formats?.length || e.ext)) ?? info.entries[0];
  }
  return info;
}

const VIDEO_EXTS = ["mp4", "webm", "mkv", "mov", "avi", "flv", "3gp", "m4v", "ts"];
const AUDIO_EXTS = ["m4a", "mp3", "opus", "ogg", "aac", "wav", "flac", "weba"];

export async function fetchMetadata(url: string, options: RunOptions = {}): Promise<VideoMetadata> {
  const raw = await run(["-J", url], options);

  let info: RawInfo;
  try {
    info = JSON.parse(raw);
  } catch {
    throw new YtDlpError("Could not read video information from yt-dlp.", 502);
  }
  const entry = pickEntry(info);
  const list: RawFormat[] = entry.formats?.length ? entry.formats : [entry];

  const videos: (VideoFormat & { tbr: number })[] = [];
  let hasAudioOnly = false;

  for (const f of list) {
    if (!f.format_id) continue;
    if (f.ext === "mhtml" || f.format_note === "storyboard") continue;
    const vcodec = f.vcodec ?? null;
    const acodec = f.acodec ?? null;

    const isAudioOnly =
      vcodec === "none" || (!vcodec && !f.height && AUDIO_EXTS.includes(f.ext ?? ""));
    if (isAudioOnly) {
      if (acodec !== "none") hasAudioOnly = true;
      continue;
    }
    if (!vcodec && !f.height && !VIDEO_EXTS.includes(f.ext ?? "")) continue;

    const fps = f.fps && f.fps > 30 ? Math.round(f.fps) : null;
    videos.push({
      format_id: f.format_id,
      ext: f.ext || "mp4",
      resolution: f.height ? `${f.height}p${fps ?? ""}` : (f.resolution && f.resolution !== "unknown" ? f.resolution : "Video"),
      height: f.height ?? null,
      fps,
      filesize: f.filesize ?? f.filesize_approx ?? null,
      vcodec,
      // acodec missing usually means a muxed/unknown stream — treat as having audio
      has_audio: acodec !== "none",
      audio_only: false,
      tbr: f.tbr ?? 0,
    });
  }

  // Keep the best stream per (resolution, container, codec family) so the
  // picker isn't flooded with near-duplicates.
  const best = new Map<string, VideoFormat & { tbr: number }>();
  for (const v of videos) {
    const key = `${v.resolution}|${v.ext}|${(v.vcodec ?? "").split(".")[0]}`;
    const prev = best.get(key);
    const score = (x: typeof v) => (x.has_audio ? 1e9 : 0) + x.tbr; // prefer muxed (more compatible)
    if (!prev || score(v) > score(prev)) best.set(key, v);
  }

  const formats: VideoFormat[] = [...best.values()]
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || b.tbr - a.tbr)
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    .map(({ tbr, ...rest }) => rest);

  // Always offer an automatic "best" choice and, if possible, audio only.
  formats.unshift({
    format_id: "best",
    ext: "mp4",
    resolution: "Best quality",
    height: null,
    fps: null,
    filesize: null,
    vcodec: null,
    has_audio: true,
    audio_only: false,
  });
  if (hasAudioOnly || list.some((f) => f.acodec && f.acodec !== "none")) {
    formats.push({
      format_id: "audio",
      ext: "m4a",
      resolution: "Audio only",
      height: null,
      fps: null,
      filesize: null,
      vcodec: null,
      has_audio: true,
      audio_only: true,
    });
  }

  return {
    title: entry.title || info.title || "video",
    thumbnail: entry.thumbnail || entry.thumbnails?.at(-1)?.url || info.thumbnail || null,
    duration: entry.duration ?? null,
    extractor: entry.extractor_key ?? info.extractor_key ?? null,
    webpage_url: entry.webpage_url || info.webpage_url || url,
    formats,
  };
}

// ─── Download ───────────────────────────────────────────────────────

/** Map a picker choice to a yt-dlp format selector with fallbacks. */
export function formatSelector(formatId: string): string {
  if (formatId === "best") {
    return "bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b";
  }
  if (formatId === "audio") {
    return "ba[ext=m4a]/ba/b";
  }
  // Explicit id: use it as-is when it already carries audio, otherwise
  // merge the best matching audio; fall back to the id alone and finally
  // to the best available.
  return `${formatId}[acodec!=none]/${formatId}+ba[ext=m4a]/${formatId}+ba/${formatId}/b`;
}

/** Remove leftover download dirs from earlier invocations on this instance. */
export function cleanupOldDownloads(maxAgeMs = 15 * 60 * 1000): void {
  try {
    for (const name of fs.readdirSync(DOWNLOADS_ROOT)) {
      const dir = path.join(DOWNLOADS_ROOT, name);
      try {
        if (Date.now() - fs.statSync(dir).mtimeMs > maxAgeMs) {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* directory doesn't exist yet */
  }
}

/**
 * Download `formatId` of `url` into a fresh temp directory and return the
 * path of the finished file. The caller must delete `dir` when done.
 */
export async function downloadToTemp(
  url: string,
  formatId: string,
  options: RunOptions = {},
): Promise<{ dir: string; file: string }> {
  const dir = path.join(DOWNLOADS_ROOT, crypto.randomUUID());
  fs.mkdirSync(dir, { recursive: true });

  const args = [
    "-f", formatSelector(formatId),
    "--paths", dir,
    "-o", "%(title).120B [%(id).40B].%(ext)s",
    "--restrict-filenames",
    "--no-part",
    "--concurrent-fragments", "4",
  ];
  if (formatId !== "audio") {
    args.push(
      "--merge-output-format", "mp4/mkv",
      "--format-sort", "ext:mp4:m4a,res,fps,vcodec:h264",
    );
  }
  args.push(url);

  try {
    await run(args, options);
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }

  const files = fs
    .readdirSync(dir)
    .filter((f) => !/\.(part|ytdl|temp)$/.test(f) && !/\.f\d+\./.test(f))
    .map((f) => ({ f, size: fs.statSync(path.join(dir, f)).size }))
    .sort((a, b) => b.size - a.size);

  if (!files.length) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new YtDlpError("yt-dlp finished but produced no file.", 502);
  }
  return { dir, file: path.join(dir, files[0].f) };
}

export function validateUrl(input: unknown): string {
  if (typeof input !== "string" || !input.trim()) {
    throw new YtDlpError("Please paste a video link.", 400);
  }
  let parsed: URL;
  try {
    parsed = new URL(input.trim());
  } catch {
    throw new YtDlpError("That doesn't look like a valid link.", 400);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new YtDlpError("Only http(s) links are supported.", 400);
  }
  // Block obvious internal targets (SSRF protection).
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === "[::1]"
  ) {
    throw new YtDlpError("That link is not allowed.", 400);
  }
  return parsed.href;
}

/** Report whether yt-dlp and ffmpeg are usable (for /api/health). */
export async function diagnostics(): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {
    ytdlp_path: ytDlpPath(),
    ffmpeg_path: ffmpegPath(),
    server_cookies: !!envCookiesPath(),
    proxy: !!process.env.YTDLP_PROXY,
    node: process.version,
  };
  try {
    result.ytdlp_version = (await run(["--version"])).trim();
  } catch (err) {
    result.ytdlp_error = err instanceof Error ? err.message : String(err);
  }
  return result;
}
