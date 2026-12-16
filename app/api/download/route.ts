/**
 * POST /api/download  { url, format, title?, cookies? }
 *
 * Downloads the requested quality with yt-dlp into the function's /tmp
 * directory (merging video + audio with ffmpeg when needed), then
 * streams the finished file back and deletes it.
 *
 * Streaming the body is what lets responses exceed Vercel's 4.5 MB
 * limit for buffered function responses.
 */

import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import {
  cleanupOldDownloads,
  downloadToTemp,
  validateUrl,
  YtDlpError,
} from "@/lib/ytdlp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Hobby plan allows up to 300 s; Pro can raise this to 800.
export const maxDuration = 300;

const MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".mov": "video/quicktime",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".opus": "audio/ogg",
  ".ogg": "audio/ogg",
};

function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "");
  const utf8 = encodeURIComponent(fileName).replace(/['()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

export async function POST(request: Request) {
  let body: { url?: unknown; format?: unknown; title?: unknown; cookies?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const format = typeof body.format === "string" && body.format ? body.format : "best";
  const title = typeof body.title === "string" ? body.title : null;
  const cookies = typeof body.cookies === "string" ? body.cookies : null;

  if (!/^[\w.\-+]{1,64}$/.test(format)) {
    return Response.json({ error: "Invalid format." }, { status: 400 });
  }

  let result: { dir: string; file: string };
  try {
    const url = validateUrl(body.url);
    cleanupOldDownloads();
    result = await downloadToTemp(url, format, { signal: request.signal, cookies });
  } catch (err) {
    const status = err instanceof YtDlpError ? err.status : 500;
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[download]", status, message);
    return Response.json({ error: message }, { status });
  }

  const { dir, file } = result;
  const size = fs.statSync(file).size;
  const ext = path.extname(file).toLowerCase();
  const cleanTitle = title?.replace(/[\\/:*?"<>|\x00-\x1F]/g, "").trim().slice(0, 150);
  const fileName = cleanTitle ? `${cleanTitle}${ext}` : path.basename(file);

  const cleanup = () => fs.rm(dir, { recursive: true, force: true }, () => {});
  const nodeStream = fs.createReadStream(file, { highWaterMark: 1024 * 1024 });
  nodeStream.on("close", cleanup);
  nodeStream.on("error", cleanup);

  return new Response(Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>, {
    headers: {
      "Content-Type": MIME[ext] ?? "application/octet-stream",
      "Content-Length": String(size),
      "Content-Disposition": contentDisposition(fileName),
      "Cache-Control": "no-store",
    },
  });
}
