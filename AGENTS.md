# Hue Manager - Project Memory

@TASK.md - project design, motivation, and requirements specification.

## Overview

A self-hosted Philips Hue daemon and its web client, all in TypeScript.

- `src/server/` — the server, compiled with Bun into one executable
- `src/web/` — the Solid 2 client, installable as a PWA; the only client
- `src/shared/` — wire types and schedule validation used by both
- `test/` — `bun test`; `app.test.ts` is end to end against a fake Philips Cloud

```
Browser / PWA ──HTTP, session JWT──┐
                                   ├─▶ Server ──OAuth2/REST──▶ Philips Cloud ──▶ Hue Bridge
MCP client ─────MCP, OAuth token───┘
```

Deployment: Docker on a VDS behind Caddy. The production server is RAM-constrained, so keep it to
one process (the executable runs with `--smol`) and weigh the memory cost of new dependencies.

## Commands

```bash
bun install
bun run dev:server        # reads .env; port 8080
bun run dev:web           # Vite on :5173, proxies the API to :8080
bun run typecheck
bun test
bun run build             # dist/web + dist/hue-manager
HUE_BIN=dist/hue-manager bun test test/app.test.ts   # end to end against the executable
```

The Dockerfile runs all of the above except the dev servers, so an image that builds has passed.
No linter or formatter is configured.

## Gotchas

- Never add `--minify` to the server build. `oidc-provider` looks up TTLs and storage models by
  class name; minified, access tokens are issued without an expiry (`--keep-names` does not help).
- `--bytecode` needs `--format=esm` because of top-level `await`.
- `oidc-provider` supports Node LTS only and prints "Unsupported runtime" under Bun. The end-to-end
  test is what shows it works; run it after upgrading Bun or the library.
- Solid 2 differs from 1.x (two-argument `createEffect`, draft store setters, `onSettled`); read
  `node_modules/solid-js/CHEATSHEET.md` before writing components. Check changes in `dev:web`, where
  reactivity mistakes are reported in the console.
- The Vite proxy keys are regular expressions so that `/api.ts` is not proxied.
- The Hue API returns stale `hue`/`sat` in color temperature mode: check `colorMode` first.
- SQLite JSON written by version 1 (Kotlin) omits default values; keep the zod defaults in
  `schemas.ts`.

## Server

`app.ts` wires everything. It serves `node:http` because `oidc-provider` needs it; `web-http.ts`
adapts to fetch-style handlers for the rest.

- `hue-client.ts` — Philips Remote API, token refresh, rate limits (10/s lights and sensors,
  1/s groups). Philips rotates the refresh token, so tokens persist in SQLite.
- `hue.ts` — in-memory cache refreshed every 5 s. Reads never call Philips; writes patch the cache.
- `automation.ts` — day/night cycle, individual schedules, 1-hour overrides, smart button,
  Hue Sync handover, 10-minute heartbeat.
- `api.ts` — REST API; `mcp.ts` — MCP tools and `hue://lamps`; `oauth.ts` — authorization server.

### Configuration

Environment only (`.env` is loaded by Bun): see `.env.example`. Bootstrap secrets live there;
everything changed at runtime lives in SQLite (`DATABASE_PATH`).

SQLite `app_state` keys: `user_state`, `pseudo_sunset`, `night_time`, `daylight_color`,
`evening_color`, `night_color`, `excluded_lamp_ids`, `lamp_schedules`, `toggle_button_sensor_id`,
`hue_access_token`, `hue_refresh_token`, `hue_username`, `oauth_signing_key`, `oauth_cookie_key`.
The `oauth` table holds registered clients, grants and tokens. Overrides and reachability tracking
are not persisted.

## Authentication

- Web client: `POST /api/auth` with the password returns an HS256 JWT, sent as `Bearer`.
- MCP: OAuth 2.1 (code + PKCE, dynamic client registration). Endpoints are under `/oauth/`,
  discovery under `/.well-known/`, all on the app's public origin (`APP_PUBLIC_URL`, the issuer).
  Access tokens are opaque, bound to `<origin>/mcp`, and live an hour; refresh tokens live 30 days.
  Registration is open, so the password is asked on every authorization and the page names the
  client and its redirect URI.
- The two token kinds are never accepted in each other's place.

## API

- `POST /api/auth`
- `GET /api/hue/authorize`, `GET /api/hue/callback` (registered with Philips: do not move),
  `POST /api/hue/link`
- `GET /api/status`, `/api/sync`, `/api/lamps`, `/api/lamps/{id}`, `/api/groups`, `/api/sensors`,
  `/api/automation`, `/api/settings`
- `PUT /api/lamps/{id}`, `PUT /api/lamps/all`, `DELETE /api/lamps/{id}/override`,
  `POST /api/wakeup`, `POST /api/sleep`, `PUT /api/settings` — need the session token
- `POST`/`DELETE /api/sync/pending`
- `/mcp` — Streamable HTTP, needs an OAuth token

Reads, `/api/hue/link` and `/api/sync/pending` need no authentication.

## Behavior

Daylight cycle: sun down means warm white (CT 350) at full brightness, sun up means off; from the
evening time, bright orange; from the night time (default evening + 3 h), dim orange until
sunrise. "Lamps off" turns off cycle lamps. Sunrise and sunset come from the NOAA calculator for
`HUE_REGION`; 06:00 stands in for sunrise during polar day or night.

Every known lamp follows the cycle unless excluded or given an individual schedule. Individual
schedules run regardless of "Lamps on/off" and are re-applied every 30 s. Manual changes override
for one hour. A lamp is also shown as overridden when its state differs from its target beyond a
tolerance (changed by another app). A lamp that becomes reachable again gets automation at once.
Lamps in an active Hue Sync entertainment group are left alone and show no manual controls.

Clients poll `/api/sync` every 500 ms and lamps every 10 s, paused while hidden. Lamps with an
operation in flight are grayed out on every client; the mark expires after 5 s.

## Containers

GitHub CI builds and smoke-tests amd64 and arm64 on native runners, then publishes one
multi-architecture tag (the Forgejo mirror builds amd64 only).

Distroless `base-nossl` runtime (the executable needs glibc only; TLS and CA roots are Bun's own),
UID 1001, read-only root filesystem, no capabilities, process limit, `noexec` `/tmp`; only
`/app/data` is writable. The executable does not read `.env` or `bunfig.toml`. Code generation from
strings stays enabled: with it disallowed, `depd` (under `oidc-provider`) crashes at startup. Base images are pinned by digest and updated by Dependabot. `container/healthcheck.c` is built to `/app/healthcheck`, which the
Compose files (including the deploy repo's) call.
