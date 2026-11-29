import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Services } from "./api.ts";
import type { HueLight, HueLightStateUpdate } from "./hue-client.ts";
import { log } from "./log.ts";

const colorName = (hue: number) => {
  const names: [number, string][] = [
    [5500, "red"], [11000, "orange"], [18000, "yellow"], [25500, "green"],
    [36000, "cyan"], [46920, "blue"], [54000, "purple"],
  ];
  return names.find(([limit]) => hue < limit)?.[1] ?? "magenta/pink";
};

const lampId = z.string().describe("The ID of the lamp");
const color = {
  brightness: z.number().int().min(0).max(254).optional().describe("Brightness level from 0 to 254"),
  hue: z.number().int().min(0).max(65535).optional().describe("Hue value from 0 to 65535 (red=0, green=25500, blue=46920)"),
  saturation: z.number().int().min(0).max(254).optional().describe("Color saturation from 0 to 254"),
  color_temperature: z
    .number().int().min(153).max(500).optional()
    .describe("Color temperature in Mirek (153=cold/6500K to 500=warm/2000K)"),
};

const toUpdate = (input: {
  on?: boolean; brightness?: number; hue?: number; saturation?: number; color_temperature?: number;
}): HueLightStateUpdate => ({
  on: input.on,
  bri: input.brightness,
  hue: input.hue,
  sat: input.saturation,
  ct: input.color_temperature,
});

function createServer({ hue, automation }: Services): McpServer {
  const server = new McpServer({ name: "hue-manager", version: "2.0.0" });

  const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
  const guard = async (action: string, block: () => string | Promise<string>) => {
    try {
      return text(await block());
    } catch (error) {
      log.error(`Failed to ${action}`, error);
      return { ...text(`Failed to ${action}: ${error instanceof Error ? error.message : error}`), isError: true };
    }
  };

  const status = (id: string) => {
    if (hue.getEntertainmentLampIds().has(id)) return "hue_sync";
    if (automation.getOverriddenLampIds().includes(id)) return "manual_override";
    if (automation.getScheduledLampIds().has(id)) return "individual_schedule";
    return automation.getAutomatedLampIds().has(id) ? "automation" : "unmanaged";
  };
  const statusText: Record<ReturnType<typeof status>, string> = {
    hue_sync: "Controlled by Hue Sync (entertainment mode active)",
    manual_override: "Manual override active (will expire in ~1 hour)",
    individual_schedule: "Under individual schedule control",
    automation: "Under automation control",
    unmanaged: "Unmanaged (not part of automation)",
  };

  const details = ({ state }: HueLight) =>
    [
      state.hue == null ? null : `  Hue: ${state.hue} (${colorName(state.hue)})`,
      state.sat == null ? null : `  Saturation: ${state.sat}/254`,
      state.ct == null ? null : `  Color Temperature: ${state.ct} Mirek (~${Math.floor(1_000_000 / state.ct)}K)`,
      `  Color Mode: ${state.colormode ?? "unknown"}`,
      `  Reachable: ${state.reachable ?? "unknown"}`,
    ].filter((line) => line !== null);

  server.registerResource(
    "Philips Hue Lamps",
    "hue://lamps",
    {
      description:
        "List of all Philips Hue lamps with their current state including name, on/off status, brightness, color, and whether they are under automation, manual override, or Hue Sync control.",
      mimeType: "text/plain",
    },
    (uri) => {
      const lights = Object.entries(hue.getLights());
      const lamps = lights.map(([id, light]) =>
        [
          `- ${light.name} (ID: ${id})`,
          `  Status: ${status(id)}`,
          `  On: ${light.state.on}`,
          `  Brightness: ${light.state.bri ?? "unknown"}/254`,
          ...details(light),
        ].join("\n"),
      );
      return {
        contents: [{ uri: uri.href, mimeType: "text/plain", text: `Found ${lights.length} lamps:\n\n${lamps.join("\n\n")}` }],
      };
    },
  );

  server.registerTool(
    "get_lamp_state",
    {
      description:
        "Get detailed state of a specific lamp including its automation status, whether it has a manual override, and if it's controlled by Hue Sync entertainment mode.",
      inputSchema: z.object({ lamp_id: lampId }),
    },
    ({ lamp_id }) =>
      guard("get lamp state", () => {
        const light = hue.getLight(lamp_id);
        if (!light) return `Lamp not found: ${lamp_id}`;
        const brightness = light.state.bri ?? 0;
        return [
          `Lamp: ${light.name} (ID: ${lamp_id})`,
          "",
          `Control Status: ${statusText[status(lamp_id)]}`,
          "",
          "Current State:",
          `  Power: ${light.state.on ? "ON" : "OFF"}`,
          `  Brightness: ${brightness}/254 (${Math.floor((brightness * 100) / 254)}%)`,
          ...details(light),
          `  Type: ${light.type}`,
        ].join("\n");
      }),
  );

  server.registerTool(
    "set_lamp_state",
    {
      description:
        "Set the state of a specific lamp. This creates a manual override that lasts for 1 hour. You can control on/off, brightness (0-254), and color via hue (0-65535), saturation (0-254), or color temperature in Mirek (153-500).",
      inputSchema: z.object({
        lamp_id: lampId,
        on: z.boolean().optional().describe("Turn the lamp on (true) or off (false)"),
        ...color,
      }),
    },
    ({ lamp_id, ...input }) =>
      guard("set lamp state", async () => {
        if (hue.getEntertainmentLampIds().has(lamp_id)) {
          return `Cannot control lamp '${lamp_id}' - it is currently controlled by Hue Sync entertainment mode.`;
        }
        automation.addLampOverride(lamp_id);
        if (!(await hue.setLightState(lamp_id, toUpdate(input)))) return "Failed to update lamp state";
        const changes = Object.entries(input).map(([name, value]) => `  ${name}: ${value}`);
        return [`Lamp '${lamp_id}' updated successfully:`, ...changes, "", "Manual override active for ~1 hour."].join("\n");
      }),
  );

  server.registerTool(
    "set_all_lamps",
    {
      description:
        "Set the state of all lamps at once. Useful for 'I left home' / 'I am back' scenarios or setting all lamps to one color. This creates manual overrides for all lamps.",
      inputSchema: z.object({ on: z.boolean().describe("Turn all lamps on (true) or off (false)"), ...color }),
    },
    (input) =>
      guard("set all lamps", async () => {
        for (const id of Object.keys(hue.getLights())) automation.addLampOverride(id);
        if (!(await hue.setAllLightsState(toUpdate(input)))) return "Failed to update all lamps";
        const changes = [
          input.brightness === undefined ? "" : ` at brightness ${input.brightness}/254`,
          input.hue === undefined ? "" : `, hue ${input.hue} (${colorName(input.hue)})`,
          input.saturation === undefined ? "" : `, saturation ${input.saturation}`,
          input.color_temperature === undefined ? "" : `, color temp ${input.color_temperature} Mirek`,
        ].join("");
        return `All lamps turned ${input.on ? "ON" : "OFF"}${changes}. Manual override active for ~1 hour.`;
      }),
  );

  server.registerTool(
    "clear_lamp_override",
    {
      description: "Clear the manual override for a specific lamp, returning it to automation control.",
      inputSchema: z.object({ lamp_id: lampId }),
    },
    ({ lamp_id }) =>
      guard("clear lamp override", async () => {
        await automation.clearLampOverride(lamp_id);
        return `Override cleared for lamp '${lamp_id}'. It is now back under automation control.`;
      }),
  );

  server.registerTool(
    "get_automation_status",
    {
      description:
        "Get the current automation status including user state (awake/asleep), current automation mode, target color, and list of overridden lamps.",
    },
    () =>
      guard("get automation status", () => {
        const target = automation.getAutomationColor();
        const overridden = automation.getOverriddenLampIds();
        const wakeUpTime = automation.getWakeUpTime();
        return [
          "Automation Status",
          "=================",
          "",
          `User State: ${automation.getUserState()}`,
          `Automation Mode: ${automation.getCurrentAutomationMode()}`,
          `Entertainment (Hue Sync) Active: ${automation.isEntertainmentActive()}`,
          "",
          "Target Color:",
          `  ${target.description}`,
          `  Brightness: ${target.brightness}/254`,
          ...(target.hue === null ? [] : [`  Hue: ${target.hue}`]),
          ...(target.saturation === null ? [] : [`  Saturation: ${target.saturation}`]),
          ...(target.colorTemperature === null ? [] : [`  Color Temperature: ${target.colorTemperature} Mirek`]),
          "",
          `Overridden Lamps: ${overridden.join(", ") || "None"}`,
          ...(wakeUpTime ? ["", `Wake-up Time: ${wakeUpTime.toISOString()}`] : []),
          `Evening time: ${automation.getEveningTime()}`,
        ].join("\n");
      }),
  );

  server.registerTool(
    "wake_up",
    { description: "Trigger the 'I woke up!' action. This starts the daylight automation sequence." },
    () =>
      guard("trigger wake-up", async () => {
        const state = await automation.wakeUp();
        return `Wake-up triggered! User state is now: ${state}. Daylight automation sequence started.`;
      }),
  );

  server.registerTool(
    "go_to_sleep",
    {
      description:
        "Trigger the 'Lamps off' action. This clears all manual overrides and turns off all lamps. Use when going to sleep or leaving home.",
    },
    () =>
      guard("trigger sleep", async () => {
        const state = await automation.goToSleep();
        return `Lamps off triggered! User state is now: ${state}. All manual overrides cleared and all lamps are turning off.`;
      }),
  );

  return server;
}

export const createMcp = (services: Services) =>
  createMcpHandler(() => createServer(services), { onerror: (error) => log.warn("MCP request failed", error) });
