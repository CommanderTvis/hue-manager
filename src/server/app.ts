import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { handleApi, type Services } from "./api.ts";
import { Auth } from "./auth.ts";
import { AutomationManager } from "./automation.ts";
import type { Config } from "./config.ts";
import { SettingsStore } from "./db.ts";
import { HueClient, TokenStore } from "./hue-client.ts";
import { Hue } from "./hue.ts";
import { log } from "./log.ts";
import { createMcp } from "./mcp.ts";
import { createOAuth, INTERACTION_PREFIX } from "./oauth.ts";
import { serveStatic } from "./static.ts";
import { clientAddress, sendResponse, toRequest, HttpError } from "./web-http.ts";

export async function startApp(config: Config) {
  const store = new SettingsStore(config.databasePath);
  const auth = new Auth(config);
  const hue = new Hue(new HueClient(config.hue, new TokenStore(store, config.hue)));
  const automation = new AutomationManager(config, hue, store);
  const services: Services = { config, auth, hue, automation };
  const mcp = createMcp(services);
  const oauth = createOAuth(config, store, auth);

  async function handle(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
    const url = new URL(incoming.url ?? "/", "http://localhost");
    const path = url.pathname;
    const address = clientAddress(incoming, config.clientIpHeader);
    if (path.startsWith(INTERACTION_PREFIX)) {
      const form =
        incoming.method === "POST" ? new URLSearchParams(await (await toRequest(incoming, outgoing)).text()) : null;
      const page = await oauth.interaction(incoming, outgoing, form, address);
      if (page) await sendResponse(page, outgoing);
      return;
    }
    if (
      path.startsWith("/oauth/") ||
      path === "/.well-known/oauth-authorization-server" ||
      path === "/.well-known/openid-configuration"
    ) {
      await oauth.callback(incoming, outgoing);
      return;
    }
    const request = await toRequest(incoming, outgoing);
    let response: Response;
    if (path === "/mcp" || path === "/mcp/") {
      const authInfo = await oauth.authenticate(request);
      response = authInfo instanceof Response ? authInfo : await mcp.fetch(request, { authInfo });
    } else if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp") {
      response = Response.json(oauth.resourceMetadata, { headers: { "access-control-allow-origin": "*" } });
    } else if (path.startsWith("/api/")) {
      response = await handleApi(services, request, address);
    } else if (request.method === "GET" || request.method === "HEAD") {
      response = await serveStatic(config.webDir, path);
    } else {
      response = new Response("Not found", { status: 404 });
    }
    await sendResponse(response, outgoing);
  }

  const server = createServer((incoming, outgoing) => {
    handle(incoming, outgoing).catch((error) => {
      const status = error instanceof HttpError ? error.status : (error?.statusCode ?? 500);
      if (status >= 500) log.error(`${incoming.method} ${incoming.url?.split("?")[0]} failed`, error);
      if (outgoing.headersSent) outgoing.destroy();
      else outgoing.writeHead(status, { "content-type": "text/plain" }).end(status >= 500 ? "Internal server error" : error.message);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, "0.0.0.0", resolve);
  });
  log.info(`Listening on port ${config.port}, public URL ${config.publicUrl}`);

  hue.onSensorsRefreshed = (sensors) => automation.onSensorsRefreshed(sensors);
  const ready = (async () => {
    if (!hue.client.isConfigured) {
      log.info("Philips Hue not configured. Use the web UI or API to configure connection.");
      return;
    }
    await hue.forceRefresh();
    hue.startRefreshing();
    await automation.resumeFromPersistedState();
    log.info(`Connected to Philips Hue with ${Object.keys(hue.getLights()).length} lamps`);
  })().catch((error) => log.error("Startup failed", error));

  return {
    ready,
    async stop() {
      automation.close();
      hue.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await mcp.close();
      store.close();
    },
  };
}
