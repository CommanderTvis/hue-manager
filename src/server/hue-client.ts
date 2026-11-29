import type { Config } from "./config.ts";
import type { SettingsStore } from "./db.ts";
import { log } from "./log.ts";
import { RateLimiter } from "./rate-limiter.ts";

export interface HueLightState {
  on: boolean;
  bri?: number | null;
  hue?: number | null;
  sat?: number | null;
  xy?: number[] | null;
  ct?: number | null;
  colormode?: string | null;
  reachable?: boolean | null;
}

export interface HueLight {
  state: HueLightState;
  type: string;
  name: string;
}

export interface HueLightStateUpdate {
  on?: boolean;
  bri?: number;
  hue?: number;
  sat?: number;
  ct?: number;
  transitiontime?: number;
}

export interface HueGroup {
  name: string;
  lights: string[];
  type: string;
  state?: { all_on: boolean; any_on: boolean };
  stream?: { active: boolean };
}

export interface HueSensor {
  name: string;
  type: string;
  modelid?: string;
  productname?: string;
  state?: { buttonevent?: number; lastupdated?: string };
  config?: { reachable?: boolean; battery?: number };
}

export type LinkResult = { kind: "success" } | { kind: "button-not-pressed" } | { kind: "error"; message: string };

const TIMEOUT_MS = 30_000;

/**
 * Philips Hue access/refresh tokens and bridge username. Philips rotates the refresh token on every
 * refresh, so they are persisted in the settings database; `.env` values only seed the first run.
 */
export class TokenStore {
  accessToken: string | null;
  refreshToken: string | null;
  username: string | null;

  constructor(private readonly store: SettingsStore, seed: Config["hue"]) {
    const load = (key: string, fallback: string | null) => {
      const stored = store.get(key);
      if (stored?.trim()) return stored;
      if (fallback) store.put(key, fallback);
      return fallback;
    };
    this.accessToken = load("hue_access_token", seed.accessToken);
    this.refreshToken = load("hue_refresh_token", seed.refreshToken);
    this.username = load("hue_username", seed.username);
  }

  update(accessToken: string, refreshToken: string | null, username?: string): void {
    this.accessToken = accessToken;
    if (refreshToken?.trim()) this.refreshToken = refreshToken;
    if (username !== undefined) this.username = username;
    this.store.put("hue_access_token", accessToken);
    if (this.refreshToken) this.store.put("hue_refresh_token", this.refreshToken);
    if (this.username) this.store.put("hue_username", this.username);
  }
}

/** Philips Hue Remote (cloud) API. */
export class HueClient {
  needsReauthorization = false;
  private refreshing: Promise<boolean> | null = null;
  private readonly lightLimiter = new RateLimiter(10);
  private readonly groupLimiter = new RateLimiter(1);

  constructor(private readonly config: Config["hue"], readonly tokens: TokenStore) {}

  get isConfigured(): boolean {
    return this.tokens.accessToken !== null && this.tokens.username !== null;
  }

  authorizationUrl(redirectUri: string, state: string): string {
    const url = new URL("/v2/oauth2/authorize", this.config.apiUrl);
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      response_type: "code",
      state,
      redirect_uri: redirectUri,
      deviceid: "hue_manager_server",
      devicename: "Hue Manager Server",
      appid: this.config.appId,
    }).toString();
    return url.href;
  }

  async exchangeCode(code: string, redirectUri: string): Promise<boolean> {
    return this.requestTokens({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
  }

  /** Concurrent callers share one refresh: the refresh token is single-use. */
  refreshAccessToken(): Promise<boolean> {
    this.refreshing ??= this.doRefresh().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private async doRefresh(): Promise<boolean> {
    const refreshToken = this.tokens.refreshToken;
    const ok = refreshToken !== null && (await this.requestTokens({ grant_type: "refresh_token", refresh_token: refreshToken }));
    if (!ok) this.needsReauthorization = true;
    return ok;
  }

  private async requestTokens(form: Record<string, string>): Promise<boolean> {
    try {
      const basic = Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString("base64");
      const response = await fetch(new URL("/v2/oauth2/token", this.config.apiUrl), {
        method: "POST",
        headers: { Authorization: `Basic ${basic}` },
        body: new URLSearchParams(form),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) {
        log.error(`Hue token request (${form.grant_type}) failed: ${response.status} ${await response.text()}`);
        return false;
      }
      const body = (await response.json()) as { access_token?: string; refresh_token?: string };
      if (!body.access_token) {
        log.error(`Hue token request (${form.grant_type}) returned no access token`);
        return false;
      }
      this.tokens.update(body.access_token, body.refresh_token ?? null);
      this.needsReauthorization = false;
      return true;
    } catch (error) {
      log.error(`Hue token request (${form.grant_type}) failed`, error);
      return false;
    }
  }

  /** Presses the virtual link button, then creates the bridge username. */
  async linkBridge(): Promise<LinkResult> {
    const token = this.tokens.accessToken;
    if (token === null) return { kind: "error", message: "Not authenticated" };
    const send = (path: string, method: string, body: unknown) =>
      fetch(new URL(path, this.config.apiUrl), {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    try {
      const activation = await send("/route/api/0/config", "PUT", { linkbutton: true });
      if (!activation.ok) return { kind: "error", message: `Failed to activate link: ${activation.status}` };
      const body = await (await send("/route/api", "POST", { devicetype: "hue_manager#server" })).text();
      if (body.includes('"success"')) {
        const username = /"username":"([^"]+)"/.exec(body)?.[1];
        if (!username) return { kind: "error", message: "Could not parse username from response" };
        this.tokens.update(this.tokens.accessToken ?? token, null, username);
        log.info("Linked to the Hue bridge");
        return { kind: "success" };
      }
      if (body.includes("link button not pressed")) return { kind: "button-not-pressed" };
      return { kind: "error", message: /"description":"([^"]+)"/.exec(body)?.[1] ?? "Unknown error" };
    } catch (error) {
      log.error("Error linking the Hue bridge", error);
      return { kind: "error", message: error instanceof Error ? error.message : "Unknown error" };
    }
  }

  getLights(): Promise<Record<string, HueLight>> {
    return this.getCollection<HueLight>("lights", this.lightLimiter);
  }

  getGroups(): Promise<Record<string, HueGroup>> {
    return this.getCollection<HueGroup>("groups", this.groupLimiter);
  }

  getSensors(): Promise<Record<string, HueSensor>> {
    return this.getCollection<HueSensor>("sensors", this.lightLimiter);
  }

  async setLightState(id: string, state: HueLightStateUpdate): Promise<boolean> {
    if (this.tokens.username === null) return false;
    await this.lightLimiter.acquire();
    try {
      const response = await this.authorized(`lights/${encodeURIComponent(id)}/state`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state),
      });
      if (!response) return false;
      const body = await response.text();
      if (!response.ok) log.warn(`Set light state failed: ${response.status} ${body}`);
      return response.ok;
    } catch (error) {
      log.error("Error setting light state", error);
      return false;
    }
  }

  /** An empty result on any failure. */
  private async getCollection<T>(name: string, limiter: RateLimiter): Promise<Record<string, T>> {
    if (this.tokens.username === null) return {};
    await limiter.acquire();
    try {
      const response = await this.authorized(name);
      if (!response) return {};
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body: unknown = await response.json();
      // The API reports errors such as an unknown username as an array with status 200.
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        throw new Error(`Unexpected response: ${JSON.stringify(body)}`);
      }
      return body as Record<string, T>;
    } catch (error) {
      log.error(`Error getting ${name}`, error);
      return {};
    }
  }

  /** Sends a bridge request, refreshing the token and retrying once on 401. */
  private async authorized(path: string, init: RequestInit = {}): Promise<Response | null> {
    const send = () => {
      const { accessToken, username } = this.tokens;
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${accessToken}`);
      return fetch(new URL(`/route/api/${username}/${path}`, this.config.apiUrl), {
        ...init,
        headers,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    };
    if (this.tokens.accessToken === null) return null;
    const response = await send();
    if (response.status !== 401) return response;
    await response.body?.cancel();
    return (await this.refreshAccessToken()) ? send() : null;
  }
}
