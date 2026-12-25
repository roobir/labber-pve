# syntax=docker/dockerfile:1

# Build stage: always runs on the machine doing the build (never emulated),
# whatever platform the image is being built FOR. That is safe because every
# dependency here is plain JavaScript (no native addons), and it avoids running
# Node under QEMU when cross-building the arm64 image, which is slow and has
# crashed with "Illegal instruction" on CI runners.
FROM --platform=$BUILDPLATFORM node:24.24.0-alpine AS build

WORKDIR /app

# --omit=optional: the only optional packages are ssh2's native speed-up
# (cpu-features, nan, buildcheck); ssh2 runs without them, and their bundled
# C++ sources carry upstream CI Dockerfiles that image scanners flag.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional --ignore-scripts

# ssh2 (the labber gateway's SSH client) publishes its test suite, whose
# fixtures are real private keys; they and its examples/CI files are never
# loaded, so they are removed -- and the build refuses ANY private-key file
# left anywhere in node_modules.
RUN rm -rf node_modules/ssh2/test node_modules/ssh2/examples node_modules/ssh2/.github && \
    if grep -rlE -- '^-----BEGIN [A-Z ]*PRIVATE KEY-----$' node_modules; then \
      echo "private key file(s) above found in node_modules" >&2; exit 1; \
    fi

COPY server.js healthcheck.js ./
COPY lib ./lib
COPY routes ./routes
COPY public ./public
COPY runbooks ./runbooks

# OpenShift's restricted SCC runs containers as an arbitrary, unpredictable
# UID but always keeps them in the root group (gid 0) -- group-own
# everything and make it group-writable so that works, rather than assuming
# a fixed UID the way plain Docker/Podman/vanilla k3s would tolerate.
RUN mkdir -p /out/labs/.state && \
    chown -R 1001:0 /out/labs && \
    chmod -R 0775 /out/labs && \
    chgrp -R 0 /app && \
    chmod -R g=u /app

# Final image: just the files above (ownership and permissions are carried
# over by COPY), so there is no RUN step left to emulate on another platform.
FROM node:24.24.0-alpine

WORKDIR /app

# The node image ships npm, npx, corepack and yarn for building; labber never runs
# them, and their bundled packages (tar, glob, minimatch) are what image scanners
# (Trivy, Sysdig) report. Removed here: a busybox rm is safe under emulation, unlike
# running npm itself, which is why everything else happens in the build stage.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v*

COPY --from=build /app /app
# The parent folder is copied, not /out/labs itself: Docker gives a folder that it
# creates to root, mode 0755, and a new volume takes that over, so labber could not
# write to it. A folder inside a copied one keeps its owner.
COPY --from=build /out/ /

# LABBER_COMMIT: the git commit the image is built from (the GitHub workflow passes
# it), shown in Settings -> About.
ARG LABBER_COMMIT=""
ENV LABS_DIR=/labs \
    LABBER_COMMIT=${LABBER_COMMIT}
VOLUME /labs

# http-proxy (the web rp reverse proxy) still calls util._extend, which Node 24
# deprecates (DEP0060): it works, but would print a warning on the first proxied
# request. Silence just that one warning, not warnings in general.
ENV NODE_OPTIONS=--disable-warning=DEP0060

EXPOSE 8080

# healthcheck.js asks /healthz on 127.0.0.1:$PORT (default 8080); exec form, no shell needed.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["node", "healthcheck.js"]

# Respected as-is under Docker/Podman/k3s; OpenShift substitutes its own
# random UID at deploy time regardless of this line -- the chgrp/chmod above
# is what actually makes both cases work, not this USER directive itself.
USER 1001

CMD ["node", "server.js"]
