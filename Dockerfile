FROM node:22-slim

# CA certificates are needed to download the yt-dlp binary during the build.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

# `npm run build` downloads the standalone yt-dlp binary into ./bin
# and then builds Next.js. ffmpeg comes from the ffmpeg-static package.
RUN npm run build

EXPOSE 3000
CMD ["npm", "start"]
