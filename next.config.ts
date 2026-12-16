import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // ffmpeg-static resolves its binary path at runtime — keep it external.
  serverExternalPackages: ["ffmpeg-static"],

  // Native binaries are spawned, not imported, so the file tracer can't
  // see them. Ship them explicitly with the API functions.
  outputFileTracingIncludes: {
    "/api/info": ["./bin/yt-dlp"],
    "/api/health": ["./bin/yt-dlp", "./node_modules/ffmpeg-static/ffmpeg"],
    "/api/download": ["./bin/yt-dlp", "./node_modules/ffmpeg-static/ffmpeg"],
  },
};

export default nextConfig;
