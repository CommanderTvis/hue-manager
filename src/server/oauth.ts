import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { OAuthError, OAuthErrorCode, requireBearerAuth } from "@modelcontextprotocol/server";
import Provider, { errors, interactionPolicy, type JWK } from "oidc-provider";
import { type Auth, loginFailures } from "./auth.ts";
import type { Config } from "./config.ts";
import type { SettingsStore } from "./db.ts";
import { escapeHtml, htmlPage } from "./html.ts";
import { log } from "./log.ts";
import { oauthAdapter } from "./oauth-store.ts";

/** The single user of this installation. */
const OWNER = "hue-manager-owner";
const SCOPE = "mcp";
const DAY = 24 * 60 * 60;
export const INTERACTION_PREFIX = "/oauth/interaction/";

function persisted<T>(store: SettingsStore, key: string, create: () => T): T {
  const stored = store.get(key);
  if (stored !== null) return JSON.parse(stored) as T;
  const value = create();
  store.put(key, JSON.stringify(value));
  return value;
}

const signingKey = (): JWK => ({
  ...(generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "jwk" }) as JWK),
  use: "sig",
  alg: "RS256",
  kid: randomUUID(),
});

const isLoopback = (uri: unknown) => {
  const url = typeof uri === "string" ? URL.parse(uri) : null;
  return url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
};

/** The OAuth authorization server for MCP clients, on the same origin as `/mcp`. */
export function createOAuth(config: Config, store: SettingsStore, auth: Auth) {
  const issuer = config.publicUrl;
  const resource = `${issuer}/mcp`;
  const policy = interactionPolicy.base();
  // Dynamic registration is open, so a remembered login would let any registered client obtain a code
  // silently. The password is asked on every authorization.
  policy.get("login")!.checks.add(
    new interactionPolicy.Check("password_required", "the password is required", (ctx) => !ctx.oidc.result?.login),
  );

  const provider = new Provider(issuer, {
    adapter: oauthAdapter(store.db),
    jwks: { keys: [persisted(store, "oauth_signing_key", signingKey)] },
    cookies: { keys: [persisted(store, "oauth_cookie_key", () => randomBytes(32).toString("base64url"))] },
    routes: {
      authorization: "/oauth/authorize",
      token: "/oauth/token",
      registration: "/oauth/register",
      revocation: "/oauth/revoke",
      jwks: "/oauth/jwks",
      userinfo: "/oauth/userinfo",
      end_session: "/oauth/logout",
      pushed_authorization_request: "/oauth/par",
    },
    scopes: ["openid", "offline_access"],
    features: {
      devInteractions: { enabled: false },
      registration: { enabled: true },
      revocation: { enabled: true },
      rpInitiatedLogout: { enabled: false },
      userinfo: { enabled: false },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => resource,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx, indicator) => {
          if (indicator.replace(/\/$/, "") !== resource) throw new errors.InvalidTarget();
          return { scope: SCOPE, audience: resource, accessTokenFormat: "opaque", accessTokenTTL: 60 * 60 };
        },
      },
    },
    // Native clients such as Claude Code register http://localhost callbacks without saying they are native.
    extraClientMetadata: {
      properties: ["application_type"],
      validator: (_ctx, _key, _value, metadata) => {
        if (metadata.redirect_uris?.length && metadata.redirect_uris.every(isLoopback)) {
          metadata.application_type = "native";
        }
      },
    },
    interactions: { policy, url: (_ctx, interaction) => `${INTERACTION_PREFIX}${interaction.uid}` },
    findAccount: (_ctx, id) => (id === OWNER ? { accountId: id, claims: () => ({ sub: id }) } : undefined),
    issueRefreshToken: (_ctx, client) => client.grantTypeAllowed("refresh_token"),
    expiresWithSession: () => false,
    ttl: {
      AccessToken: (_ctx, token) => token.resourceServer?.accessTokenTTL ?? 60 * 60,
      Interaction: 60 * 60,
      Session: DAY,
      RefreshToken: 30 * DAY,
      Grant: 365 * DAY,
      IdToken: 60 * 60,
    },
  });
  // Behind the TLS-terminating reverse proxy: trust X-Forwarded-Proto/Host.
  provider.proxy = true;
  provider.on("server_error", (_ctx, error) => log.error("OAuth server error", error));

  async function interaction(request: IncomingMessage, response: ServerResponse, form: URLSearchParams | null, address: string) {
    const details = await provider.interactionDetails(request, response);
    const client = await provider.Client.find(String(details.params.client_id));
    const result =
      form && (await auth.login(form.get("password") ?? "", form.get("cf-turnstile-response") ?? "", address));
    if (result !== "ok") {
      const failure = result ? loginFailures[result] : null;
      if (failure) log.warn(`OAuth login rejected: ${result}`);
      const widget = config.turnstile
        ? `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
<div class="cf-turnstile" data-sitekey="${escapeHtml(config.turnstile.siteKey)}" data-size="flexible" style="margin-top: 14px"></div>
`
        : "";
      return htmlPage(
        "Sign in - Hue Manager",
        `<h1>Sign in to Hue Manager</h1>
<p><strong>${escapeHtml(client?.clientName ?? "An application")}</strong> asks to control your lamps. It will receive access at
<code>${escapeHtml(String(details.params.redirect_uri))}</code></p>
<form method="post" action="${INTERACTION_PREFIX}${escapeHtml(details.uid)}">
<input type="password" name="password" placeholder="Password" autocomplete="current-password" required autofocus>
${widget}<button>Sign in and allow</button>
</form>
${failure ? `<p class="error">${failure.message}</p>` : ""}`,
        failure?.status ?? 200,
      );
    }
    const grant = new provider.Grant({ accountId: OWNER, clientId: String(details.params.client_id) });
    const requested = String(details.params.scope ?? "");
    if (requested) grant.addOIDCScope(requested);
    grant.addResourceScope(resource, SCOPE);
    const grantId = await grant.save();
    await provider.interactionFinished(
      request,
      response,
      { login: { accountId: OWNER, remember: false }, consent: { grantId } },
      { mergeWithLastSubmission: false },
    );
    return null;
  }

  const authenticate = requireBearerAuth({
    resourceMetadataUrl: `${issuer}/.well-known/oauth-protected-resource`,
    verifier: {
      async verifyAccessToken(token) {
        const found = await provider.AccessToken.find(token);
        if (!found || found.aud !== resource) throw new OAuthError(OAuthErrorCode.InvalidToken, "Invalid access token");
        return {
          token,
          clientId: found.clientId!,
          scopes: found.scope?.split(" ") ?? [],
          expiresAt: found.exp,
        };
      },
    },
  });

  return {
    /** Serves the protocol endpoints, including both discovery documents. */
    callback: provider.callback(),
    interaction,
    authenticate,
    /** RFC 9728 protected resource metadata. */
    resourceMetadata: {
      resource,
      authorization_servers: [issuer],
      scopes_supported: [SCOPE, "offline_access"],
      bearer_methods_supported: ["header"],
    },
  };
}
