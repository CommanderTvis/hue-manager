---
id: hue-manager
type: goal-and-requirements
status: active
title: Hue Manager
tags: [product, scope]
---

## Goal

Hue Manager is a self-hosted daemon that keeps a Philips Hue home on an all-day lighting
schedule, plus an installable web client and an MCP endpoint that expose the same control
surface. It exists because Hue's own all-day scenes forget themselves whenever a lamp is
switched off at the wall, and because Hue ships no desktop control at all — so the phone becomes
a hard dependency for turning on a light.

It is built for one person controlling one home from a VDS they own. There are no accounts,
no tenants and no roles: a single password gates the client, and a single OAuth grant connects
the server to one Philips account.

## The system

The server is the only long-lived component. It holds the Philips OAuth grant, runs the
automation loop, caches all bridge state, serves the web client, answers both the REST API and
MCP, and is the OAuth authorization server for MCP clients. Clients are thin: they poll, render
and issue writes.

```mermaid
graph LR
    subgraph Clients
        UI[Browser / PWA]
        MCPC[Claude / MCP client]
    end

    Caddy[Caddy<br/>TLS]
    App[Server<br/>Bun executable]
    Cloud[Philips Cloud]
    Bridge[Hue Bridge]

    UI -->|password JWT| Caddy
    MCPC -->|OAuth bearer| Caddy
    Caddy --> App
    App -->|OAuth2 REST, rate limited| Cloud
    Cloud --> Bridge
```

### How the bridge is reached

!control select bridge-access
= Philips Cloud Remote API over OAuth2 — the server needs no route into the home LAN, so it can live on a rented VDS
- Local bridge HTTP on the LAN — no Philips app registration, no token refresh, no HTTPS requirement, but the server must sit inside the home network
- LAN bridge reached over a VPN mesh — keeps local latency and no cloud dependency, at the cost of running a tunnel on the bridge's network

> [!IMPORTANT]
> Philips only issues Remote API grants to an HTTPS redirect URI on a real domain. Localhost
> and bare IPs are rejected, which is why Caddy with automatic Let's Encrypt certificates is
> part of the minimum deployment rather than an optional extra.

### Language and runtime

!control select server-runtime
= TypeScript compiled by Bun into one executable with bytecode — one language for server and client, first-tier MCP SDK support, and one process on a RAM-constrained VDS
- Kotlin on Quarkus as a GraalVM native image — what version 1 was; a long native build, a second language for any web-first client, and Ory Hydra alongside
- TypeScript compiled ahead of time (scriptc, `bun compile`) — machine code instead of a JavaScript engine, but experimental

### State freshness

All reads — REST, MCP, and automation's own sync checks — are served from an in-memory
snapshot refreshed on a fixed interval. Writes patch the snapshot optimistically so a client
sees its own change before the next refresh lands.

!control select state-freshness
= Server-side 5s cache with 500ms/10s client polling — a fixed number of Philips calls regardless of how many clients are connected, which keeps the app inside Hue's rate limits
- Server-push over SSE or WebSocket — clients see changes without a poll interval of latency, and idle clients cost nothing
- Pass-through reads with no cache — always current, but N+1 Philips calls per sync poll per client
- Hue v2 event stream — the bridge reports changes instead of being asked, if the Remote API exposes it

Philips' limits are enforced on the way out with token buckets: 10 requests per second for
lights, 1 per second for groups. OAuth and bridge-linking calls bypass them as one-time setup.

## Authentication

Two bearer schemes coexist on the same origin and are never accepted in each other's place.

!control select spa-session-auth
= Password to an HS256 session JWT — the password crosses the wire once at login, and validation is a local signature check with no session store
- Server-side session cookie — revocable, and nothing sensitive is held in the client
- OAuth for the web client too — one scheme for everything, at the cost of a redirect on every login

!control select mcp-authorization
= `oidc-provider` inside the server, persisting to SQLite — a certified implementation with dynamic client registration, on the same origin as `/mcp` as claude.ai requires, and no second container
- Ory Hydra beside the server — what version 1 used; another process and database to run
- The MCP SDK's legacy authorization router — frozen and deprecated upstream
- A static shared bearer token — trivial to operate, and rejected by clients that insist on discovery

Because anyone can register a client, the password is asked on every authorization and no login
is remembered.

Both password forms allow 5 attempts a minute per client address. Cloudflare Turnstile is optional
on top, so an installation without a Cloudflare account still works.

## Persistence

!control select settings-persistence
= SQLite on a named volume — survives restarts and redeploys, and is built into the runtime
- PostgreSQL — concurrent writers and real migrations, for a second container and a backup story
- Write settings back into `.env` — Philips rotates the refresh token on every refresh and a rewritten env file does not reach a running process

`.env` holds bootstrap secrets that an operator sets (password hash, JWT secret, Hue client
credentials, region, timezone). SQLite holds what changes at runtime: settings, on/off state,
the rotating Philips tokens, and OAuth keys, clients and grants. Lamp overrides and reachability
tracking are ephemeral by design.

## Clients

!control select ui-toolkit
= Solid with native HTML controls, installed as a PWA — one target, nothing to sign or sideload, and iOS comes with it
- Compose Multiplatform — what version 1 used, with desktop, Android and Wasm packaging
- A desktop shell around the web client — for a desktop app, at the cost of a second build and release pipeline

The client has no offline features and no service worker. It keeps only the session JWT, in
`localStorage`.

## Build and deployment

One multi-stage Dockerfile, used by `docker compose up --build` and CI: Bun builds the web client
and the server executable, runs type checks and tests (again against the executable), and a
distroless stage ships both. Containers run with a read-only root filesystem, no capabilities,
`no-new-privileges` and a `/tmp` tmpfs; the only writable path is the data volume.

!control select image-delivery
= Prebuilt image from GHCR, tagged by commit SHA
- Build from source on the target host — no registry and no CI dependency
- Publish versioned release tags — reproducible rollbacks, once versions mean something

## Decisions

Automation is opt-out: every lamp the bridge reports is automated unless its id is in
`excludedLampIds`. Adding a lamp to the home should not require adding it to the app.

Manual changes are respected for one hour and then revert to the schedule. The same "clear
override" affordance appears when a lamp is merely detected out of sync with its automation
target — changed by Google Home, Alexa or the official Hue app — so control can always be
handed back without hunting for which app took it.

Lamps in an active Hue Sync entertainment group are surrendered entirely: automation skips
them and the UI hides their toggle, brightness and picker rather than disabling them.

The daylight model is deliberately coarse — sun down means warm white at full brightness, sun
up means off, with orange evening and dim orange night profiles after a user-set time. Sunrise
and sunset come from the NOAA Solar Calculator over the configured coordinates, so there is no
external API and no key to manage.

A 10-minute heartbeat re-applies automation state. This is what makes the schedule survive a
lamp being switched off at the wall and back on, which is the failure Hue's own scenes have.

## Invariants

Session JWTs and OAuth access tokens are never accepted in each other's place.

The OAuth issuer is always the app's public origin.

Read paths make zero Philips Cloud calls. Only the cache refresh loop and explicit writes talk
to the network, and every bridge call passes through a rate limiter.

Operator secrets live in `.env`; runtime state lives in SQLite and is never written back.

`/api`, `/mcp`, `/oauth` and `/.well-known` stay out of the web client's catch-all, which resolves
only within the web directory.

Containers stay runnable with a read-only root filesystem. Anything the server needs to write
goes to `/app/data` or to tmpfs.

## Out of scope

Multiple users, roles or per-user lamp visibility. One password, one household.

Local-network bridge access, discovery or fallback.

Native desktop and mobile apps, and offline use.

Scene management, room grouping and timers beyond the daylight model and per-lamp schedules.

Any state store shared between server instances. One process owns the automation, the cache
and the heartbeat.
