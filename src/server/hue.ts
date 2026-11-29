import type { HueClient, HueGroup, HueLight, HueLightStateUpdate, HueSensor } from "./hue-client.ts";
import { log } from "./log.ts";

const REFRESH_INTERVAL_MS = 5000;

/**
 * Cached lamp, group and sensor state. Reads never touch Philips Cloud; a background loop refreshes
 * the cache, and successful writes patch it immediately.
 */
export class Hue {
  private lights: Record<string, HueLight> = {};
  private groups: Record<string, HueGroup> = {};
  private sensors: Record<string, HueSensor> = {};
  private timer: Timer | undefined;
  private refreshing = false;
  onSensorsRefreshed: (sensors: Record<string, HueSensor>) => Promise<void> = async () => {};

  constructor(readonly client: HueClient) {}

  getLights = () => this.lights;
  getLight = (id: string): HueLight | undefined => (Object.hasOwn(this.lights, id) ? this.lights[id] : undefined);
  getGroups = () => this.groups;
  getSensors = () => this.sensors;

  /** Lamps that belong to an active Hue Sync entertainment session. */
  getEntertainmentLampIds = (): Set<string> =>
    new Set(
      Object.values(this.groups)
        .filter((group) => group.type === "Entertainment" && group.stream?.active)
        .flatMap((group) => group.lights),
    );

  forceRefresh = async (): Promise<void> => {
    try {
      const lights = await this.client.getLights();
      const groups = await this.client.getGroups();
      const sensors = await this.client.getSensors();
      if (Object.keys(lights).length > 0 || Object.keys(this.lights).length > 0) this.lights = lights;
      this.groups = groups;
      this.sensors = sensors;
      await this.onSensorsRefreshed(sensors);
    } catch (error) {
      log.warn("Cache refresh failed", error);
    }
  };

  startRefreshing(): void {
    if (this.refreshing) return;
    this.refreshing = true;
    const schedule = () => {
      this.timer = setTimeout(async () => {
        await this.forceRefresh();
        if (this.refreshing) schedule();
      }, REFRESH_INTERVAL_MS);
    };
    schedule();
  }

  stop(): void {
    this.refreshing = false;
    clearTimeout(this.timer);
  }

  setLightState = async (id: string, update: HueLightStateUpdate): Promise<boolean> => {
    const success = await this.client.setLightState(id, update);
    if (success) this.patch(id, update);
    return success;
  };

  setAllLightsState = async (update: HueLightStateUpdate): Promise<boolean> => {
    let success = true;
    for (const id of Object.keys(await this.client.getLights())) {
      if (!(await this.setLightState(id, update))) success = false;
    }
    return success;
  };

  private patch(id: string, update: HueLightStateUpdate): void {
    const light = this.getLight(id);
    if (!light) return;
    // Requests carry absent fields as undefined, which must not overwrite what the cache knows.
    const { transitiontime: _, ...requested } = update;
    const fields = Object.fromEntries(Object.entries(requested).filter(([, value]) => value !== undefined));
    const colormode =
      update.hue !== undefined || update.sat !== undefined ? "hs" : update.ct !== undefined ? "ct" : light.state.colormode;
    this.lights = { ...this.lights, [id]: { ...light, state: { ...light.state, ...fields, colormode } } };
  }
}
