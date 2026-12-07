import type {
  Lamp,
  LampUpdateRequest,
  SensorInfo,
  SettingsResponse,
  SettingsUpdateRequest,
  StatusResponse,
  SyncResponse,
  UserState,
} from "../shared/api.ts";

const TOKEN_KEY = "auth_token";

export const session = {
  get token() {
    return localStorage.getItem(TOKEN_KEY);
  },
  set token(value: string | null) {
    if (value === null) localStorage.removeItem(TOKEN_KEY);
    else localStorage.setItem(TOKEN_KEY, value);
  },
  /** Called when the server rejects the stored session. */
  expired: () => {},
};

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const token = session.token;
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (response.ok) return (await response.json()) as T;
  if (response.status === 401 && path !== "/api/auth") {
    session.expired();
    throw new Error("Session expired — please log in again");
  }
  const failure = (await response.json().catch(() => null)) as { error?: string } | null;
  throw new Error(failure?.error ?? `Request failed: ${response.status}`);
}

const lampPath = (id: string) => `/api/lamps/${encodeURIComponent(id)}`;

export const api = {
  loginOptions: () => request<{ turnstileSiteKey: string | null }>("GET", "/api/auth"),
  login: (password: string, turnstileToken?: string) =>
    request<{ token: string }>("POST", "/api/auth", { password, turnstileToken }),
  status: () => request<StatusResponse>("GET", "/api/status"),
  authorizationUrl: () => request<{ authorizationUrl: string }>("GET", "/api/hue/authorize"),
  sync: () => request<SyncResponse>("GET", "/api/sync"),
  lamps: () => request<{ lamps: Lamp[] }>("GET", "/api/lamps"),
  sensors: () => request<{ sensors: SensorInfo[] }>("GET", "/api/sensors"),
  settings: () => request<SettingsResponse>("GET", "/api/settings"),
  updateSettings: (update: SettingsUpdateRequest) => request("PUT", "/api/settings", update),
  updateLamp: (id: string, update: LampUpdateRequest) => request("PUT", lampPath(id), update),
  clearOverride: (id: string) => request("DELETE", `${lampPath(id)}/override`),
  wakeUp: () => request<{ state: UserState }>("POST", "/api/wakeup"),
  sleep: () => request<{ state: UserState }>("POST", "/api/sleep"),
  addPending: (lampIds: string[]) => request("POST", "/api/sync/pending", { lampIds }),
  clearPending: (lampIds: string[]) => request("DELETE", "/api/sync/pending", { lampIds }),
};

export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
