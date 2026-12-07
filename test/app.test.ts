// End to end over HTTP against a fake Philips Cloud. Set HUE_BIN to test a compiled executable.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rootCertificates } from "node:tls";

const directory = mkdtempSync(join(tmpdir(), "hue-app-"));
const writes: string[] = [];
let accessToken = "stale";

const cloud = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/siteverify") {
      const form = await request.formData();
      return Response.json({ success: form.get("secret") === "turnstile-secret" && form.get("response") === "human" });
    }
    if (pathname === "/v2/oauth2/token") {
      accessToken = "fresh";
      return Response.json({ access_token: accessToken, refresh_token: "rotated" });
    }
    if (request.headers.get("authorization") !== `Bearer ${accessToken}` && accessToken === "fresh") {
      return new Response(null, { status: 401 });
    }
    if (accessToken === "stale") return new Response(null, { status: 401 });
    if (pathname.endsWith("/lights")) {
      return Response.json({
        "1": { name: "Desk", type: "Extended color light", state: { on: false, bri: 10, ct: 300, hue: 0, sat: 0, colormode: "ct", reachable: true } },
      });
    }
    if (pathname.endsWith("/state")) writes.push(await request.text());
    return Response.json({});
  },
});

const reserve = Bun.serve({ port: 0, fetch: () => new Response() });
const port = reserve.port!;
await reserve.stop(true);
const base = `http://localhost:${port}`;

const env: Record<string, string> = {
  PORT: String(port),
  APP_PUBLIC_URL: base,
  DATABASE_PATH: join(directory, "hue.db"),
  WEB_DIR: join(directory, "web"),
  HUE_PASSWORD_HASH: createHash("sha256").update("secret").digest("hex"),
  HUE_JWT_SECRET: "x".repeat(32),
  HUE_REGION: "52.52,13.405",
  HUE_API_URL: `http://localhost:${cloud.port}`,
  HUE_CLIENT_ID: "id",
  HUE_CLIENT_SECRET: "client-secret",
  HUE_APP_ID: "app",
  HUE_ACCESS_TOKEN: "stale",
  HUE_REFRESH_TOKEN: "refresh",
  HUE_USERNAME: "user",
};

async function start(): Promise<() => Promise<void>> {
  const binary = process.env.HUE_BIN;
  if (!binary) {
    const { startApp } = await import("../src/server/app.ts");
    const { loadConfig } = await import("../src/server/config.ts");
    const app = await startApp(loadConfig(env));
    await app.ready;
    return app.stop;
  }
  const child = Bun.spawn([resolve(binary)], { env, cwd: directory, stdout: "inherit", stderr: "inherit" });
  for (let attempt = 0; attempt < 100; attempt++) {
    const lamps = await fetch(`${base}/api/lamps`).then((response) => response.json() as Promise<{ lamps: unknown[] }>, () => null);
    if (lamps?.lamps.length) {
      return async () => {
        child.kill("SIGTERM");
        expect(await child.exited).toBe(0);
      };
    }
    await Bun.sleep(100);
  }
  child.kill();
  throw new Error("The server did not become ready");
}

let stop: () => Promise<void>;
beforeAll(async () => {
  await Bun.write(join(directory, "web/index.html"), "<html>Hue Manager</html>");
  await Bun.write(join(directory, "web/assets/app.js"), "1");
  stop = await start();
}, 20_000);
afterAll(async () => {
  await stop();
  await cloud.stop(true);
  rmSync(directory, { recursive: true, force: true });
});

const json = async (path: string, init?: RequestInit) => {
  const response = await fetch(base + path, init);
  return { status: response.status, body: (await response.json()) as any };
};
const send = (method: string, body: unknown, token?: string): RequestInit => ({
  method,
  headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});

test("refreshes an expired Hue token and serves lamps", async () => {
  const { body } = await json("/api/lamps");
  expect(body.lamps).toMatchObject([{ id: "1", name: "Desk", colorMode: "CT", type: "COLOR", reachable: true }]);
});

test("password login protects writes", async () => {
  expect(await json("/api/auth", send("POST", { password: "nope" }))).toMatchObject({ status: 401, body: { success: false } });
  const { body } = await json("/api/auth", send("POST", { password: "secret" }));
  expect((await json("/api/lamps/1", send("PUT", { on: true }))).status).toBe(401);
  expect((await json("/api/lamps/1", send("PUT", { on: true }, `${body.token}x`))).status).toBe(401);
  expect((await json("/api/lamps/1", send("PUT", { on: true }, body.token))).status).toBe(200);
  expect(writes.at(-1)).toBe('{"on":true}');
  expect((await json("/api/lamps/1")).body.on).toBe(true);
  // A partial write leaves the cached values it did not mention as they were.
  expect((await json("/api/lamps/1", send("PUT", { brightness: 50 }, body.token))).status).toBe(200);
  expect((await json("/api/lamps/1")).body).toMatchObject({ on: true, brightness: 50, colorTemperature: 300, hue: 0 });
  expect((await json("/api/lamps/1", send("PUT", { on: true }, body.token))).status).toBe(200);
  expect((await json("/api/lamps/1")).body.brightness).toBe(50);
  expect((await json("/api/sync")).body.overriddenLamps).toEqual(["1"]);
  expect((await json("/api/wakeup", send("POST", {}, body.token))).body).toEqual({ success: true, state: "AWAKE" });
  expect((await json("/api/settings", send("PUT", { pseudoSunset: "20:30" }, body.token))).status).toBe(200);
  expect((await json("/api/settings")).body.pseudoSunset).toBe("20:30");
  expect((await json("/api/settings", send("PUT", { lampSchedules: [{ lampId: "1" }] }, body.token))).body).toEqual({
    error: "Add at least one interval.",
    code: 400,
  });
});

test("limits password attempts per client address", async () => {
  const attempt = (address: string) =>
    fetch(`${base}/api/auth`, {
      ...send("POST", { password: "nope" }),
      headers: { "content-type": "application/json", "x-forwarded-for": address },
    }).then((response) => response.status);
  for (let i = 0; i < 5; i++) expect(await attempt("203.0.113.1")).toBe(401);
  expect(await attempt("203.0.113.1")).toBe(429);
  expect(await attempt("203.0.113.2")).toBe(401);
});

test("requires Turnstile on both password forms when configured", async () => {
  expect((await json("/api/auth")).body).toEqual({ turnstileSiteKey: null });
  await stop();
  Object.assign(env, {
    HUE_TURNSTILE_SITE_KEY: "turnstile-site",
    HUE_TURNSTILE_SECRET_KEY: "turnstile-secret",
    HUE_TURNSTILE_VERIFY_URL: `http://localhost:${cloud.port}/siteverify`,
  });
  stop = await start();
  try {
    expect((await json("/api/auth")).body).toEqual({ turnstileSiteKey: "turnstile-site" });
    expect((await json("/api/auth", send("POST", { password: "secret" }))).status).toBe(403);
    expect((await json("/api/auth", send("POST", { password: "secret", turnstileToken: "bot" }))).status).toBe(403);
    expect((await json("/api/auth", send("POST", { password: "secret", turnstileToken: "human" }))).status).toBe(200);
    await stop(); // resets the attempt limit
    stop = await start();
    await authorize("https://claude.ai/api/mcp/auth_callback", "human");
  } finally {
    await stop();
    for (const key of Object.keys(env)) if (key.startsWith("HUE_TURNSTILE_")) delete env[key];
    stop = await start();
  }
}, 30_000);

test("serves the web client and keeps reserved paths out of the fallback", async () => {
  const index = await fetch(`${base}/settings`);
  expect(await index.text()).toContain("Hue Manager");
  expect(index.headers.get("content-type")).toContain("text/html");
  expect((await fetch(`${base}/assets/app.js`)).headers.get("cache-control")).toContain("immutable");
  expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
  expect((await fetch(`${base}/api/nothing`)).status).toBe(404);
  expect(await (await fetch(`${base}/..%2fhue.db`)).text()).toContain("Hue Manager");
});

test("escapes the Hue callback error", async () => {
  const page = await (await fetch(`${base}/api/hue/callback?error=<script>x</script>`)).text();
  expect(page).not.toContain("<script>x");
});

/** Registers a client and walks the authorization code flow the way an MCP client does. */
async function authorize(redirectUri: string, challenge?: string) {
  const metadata = (await json("/.well-known/oauth-authorization-server")).body;
  const registration = await json("/oauth/register", send("POST", {
    client_name: "Test <client>",
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  }));
  expect(registration).toMatchObject({ status: 201 });
  const clientId = registration.body.client_id as string;
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL(metadata.authorization_endpoint);
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "mcp offline_access",
    state: "st",
    resource: `${base}/mcp`,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();

  const cookies = new Map<string, string>();
  const browse = async (target: string, init: RequestInit = {}) => {
    const response = await fetch(new URL(target, base), {
      ...init,
      redirect: "manual",
      headers: { ...init.headers, cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") },
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [name, value] = cookie.split(";")[0]!.split("=");
      cookies.set(name!, value!);
    }
    return response;
  };
  const start = await browse(url.href);
  expect(start.status).toBe(303);
  const interaction = start.headers.get("location")!;
  const form = await (await browse(interaction)).text();
  expect(form).toContain("Test &#60;client&#62;");
  const login = (password: string, token = challenge) =>
    browse(interaction, {
      method: "POST",
      body: new URLSearchParams({ password, ...(token ? { "cf-turnstile-response": token } : {}) }),
    });
  if (challenge) {
    expect(form).toContain('data-sitekey="turnstile-site"');
    expect((await login("secret", "bot")).status).toBe(403);
  }
  expect((await login("wrong")).status).toBe(401);
  const accepted = await login("secret");
  expect(accepted.status).toBe(303);
  const finished = await browse(accepted.headers.get("location")!);
  const callback = new URL(finished.headers.get("location")!);
  expect(callback.searchParams.get("error_description")).toBeNull();
  expect(callback.searchParams.get("state")).toBe("st");

  const token = (parameters: Record<string, string>) =>
    json("/oauth/token", { method: "POST", body: new URLSearchParams({ client_id: clientId, ...parameters }) });
  const issued = await token({
    grant_type: "authorization_code",
    code: callback.searchParams.get("code")!,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    resource: `${base}/mcp`,
  });
  expect(issued).toMatchObject({ status: 200 });

  // A second authorization in the same browser session asks for the password again.
  const again = await browse(url.href);
  expect(again.headers.get("location")).toContain("/oauth/interaction/");
  return { token, issued: issued.body };
}

async function callMcp(token: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  const tools = (await client.listTools()).tools;
  const state = await client.callTool({ name: "get_lamp_state", arguments: { lamp_id: "1" } });
  const resource = await client.readResource({ uri: "hue://lamps" });
  await client.close();
  return { tools, state, resource };
}

test("rejects MCP requests without a valid token and points at the metadata", async () => {
  for (const headers of [{}, { authorization: "Bearer nonsense" }] as Record<string, string>[]) {
    const response = await fetch(`${base}/mcp`, { method: "POST", headers, body: "{}" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
  }
  expect((await json("/.well-known/oauth-protected-resource")).body.resource).toBe(`${base}/mcp`);
  expect((await json("/.well-known/oauth-authorization-server")).body.registration_endpoint).toBe(`${base}/oauth/register`);
});

test.each(["https://claude.ai/api/mcp/auth_callback", "http://localhost:43123/callback"])(
  "authorizes %s, serves MCP, and keeps refresh tokens across a restart",
  async (redirectUri) => {
    const { token, issued } = await authorize(redirectUri);
    const { tools, state, resource } = await callMcp(issued.access_token);
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "clear_lamp_override", "get_automation_status", "get_lamp_state", "go_to_sleep", "set_all_lamps", "set_lamp_state", "wake_up",
    ]);
    expect(tools.find((tool) => tool.name === "set_lamp_state")!.inputSchema.required).toEqual(["lamp_id"]);
    expect(JSON.stringify(state.content)).toContain("Lamp: Desk");
    expect(JSON.stringify(resource.contents)).toContain("Found 1 lamps");

    await stop();
    stop = await start();
    const refreshed = await token({ grant_type: "refresh_token", refresh_token: issued.refresh_token });
    expect(refreshed).toMatchObject({ status: 200 });
    expect((await callMcp(refreshed.body.access_token)).tools).toHaveLength(7);
  },
  30_000,
);

// Roots anchoring the eMudhra intermediates whose keys are compromised (https://emudhra.we-have-a-problem.com/).
test("the runtime does not bundle distrusted CA roots", () => {
  const distrusted = [
    "7DD78D5F4F13459A83DFF9ABBBA62EDBAF6F2D102BF257FD712F4D9F2746ED8D",
    "F2EDAAFF3D9B701FB4D14C9F285F8C0BAD90FC3BCC1FA07D47F4718EDABA34A5",
    "D7A7A0FB5D7E2731D771E9484EBCDEF71D5F0C3E0A2948782BC83EE0EA699EF4",
    "86A1ECBA089C4A8D3BBE2734C612BA341D813E043CF9E8A862CD5C57A36BBE6B",
  ];
  const bundled = rootCertificates.map((pem) => new X509Certificate(pem).fingerprint256.replaceAll(":", ""));
  expect(bundled.filter((fingerprint) => distrusted.includes(fingerprint))).toEqual([]);
});
