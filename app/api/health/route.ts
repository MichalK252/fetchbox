/** GET /api/health — checks that yt-dlp and ffmpeg are available. */

import { diagnostics } from "@/lib/ytdlp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const info = await diagnostics();
  const ok = !!info.ytdlp_version && !!info.ffmpeg_path;
  return Response.json({ ok, ...info }, { status: ok ? 200 : 500 });
}
