/**
 * Makes sure the ffmpeg-static binary exists, then downloads the
 * standalone yt-dlp Linux binary into ./bin/yt-dlp.
 *
 * Runs before `next build`. Vercel (and the Docker image) run on
 * linux/x64, where Python is not available, so we use the
 * self-contained PyInstaller build. On other platforms the script
 * does nothing and lib/ytdlp.ts falls back to a `yt-dlp` on PATH.
 *
 * Set YTDLP_VERSION to pin a release (default: latest).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// ── ffmpeg ──
// Newer npm versions skip dependency install scripts unless approved, so
// ffmpeg-static's binary may be missing. Run its installer ourselves.
const ffmpegDir = path.join(process.cwd(), "node_modules", "ffmpeg-static");
const ffmpegBin = path.join(ffmpegDir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
if (fs.existsSync(ffmpegDir) && !fs.existsSync(ffmpegBin)) {
  console.log("[fetch-ytdlp] ffmpeg-static binary missing — running its installer");
  execFileSync(process.execPath, ["install.js"], { cwd: ffmpegDir, stdio: "inherit" });
}
if (fs.existsSync(ffmpegBin)) {
  fs.chmodSync(ffmpegBin, 0o755);
  console.log(`[fetch-ytdlp] ffmpeg ready at ${ffmpegBin}`);
} else {
  console.warn("[fetch-ytdlp] ffmpeg-static binary not found — merging HD formats will fail");
}

const target = path.join(process.cwd(), "bin", "yt-dlp");

if (process.platform !== "linux" || !["x64", "arm64"].includes(process.arch)) {
  console.log(`[fetch-ytdlp] Skipping on ${process.platform}/${process.arch} — using yt-dlp from PATH.`);
  process.exit(0);
}

if (process.env.SKIP_YTDLP_DOWNLOAD === "1" && fs.existsSync(target)) {
  console.log("[fetch-ytdlp] SKIP_YTDLP_DOWNLOAD=1 and binary present — skipping.");
  process.exit(0);
}

const asset = process.arch === "arm64" ? "yt-dlp_linux_aarch64" : "yt-dlp_linux";
const version = process.env.YTDLP_VERSION;
const url = version
  ? `https://github.com/yt-dlp/yt-dlp/releases/download/${version}/${asset}`
  : `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`;

console.log(`[fetch-ytdlp] Downloading ${url}`);

let lastError;
for (let attempt = 1; attempt <= 4; attempt++) {
  try {
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1_000_000) throw new Error(`Unexpectedly small binary (${buf.length} bytes)`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buf, { mode: 0o755 });
    fs.chmodSync(target, 0o755);
    console.log(`[fetch-ytdlp] Saved ${target} (${(buf.length / 1e6).toFixed(1)} MB)`);
    process.exit(0);
  } catch (err) {
    lastError = err;
    console.warn(`[fetch-ytdlp] Attempt ${attempt} failed: ${err.message}`);
    await new Promise((r) => setTimeout(r, attempt * 2000));
  }
}

if (fs.existsSync(target)) {
  console.warn("[fetch-ytdlp] Download failed, keeping existing binary.");
  process.exit(0);
}
console.error(`[fetch-ytdlp] Could not download yt-dlp: ${lastError?.message}`);
process.exit(1);
