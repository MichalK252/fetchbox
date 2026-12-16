"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

// ─── Types (mirror lib/ytdlp.ts) ────────────────────────────────────

interface VideoFormat {
  format_id: string;
  ext: string;
  resolution: string;
  height: number | null;
  fps: number | null;
  filesize: number | null;
  vcodec: string | null;
  has_audio: boolean;
  audio_only: boolean;
}

interface VideoInfo {
  title: string;
  thumbnail: string | null;
  duration: number | null;
  extractor: string | null;
  webpage_url: string;
  formats: VideoFormat[];
}

type Phase =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "preparing"; format: VideoFormat; startedAt: number }
  | { kind: "transferring"; format: VideoFormat; received: number; total: number | null }
  | { kind: "done"; fileName: string }
  | { kind: "error"; message: string };

// ─── Helpers ────────────────────────────────────────────────────────

function formatBytes(bytes: number | null): string {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatCodecName(vcodec: string | null): string {
  if (!vcodec || vcodec === "none") return "";
  if (vcodec.startsWith("avc1") || vcodec.startsWith("h264")) return "H.264";
  if (vcodec.startsWith("av01")) return "AV1";
  if (vcodec.startsWith("vp9") || vcodec.startsWith("vp09")) return "VP9";
  if (vcodec.startsWith("vp8") || vcodec.startsWith("vp08")) return "VP8";
  if (vcodec.startsWith("hev") || vcodec.startsWith("hvc") || vcodec.startsWith("h265")) return "H.265";
  return vcodec.split(".")[0].toUpperCase();
}

function formatDuration(seconds: number | null): string {
  if (seconds === null) return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

function fileNameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const star = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (star) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      /* fall through */
    }
  }
  return header.match(/filename="([^"]+)"/i)?.[1] ?? null;
}

async function readError(res: Response): Promise<string> {
  try {
    const data = await res.json();
    if (data?.error) return data.error;
  } catch {
    /* not JSON */
  }
  if (res.status === 504) return "The server ran out of time. Try a lower quality or a shorter video.";
  return `Server error (${res.status})`;
}

// ─── Format button ──────────────────────────────────────────────────

function FormatButton({ f, onClick, disabled }: { f: VideoFormat; onClick: () => void; disabled: boolean }) {
  const label =
    f.format_id === "best" || f.audio_only ? f.resolution : `${f.resolution} ${f.ext.toUpperCase()}`;
  const sub =
    f.format_id === "best" ? "MP4 · auto" : f.audio_only ? "M4A" : formatCodecName(f.vcodec);
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="flex items-center justify-between rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 text-left transition-all hover:border-zinc-400 dark:hover:border-zinc-600 group outline-none disabled:opacity-50 disabled:pointer-events-none"
    >
      <div className="flex items-center gap-2.5">
        <span className="font-bold text-base text-zinc-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
          {label}
        </span>
        {sub && <span className="text-[10px] text-zinc-400 dark:text-zinc-500 font-medium">{sub}</span>}
      </div>
      {f.filesize ? (
        <span className="text-xs font-mono font-medium text-zinc-500 dark:text-zinc-400">
          {formatBytes(f.filesize)}
        </span>
      ) : null}
    </button>
  );
}

function FormatGroup({
  title,
  formats,
  onPick,
  disabled,
}: {
  title: string;
  formats: VideoFormat[];
  onPick: (f: VideoFormat) => void;
  disabled: boolean;
}) {
  if (!formats.length) return null;
  return (
    <div className="flex flex-col gap-2.5">
      <span className="text-xs font-bold tracking-wider uppercase text-zinc-400 dark:text-zinc-500">{title}</span>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {formats.map((f) => (
          <FormatButton key={f.format_id} f={f} onClick={() => onPick(f)} disabled={disabled} />
        ))}
      </div>
    </div>
  );
}

// ─── Cookies panel ──────────────────────────────────────────────────

const COOKIES_KEY = "fetchbox:cookies";

function CookiesPanel({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const active = value.trim().length > 0;
  return (
    <details className="group text-sm" open={active || undefined}>
      <summary className="mx-auto flex w-fit cursor-pointer select-none items-center gap-2 text-xs font-medium text-zinc-400 hover:text-zinc-600 dark:text-zinc-500 dark:hover:text-zinc-300 marker:content-none">
        Advanced: use your own cookies
        {active && (
          <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
            On
          </span>
        )}
      </summary>

      <div className="mt-3 flex flex-col gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-4 dark:border-zinc-800 dark:bg-zinc-900">
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-700 dark:bg-amber-950/30 dark:text-amber-400">
          Only for advanced users. Most sites work without this. Cookies give full access to the
          account they come from, so only use a spare account.
        </p>
        <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
          Some sites block downloads from servers unless the request comes from a logged-in user.
          Cookies let the server act as your browser session for that site.
        </p>
        <ol className="list-decimal pl-5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400 space-y-1">
          <li>
            Install a cookie export extension, e.g. <strong>Get cookies.txt LOCALLY</strong> or{" "}
            <strong>Cookie-Editor</strong> (Chrome / Firefox).
          </li>
          <li>Open the site (e.g. youtube.com) and log in. A spare account is safest.</li>
          <li>Export the cookies (Netscape / cookies.txt or JSON) and paste them below.</li>
        </ol>
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          spellCheck={false}
          rows={5}
          placeholder={"# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1767225600\tSID\t…"}
          className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono text-[11px] outline-none focus:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
        />
        <div className="flex items-center justify-between gap-3">
          <p className="text-[11px] text-zinc-400">
            Saved only in this browser. Sent with each request and deleted from the server right after.
          </p>
          {active && (
            <button
              type="button"
              onClick={() => onChange("")}
              className="shrink-0 text-xs font-semibold text-zinc-500 hover:text-red-600 dark:text-zinc-400"
            >
              Clear
            </button>
          )}
        </div>
      </div>
    </details>
  );
}

// ─── Page ───────────────────────────────────────────────────────────

export default function Home() {
  const [url, setUrl] = useState("");
  const [info, setInfo] = useState<VideoInfo | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [elapsed, setElapsed] = useState(0);
  const [cookies, setCookies] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Cookies live in localStorage only — load once, save on change.
  useEffect(() => {
    const saved = localStorage.getItem(COOKIES_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time hydration from localStorage
    if (saved) setCookies(saved);
  }, []);

  function updateCookies(value: string) {
    setCookies(value);
    if (value.trim()) localStorage.setItem(COOKIES_KEY, value);
    else localStorage.removeItem(COOKIES_KEY);
  }

  function stopTimer() {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  }

  function reset() {
    abortRef.current?.abort();
    stopTimer();
    setInfo(null);
    setPhase({ kind: "idle" });
    setUrl("");
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setInfo(null);
    setPhase({ kind: "loading" });

    try {
      const res = await fetch("/api/info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim(), cookies: cookies.trim() || undefined }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        setPhase({ kind: "error", message: await readError(res) });
        return;
      }
      setInfo(await res.json());
      setPhase({ kind: "ready" });
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "Network error" });
    }
  }

  async function handlePick(format: VideoFormat) {
    if (!info) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const startedAt = Date.now();
    setElapsed(0);
    stopTimer();
    timerRef.current = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    setPhase({ kind: "preparing", format, startedAt });

    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: info.webpage_url || url.trim(),
          format: format.format_id,
          title: info.title,
          cookies: cookies.trim() || undefined,
        }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        stopTimer();
        setPhase({ kind: "error", message: await readError(res) });
        return;
      }

      const total = Number(res.headers.get("Content-Length")) || null;
      const fileName =
        fileNameFromDisposition(res.headers.get("Content-Disposition")) ??
        `${info.title}.${format.audio_only ? "m4a" : "mp4"}`;
      const type = res.headers.get("Content-Type") ?? "application/octet-stream";

      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      setPhase({ kind: "transferring", format, received, total });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        setPhase({ kind: "transferring", format, received, total });
      }
      stopTimer();

      if (total && received < total) {
        setPhase({ kind: "error", message: "The download was interrupted. Please try again." });
        return;
      }

      const blob = new Blob(chunks as BlobPart[], { type });
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 60_000);
      setPhase({ kind: "done", fileName });
    } catch (err) {
      stopTimer();
      if (ctrl.signal.aborted) return;
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "Network error" });
    }
  }

  const busy = phase.kind === "preparing" || phase.kind === "transferring";
  const formats = info?.formats ?? [];
  const best = formats.filter((f) => f.format_id === "best");
  const mp4 = formats.filter((f) => f.format_id !== "best" && !f.audio_only && f.ext === "mp4");
  const webm = formats.filter((f) => !f.audio_only && f.ext === "webm");
  const other = formats.filter(
    (f) => f.format_id !== "best" && !f.audio_only && f.ext !== "mp4" && f.ext !== "webm",
  );
  const audio = formats.filter((f) => f.audio_only);

  return (
    <div className="flex flex-col min-h-screen items-center justify-between p-6 sm:p-10 font-sans bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 transition-colors">
      <main className="w-full max-w-2xl flex flex-col gap-8 my-auto">
        <header className="flex items-center justify-between">
          <button onClick={reset} className="group text-left outline-none">
            <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
              Fetchbox
            </h1>
          </button>
          {info && (
            <button
              onClick={reset}
              className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-all"
            >
              ← Fetch another
            </button>
          )}
        </header>

        {!info && (
          <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-3">
            <input
              id="url-input"
              type="url"
              inputMode="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="Paste video URL..."
              required
              className="flex-1 rounded-xl border border-zinc-200 bg-white px-4 py-3.5 text-sm outline-none transition-all placeholder:text-zinc-400 focus:border-zinc-400 focus:ring-2 focus:ring-zinc-400/20 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-700"
            />
            <button
              id="submit-btn"
              type="submit"
              disabled={phase.kind === "loading"}
              className="rounded-xl bg-white px-6 py-3.5 text-sm font-semibold text-zinc-900 border border-zinc-200 shadow-sm transition-all hover:bg-zinc-100 dark:hover:bg-zinc-200 active:scale-95 disabled:opacity-50"
            >
              {phase.kind === "loading" ? "Fetching…" : "Fetch"}
            </button>
          </form>
        )}

        {!info && phase.kind !== "loading" && phase.kind !== "error" && (
          <p className="-mt-4 text-xs text-zinc-400 dark:text-zinc-500">
            Works with TikTok and 1,000+ other sites. YouTube, Instagram and a few others may be
            temporarily unavailable.
          </p>
        )}

        {phase.kind === "loading" && (
          <div className="flex items-center gap-2.5 text-sm text-zinc-500 dark:text-zinc-400">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-800 border-t-transparent dark:border-zinc-200 dark:border-t-transparent" />
            Reading video information…
          </div>
        )}

        {phase.kind === "error" && !info && (
          <div className="rounded-xl bg-red-50 p-4 text-sm text-red-600 dark:bg-red-950/40 dark:text-red-400 border border-red-200 dark:border-red-900/50">
            {phase.message}
          </div>
        )}

        {info && (
          <div className="rounded-2xl border border-zinc-200 bg-white shadow-xl shadow-zinc-200/50 dark:border-zinc-800 dark:bg-zinc-900 dark:shadow-none overflow-hidden">
            {info.thumbnail && (
              <div className="relative aspect-video w-full overflow-hidden bg-zinc-900">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={info.thumbnail}
                  alt={info.title}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
                {info.duration ? (
                  <span className="absolute bottom-3 right-3 rounded-md bg-black/75 px-2 py-1 text-xs font-medium text-white">
                    {formatDuration(info.duration)}
                  </span>
                ) : null}
              </div>
            )}

            <div className="p-6 flex flex-col gap-6">
              <div>
                <h2 className="text-xl font-bold leading-snug tracking-tight text-zinc-900 dark:text-white">
                  {info.title}
                </h2>
                {info.extractor && (
                  <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">{info.extractor}</p>
                )}
              </div>

              {phase.kind === "preparing" && (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-2.5 text-sm font-medium text-zinc-600 dark:text-zinc-300">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-800 border-t-transparent dark:border-zinc-200 dark:border-t-transparent" />
                    Preparing {phase.format.resolution} on the server… {elapsed}s
                  </div>
                  <div className="h-2.5 w-full rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                    <div className="h-full w-1/3 rounded-full bg-zinc-800 dark:bg-zinc-200 animate-pulse" />
                  </div>
                  <p className="text-xs text-zinc-400">Longer or HD videos can take a minute.</p>
                </div>
              )}

              {phase.kind === "transferring" && (
                <div className="flex flex-col gap-2">
                  <div className="h-2.5 w-full rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-zinc-800 dark:bg-zinc-200 transition-all duration-200"
                      style={{ width: phase.total ? `${Math.min(100, (phase.received / phase.total) * 100)}%` : "50%" }}
                    />
                  </div>
                  <div className="flex justify-between text-xs text-zinc-500 dark:text-zinc-400 font-mono">
                    <span>Downloading {phase.format.resolution}</span>
                    <span>
                      {formatBytes(phase.received)}
                      {phase.total ? ` / ${formatBytes(phase.total)}` : ""}
                    </span>
                  </div>
                </div>
              )}

              {phase.kind === "done" && (
                <div className="flex items-center gap-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 p-4 text-sm text-emerald-700 dark:text-emerald-400">
                  ✓ Saved <span className="font-medium break-all">{phase.fileName}</span>
                </div>
              )}

              {phase.kind === "error" && (
                <div className="rounded-xl bg-red-50 dark:bg-red-950/40 p-4 border border-red-200 dark:border-red-900/50 text-sm text-red-600 dark:text-red-400">
                  {phase.message}
                </div>
              )}

              <div className="flex flex-col gap-6">
                <FormatGroup title="Recommended" formats={best} onPick={handlePick} disabled={busy} />
                <FormatGroup title="MP4 Videos" formats={mp4} onPick={handlePick} disabled={busy} />
                <FormatGroup title="WEBM Videos" formats={webm} onPick={handlePick} disabled={busy} />
                <FormatGroup title="Other Options" formats={other} onPick={handlePick} disabled={busy} />
                <FormatGroup title="Audio" formats={audio} onPick={handlePick} disabled={busy} />
              </div>
            </div>
          </div>
        )}

        <CookiesPanel value={cookies} onChange={updateCookies} />
      </main>

      <footer className="w-full text-center py-4 text-xs font-medium text-zinc-400 dark:text-zinc-600 mt-10">
        Michas223
      </footer>
    </div>
  );
}
