/**
 * POST /api/info  { url }
 *
 * Runs yt-dlp to read title, thumbnail, duration and the available
 * qualities. Stateless — nothing is stored between requests, so it
 * works on serverless platforms such as Vercel.
 */

import { fetchMetadata, validateUrl, YtDlpError } from "@/lib/ytdlp";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  let body: { url?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  try {
    const url = validateUrl(body.url);
    const meta = await fetchMetadata(url, request.signal);
    return Response.json(meta);
  } catch (err) {
    const status = err instanceof YtDlpError ? err.status : 500;
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[info]", status, message);
    return Response.json({ error: message }, { status });
  }
}
