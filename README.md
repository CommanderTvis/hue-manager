# Hue Manager

Self-hosted daylight automation and control for Philips Hue, with a web app you can install on a
phone or computer and an MCP endpoint for AI assistants. It keeps an all-day lighting schedule
running without manual re-triggering and controls your lamps without the official phone app.

## Features

- Day/night cycle that follows the sun at your location: warm white when it is dark, lamps off
  while the sun is up, and orange evening and night profiles from times you choose. Colors and
  brightness of each profile are editable.
- Individual schedules per lamp, with several intervals, weekdays, brightness, and white
  temperature or color.
- Automation resumes on its own after a lamp is switched off and back on.
- Manual changes apply for one hour, then revert to the schedule. Changes made by other apps are
  detected and can be handed back to automation.
- A Hue switch or smart button can toggle all automated lamps.
- Lamps in an active Hue Sync entertainment session are left untouched until it ends.
- One installable web app (PWA) for iOS, Android and desktop, kept in sync across devices, with
  light and dark themes.
- A single server process: no separate authorization server or database service.

## Architecture

```mermaid
graph LR
    subgraph You
        UI[Browser / PWA]
        Claude[Claude / MCP client]
    end

    Server[Hue Manager server<br/>automation · cache · MCP · OAuth]
    Cloud[Philips Cloud]
    Bridge[Hue Bridge]

    UI -->|HTTPS| Server
    Claude -->|MCP + OAuth| Server
    Server -->|OAuth2 / REST| Cloud
    Cloud --> Bridge
```

Everything is TypeScript. The server is compiled with [Bun](https://bun.com) into one executable;
the web app is written in [Solid](https://www.solidjs.com). Settings, Philips tokens and OAuth
state live in a SQLite file.

The server reaches the bridge through Philips Cloud over OAuth2, so it needs no local network
access, port forwarding or VPN.

## Deployment

You need a server with Docker, a domain pointing to it, and an app registered at the
[Hue developer portal](https://developers.meethue.com/add-new-hue-remote-api-app/) with the
callback URL `https://<your domain>/api/hue/callback`. HTTPS is mandatory for Philips OAuth.

```bash
cp .env.example .env               # see "Configuration" below
cp Caddyfile.example Caddyfile     # replace yourdomain.com
docker compose -f docker-compose.prod.yml up -d
```

This runs the published image behind Caddy, which obtains the TLS certificate. Set `APP_TAG` to
`sha-<commit>` to pin a version. To build the image from source and serve it on
`localhost:8080` without Caddy, run `docker compose up --build`.

The image is built for `linux/amd64` and `linux/arm64`. It is distroless (glibc only, no shell
or package manager) and runs as an unprivileged user with a read-only filesystem, no capabilities
and a process limit.

Then open the app, log in, and authorize the bridge once: log in to Philips, press the link button
on the bridge, and complete the setup.

## Configuration

All configuration is in environment variables; `.env.example` documents each of them.

| Variable | Meaning |
|---|---|
| `HUE_PASSWORD_HASH` | SHA-256 of your password: `printf '%s' 'password' \| shasum -a 256 \| cut -d' ' -f1` |
| `HUE_JWT_SECRET` | Session signing secret, at least 32 bytes: `openssl rand -base64 48` |
| `HUE_TURNSTILE_SITE_KEY`, `HUE_TURNSTILE_SECRET_KEY` | Optional Cloudflare Turnstile on both password forms; set both or neither |
| `HUE_CLIENT_IP_HEADER` | Header with the client address for the limit of 5 password attempts a minute, default `x-forwarded-for` |
| `HUE_REGION` | `latitude,longitude` for sunrise and sunset |
| `HUE_CLIENT_ID`, `HUE_CLIENT_SECRET`, `HUE_APP_ID` | Credentials of your Hue developer app |
| `HUE_REDIRECT_URI` | The callback URL registered with Philips |
| `APP_PUBLIC_URL` | Public HTTPS origin of this app; MCP authorization depends on it |
| `HUE_TIMEZONE` | IANA zone, default `Europe/Berlin` |
| `HUE_PSEUDO_SUNSET` | Default evening time, `21:05` |
| `DATABASE_PATH` | SQLite file, default `data/hue.db` (set by the Compose files) |

## Installing the app

Open it over HTTPS and choose "Install app" (Chrome, Edge), "Add to Home Screen" (iOS Safari) or
"Add to Dock" (macOS Safari). It needs a connection to the server and does not work offline.

## MCP

Add `https://<your domain>/mcp` as a connector in your assistant, for example:

```bash
claude mcp add --transport http hue https://<your domain>/mcp
```

Authorization uses OAuth 2.1 with dynamic client registration; you enter the password on a page
that names the client asking for access.

| Tool | What it does |
|---|---|
| `get_lamp_state` | State of one lamp and what controls it |
| `set_lamp_state` | Power, brightness, color or temperature of one lamp, as a manual override |
| `set_all_lamps` | The same for all lamps |
| `clear_lamp_override` | Returns a lamp to automation |
| `get_automation_status` | Current mode, target color and overridden lamps |
| `wake_up`, `go_to_sleep` | "Lamps on" and "Lamps off" |

The `hue://lamps` resource lists all lamps with their state.

## Upgrading from 1.x

The configuration, database, Hue authorization and API paths carry over.

- Remove the `hydra` services, their volume and the `HYDRA_*` settings from your Compose setup.
- Remove the reverse proxy routes for `/oauth2/*` and `/.well-known/jwks.json`; send everything
  to the app.
- Make sure `APP_PUBLIC_URL` is your public HTTPS origin.
- Remove and re-add the MCP connector: clients registered before are unknown to the new server.
- The native desktop and Android apps are legacy and no longer updated; install the web app
  instead.

## Development

Git is all you need to install: `scripts/mise` (`scripts\mise.cmd` on Windows) downloads a
checksum-pinned [mise](https://mise.jdx.dev) on first use, and mise installs the pinned Bun. It
fetches with `curl` or `wget`. A mise you already have is used instead.

```bash
git clone https://github.com/CommanderTvis/hue-manager && cd hue-manager
scripts/mise run build        # dist/web and dist/hue-manager
scripts/mise run check        # types, tests, build, end-to-end tests of the executable
scripts/mise run dev:server   # reads .env, listens on :8080
scripts/mise run dev:web      # http://localhost:5173, proxies the API to :8080
scripts/mise tasks            # the list
```

With Bun 1.4.5 installed, the same scripts run directly (`bun install`, `bun run check`). Only the
container image needs Docker.

To run the built executable locally, export the variables (it does not read `.env`) and set
`WEB_DIR=dist/web`. See `AGENTS.md` for the technical reference.
