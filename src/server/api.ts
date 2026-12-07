import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type { ColorMode, Group, GroupType, Lamp, LampType, SettingsResponse, StatusResponse, SyncResponse } from "../shared/api.ts";
import { type Auth, loginFailures } from "./auth.ts";
import { type AutomationManager, ValidationError } from "./automation.ts";
import type { Config } from "./config.ts";
import { escapeHtml, htmlPage } from "./html.ts";
import type { HueLight, HueLightStateUpdate } from "./hue-client.ts";
import type { Hue } from "./hue.ts";
import { log } from "./log.ts";
import {
  allLampsUpdateSchema,
  authRequestSchema,
  lampUpdateSchema,
  pendingSchema,
  settingsUpdateSchema,
} from "./schemas.ts";

export interface Services {
  config: Config;
  auth: Auth;
  hue: Hue;
  automation: AutomationManager;
}

class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const ok = (message: string) => Response.json({ message });

async function body<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  const result = schema.safeParse(await request.json().catch(() => undefined));
  if (!result.success) throw new ApiError(400, "Invalid request body");
  return result.data;
}

const colorModes: Record<string, ColorMode> = { hs: "HS", xy: "XY", ct: "CT" };

function lampType(type: string): LampType {
  const lower = type.toLowerCase();
  if (lower.includes("color")) return "COLOR";
  if (lower.includes("ambiance")) return "COLOR_TEMPERATURE";
  return lower.includes("white") ? "DIMMABLE" : "UNKNOWN";
}

const groupTypes: Record<string, GroupType> = {
  room: "ROOM",
  zone: "ZONE",
  entertainment: "ENTERTAINMENT",
  lightgroup: "LIGHT_GROUP",
  luminaire: "LUMINAIRE",
  lightsource: "LIGHTSOURCE",
};

const toLamp = (id: string, light: HueLight, inEntertainment: boolean): Lamp => ({
  id,
  name: light.name,
  on: light.state.on,
  brightness: light.state.bri ?? null,
  hue: light.state.hue ?? null,
  saturation: light.state.sat ?? null,
  colorTemperature: light.state.ct ?? null,
  colorMode: colorModes[light.state.colormode ?? ""] ?? null,
  reachable: light.state.reachable ?? false,
  type: lampType(light.type),
  inEntertainment,
});

/** The configured redirect URI, or one reconstructed from the reverse proxy headers. */
function redirectUri({ config }: Services, request: Request): string {
  if (config.hue.redirectUri) return config.hue.redirectUri;
  const url = new URL(request.url);
  const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.slice(0, -1);
  const host = request.headers.get("x-forwarded-host") ?? url.host;
  return new URL(`/api/hue/callback`, `${proto}://${host}`).href;
}

async function hueCallback(services: Services, request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const failed = (details: string, status: number) =>
    htmlPage(
      "Hue Authorization Failed",
      `<h1>Authorization Failed</h1><p>${details}</p><p><a href="/">Back to Hue Manager</a></p>`,
      status,
    );
  const error = params.get("error");
  if (error !== null) {
    const description = params.get("error_description");
    log.error(`Hue OAuth2 authorization failed: ${error} - ${description}`);
    return failed(`Error: ${escapeHtml(error)}${description ? `<br>${escapeHtml(description)}` : ""}`, 400);
  }
  const code = params.get("code");
  if (code === null) return failed("Missing authorization code in callback", 400);
  if (!(await services.hue.client.exchangeCode(code, redirectUri(services, request)))) {
    return failed("Failed to exchange the authorization code for access tokens. Check the server logs.", 500);
  }
  return htmlPage(
    "Hue Authorization",
    `<h1>Authorization Successful!</h1>
<p>Now press the link button on your Hue Bridge, then click the button below.</p>
<button id="link">Complete Setup</button>
<p id="status"></p>
<script>
document.getElementById("link").onclick = async () => {
  const status = document.getElementById("status");
  status.textContent = "Linking...";
  try {
    const result = await (await fetch("/api/hue/link", { method: "POST" })).json();
    status.textContent = result.success ? "Success! You can close this window." : "Error: " + result.message;
  } catch (error) {
    status.textContent = "Error: " + error.message;
  }
};
</script>`,
  );
}

async function hueLink({ hue }: Services): Promise<Response> {
  const result = await hue.client.linkBridge();
  if (result.kind === "success") {
    await hue.forceRefresh();
    hue.startRefreshing();
    return Response.json({ success: true, message: `Linked! Found ${Object.keys(hue.getLights()).length} lamps` });
  }
  const message = result.kind === "error" ? result.message : "Press the link button on your Hue Bridge first";
  return Response.json({ success: false, message });
}

async function route(services: Services, request: Request, path: string, address: string): Promise<Response> {
  const { config, auth, hue, automation } = services;
  const key = `${request.method} ${path}`;
  const requireAuth = () => {
    if (!auth.isAuthorized(request)) throw new ApiError(401, "Invalid or expired session");
  };

  switch (key) {
    case "GET /api/auth":
      return Response.json({ turnstileSiteKey: config.turnstile?.siteKey ?? null });
    case "POST /api/auth": {
      const { password, turnstileToken } = await body(request, authRequestSchema);
      const result = await auth.login(password, turnstileToken ?? "", address);
      if (result === "ok") return Response.json({ success: true, error: null, token: auth.issueToken() });
      const { status, message } = loginFailures[result];
      return Response.json({ success: false, error: message }, { status });
    }
    case "GET /api/hue/authorize": {
      const state = randomUUID();
      const authorizationUrl = hue.client.authorizationUrl(redirectUri(services, request), state);
      return Response.json({ authorizationUrl, state });
    }
    case "GET /api/hue/callback":
      return hueCallback(services, request);
    case "POST /api/hue/link":
      return hueLink(services);
    case "GET /api/sync":
      return Response.json({
        version: automation.getSyncVersion(),
        userState: automation.getUserState(),
        automationMode: automation.getCurrentAutomationMode(),
        automationColor: automation.getAutomationColor(),
        overriddenLamps: automation.getOverriddenLampIds(),
        pendingLampIds: automation.getPendingLampIds(),
        entertainmentActive: automation.isEntertainmentActive(),
      } satisfies SyncResponse);
    case "POST /api/sync/pending":
      automation.addPendingOperations((await body(request, pendingSchema)).lampIds);
      return ok("Pending operations added");
    case "DELETE /api/sync/pending":
      automation.clearPendingOperations((await body(request, pendingSchema)).lampIds);
      return ok("Pending operations cleared");
    case "GET /api/status":
      return Response.json({
        connected: hue.client.isConfigured,
        bridgeIp: null,
        needsLinking: !hue.client.isConfigured,
        needsReauthorization: hue.client.needsReauthorization,
        automationState: automation.getUserState(),
        entertainmentActive: automation.isEntertainmentActive(),
      } satisfies StatusResponse);
    case "GET /api/lamps": {
      const entertainment = hue.getEntertainmentLampIds();
      return Response.json({
        lamps: Object.entries(hue.getLights()).map(([id, light]) => toLamp(id, light, entertainment.has(id))),
      });
    }
    case "PUT /api/lamps/all": {
      requireAuth();
      const update = await body(request, allLampsUpdateSchema);
      const state = { on: update.on ?? undefined, bri: update.brightness ?? undefined };
      if (!(await hue.setAllLightsState(state))) throw new ApiError(500, "Failed to update lamps");
      return ok("All lamps updated");
    }
    case "GET /api/sensors":
      return Response.json({
        sensors: Object.entries(hue.getSensors()).map(([id, sensor]) => ({
          id,
          name: sensor.name,
          type: sensor.type,
          modelId: sensor.modelid ?? null,
          productName: sensor.productname ?? null,
          reachable: sensor.config?.reachable ?? true,
          battery: sensor.config?.battery ?? null,
          lastButtonEvent: sensor.state?.buttonevent ?? null,
          lastUpdated: sensor.state?.lastupdated ?? null,
        })),
      });
    case "GET /api/groups":
      return Response.json({
        groups: Object.entries(hue.getGroups()).map(
          ([id, group]): Group => ({
            id,
            name: group.name,
            type: groupTypes[group.type.toLowerCase()] ?? "LIGHT_GROUP",
            lampIds: group.lights,
            allOn: group.state?.all_on ?? false,
            anyOn: group.state?.any_on ?? false,
          }),
        ),
      });
    case "POST /api/wakeup":
      requireAuth();
      return Response.json({ success: true, state: await automation.wakeUp() });
    case "POST /api/sleep":
      requireAuth();
      return Response.json({ success: true, state: await automation.goToSleep() });
    case "GET /api/automation":
      return Response.json({
        userState: automation.getUserState(),
        wakeUpTime: automation.getWakeUpTime()?.toISOString() ?? null,
        pseudoSunset: automation.getEveningTime(),
        entertainmentActive: automation.isEntertainmentActive(),
        overriddenLamps: automation.getOverriddenLampIds(),
        automationMode: automation.getCurrentAutomationMode(),
        automationColor: automation.getAutomationColor(),
      });
    case "GET /api/settings":
      return Response.json({
        pseudoSunset: automation.getEveningTime(),
        nightTime: automation.getNightTime(),
        latitude: config.region.latitude,
        longitude: config.region.longitude,
        excludedLampIds: automation.getExcludedLampIds(),
        daylightColor: automation.getDaylightColor(),
        eveningColor: automation.getEveningColor(),
        nightColor: automation.getNightColor(),
        toggleButtonSensorId: automation.getToggleButtonSensorId(),
        lampSchedules: automation.getLampSchedules(),
        timezone: config.timezone,
      } satisfies SettingsResponse);
    case "PUT /api/settings": {
      requireAuth();
      const update = await body(request, settingsUpdateSchema);
      if (update.lampSchedules) await automation.setLampSchedules(update.lampSchedules, update.excludedLampIds);
      else if (update.excludedLampIds) automation.setExcludedLamps(update.excludedLampIds);
      if (update.pseudoSunset != null) automation.setEveningTime(update.pseudoSunset);
      if (update.nightTime != null) automation.setNightTime(update.nightTime);
      if (update.daylightColor) automation.setDaylightColor(update.daylightColor);
      if (update.eveningColor) automation.setEveningColor(update.eveningColor);
      if (update.nightColor) automation.setNightColor(update.nightColor);
      if (update.toggleButtonSensorId != null) automation.setToggleButtonSensorId(update.toggleButtonSensorId);
      return ok("Settings updated");
    }
  }

  const lamp = /^\/api\/lamps\/([^/]+)(\/override)?$/.exec(path);
  if (lamp) {
    const id = decodeURIComponent(lamp[1]!);
    if (lamp[2]) {
      if (request.method === "DELETE") {
        requireAuth();
        await automation.clearLampOverride(id);
        return ok("Override cleared");
      }
    } else if (request.method === "GET") {
      const light = hue.getLight(id);
      if (!light) throw new ApiError(404, "Lamp not found");
      return Response.json(toLamp(id, light, hue.getEntertainmentLampIds().has(id)));
    } else if (request.method === "PUT") {
      requireAuth();
      const update = await body(request, lampUpdateSchema);
      automation.addLampOverride(id);
      const state: HueLightStateUpdate = {
        on: update.on ?? undefined,
        bri: update.brightness ?? undefined,
        hue: update.hue ?? undefined,
        sat: update.saturation ?? undefined,
        ct: update.colorTemperature ?? undefined,
        transitiontime: update.transitionTime ?? undefined,
      };
      if (!(await hue.setLightState(id, state))) throw new ApiError(500, "Failed to update lamp");
      return ok("Lamp updated");
    }
  }
  throw new ApiError(404, "Not found");
}

export async function handleApi(services: Services, request: Request, address: string): Promise<Response> {
  const path = new URL(request.url).pathname;
  try {
    return await route(services, request, path, address);
  } catch (error) {
    if (error instanceof ApiError || error instanceof ValidationError) {
      const status = error instanceof ApiError ? error.status : 400;
      return Response.json({ error: error.message, code: status }, { status });
    }
    log.error(`${request.method} ${path} failed`, error);
    return Response.json({ error: "Internal server error", code: 500 }, { status: 500 });
  }
}
