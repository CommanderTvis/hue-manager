# Builds the web client and compiles the server into a single executable, then ships both on a
# distroless image with nothing but glibc: no shell, no package manager, no OpenSSL.
# Base images are pinned by digest; Dependabot raises the pins.

FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS build
WORKDIR /app
COPY package.json bun.lock ./
# No dependency lifecycle scripts run during the build.
RUN bun install --frozen-lockfile --ignore-scripts

COPY tsconfig.json vite.config.ts ./
COPY src src
COPY test test

# Commit hash shown by the web client (git isn't available in the image); passed by CI.
ARG BUILD_COMMIT=unknown
ENV BUILD_COMMIT=$BUILD_COMMIT
# The end-to-end tests run once more against the compiled executable: bundling can break what
# works from source.
RUN bun run typecheck && bun test && bun run build && HUE_BIN=dist/hue-manager bun test test/app.test.ts

# Fixed-purpose HTTP healthcheck; the runtime has no shell or curl.
FROM gcc:15@sha256:169ad652c36ea40af75d6a66682f527dbf0ad02982295d0a8c76f2ee803efeae AS healthcheck
COPY container/healthcheck.c /tmp/healthcheck.c
RUN gcc -Os -s -Wall -Wextra -Werror -static-pie -fPIE -fstack-protector-strong -D_FORTIFY_SOURCE=3 \
      -Wl,-z,relro,-z,now,-z,noexecstack -o /tmp/healthcheck /tmp/healthcheck.c \
    && mkdir -p /runtime-data

FROM gcr.io/distroless/base-nossl-debian13:nonroot@sha256:4006ac92504be607b70de01d1f64f38288c69fcd8faa820f6d3aed266ea32ac5
LABEL org.opencontainers.image.source=https://github.com/CommanderTvis/hue-manager
WORKDIR /app

# Everything is owned by root and read-only for the unprivileged user, except the data directory.
COPY --from=healthcheck --chown=1001:1001 --chmod=0700 /runtime-data/ /app/data/
COPY --from=healthcheck --chmod=0555 /tmp/healthcheck /app/healthcheck
COPY --from=build --chmod=0555 /app/dist/hue-manager /app/server
COPY --from=build /app/dist/web /app/web
USER 1001:1001

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD ["/app/healthcheck"]

ENTRYPOINT ["/app/server"]
