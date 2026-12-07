# Builds, tests and packages the Agent Pool extension in a clean Linux box.
# The extension itself runs inside VS Code on your machine, not in this container.
#
#   docker build --target test .                                  # typecheck + tests
#   docker build --target vsix --output type=local,dest=dist .    # writes dist/*.vsix

FROM node:22-bookworm-slim AS deps
# node-pty ships no Linux prebuild, so npm compiles it here. zsh: the shell-command
# test checks scripts with /bin/zsh, the macOS login shell the extension targets.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ zsh \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS test
COPY . .
RUN npm run typecheck && npm test

FROM test AS package
# The Linux node-pty build is only for the tests above; the VSIX uses node-pty's
# macOS and Windows prebuilds (build/ is excluded in .vscodeignore).
RUN mkdir /out && npx vsce package --skip-license --out /out/

FROM scratch AS vsix
COPY --from=package /out/ /
