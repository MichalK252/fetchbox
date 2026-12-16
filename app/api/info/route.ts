/**
 * POST /api/info  { url, cookies? }
 *
 * Runs yt-dlp to read the title, thumbnail, duration and available
 * qualities. Stateless: nothing is stored between requests, so it
 * works on serverless platforms such as Vercel.
 */

import { fetchMetadata, validateUrl, YtDlpError } from "@/lib/ytdlp";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  let body: { url?: unknown; cookies?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  try {
    const url = validateUrl(body.url);
    const cookies = typeof body.cookies === "string" ? body.cookies : null;
    const meta = await fetchMetadata(url, { signal: request.signal, cookies });
    return Response.json(meta);
  } catch (err) {
    const status = err instanceof YtDlpError ? err.status : 500;
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[info]", status, message);
    return Response.json({ error: message }, { status });
  }
}
