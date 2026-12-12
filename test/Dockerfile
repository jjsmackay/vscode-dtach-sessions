# Everything `npm test` needs, so the suite runs with no host setup.
# Build and run it with `npm run test:container` (see test/container.sh).
FROM node:24-trixie-slim

# dtach, python3 (the hook forwarder), lsof and procps (pid and cwd lookups),
# xvfb for a display, and the libraries Electron needs to start.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates dtach python3 lsof procps xvfb xauth \
      libnss3 libatk-bridge2.0-0t64 libgtk-3-0t64 libgbm1 libasound2t64 \
      libxss1 libsecret-1-0 libxkbfile1 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /repo
