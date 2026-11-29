// Wire types shared by the server and the web client.

export type UserState = "AWAKE" | "ASLEEP";
export type AutomationMode = "AUTO_COMPENSATION" | "EVENING" | "NIGHT" | "USER_ASLEEP";
export type ColorMode = "HS" | "XY" | "CT";
export type LampType = "COLOR" | "COLOR_TEMPERATURE" | "DIMMABLE" | "ON_OFF" | "UNKNOWN";
export type GroupType = "ROOM" | "ZONE" | "ENTERTAINMENT" | "LIGHT_GROUP" | "LUMINAIRE" | "LIGHTSOURCE";

export interface Lamp {
  id: string;
  name: string;
  on: boolean;
  brightness: number | null;
  hue: number | null;
  saturation: number | null;
  colorTemperature: number | null;
  colorMode: ColorMode | null;
  reachable: boolean;
  type: LampType;
  inEntertainment: boolean;
}

export interface Group {
  id: string;
  name: string;
  type: GroupType;
  lampIds: string[];
  allOn: boolean;
  anyOn: boolean;
}

export interface LampUpdateRequest {
  on?: boolean | null;
  brightness?: number | null;
  hue?: number | null;
  saturation?: number | null;
  colorTemperature?: number | null;
  transitionTime?: number | null;
}

export interface ColorConfig {
  hue?: number | null;
  saturation?: number | null;
  colorTemperature?: number | null;
  brightness: number;
}

export interface AutomationColorInfo {
  hue: number | null;
  saturation: number | null;
  colorTemperature: number | null;
  brightness: number;
  description: string;
}

export interface StatusResponse {
  connected: boolean;
  bridgeIp: string | null;
  needsLinking: boolean;
  needsReauthorization: boolean;
  automationState: UserState | null;
  entertainmentActive: boolean;
}

export interface SyncResponse {
  version: number;
  userState: UserState;
  automationMode: AutomationMode;
  automationColor: AutomationColorInfo;
  overriddenLamps: string[];
  pendingLampIds: string[];
  entertainmentActive: boolean;
}

export interface SettingsResponse {
  pseudoSunset: string;
  nightTime: string;
  latitude: number;
  longitude: number;
  excludedLampIds: string[];
  daylightColor: ColorConfig;
  eveningColor: ColorConfig;
  nightColor: ColorConfig;
  toggleButtonSensorId: string | null;
  lampSchedules: LampSchedule[];
  timezone: string;
}

export interface SettingsUpdateRequest {
  pseudoSunset?: string | null;
  nightTime?: string | null;
  excludedLampIds?: string[] | null;
  daylightColor?: ColorConfig | null;
  eveningColor?: ColorConfig | null;
  nightColor?: ColorConfig | null;
  /** An empty string clears the configured button. */
  toggleButtonSensorId?: string | null;
  lampSchedules?: LampSchedule[] | null;
}

export interface SensorInfo {
  id: string;
  name: string;
  type: string;
  modelId: string | null;
  productName: string | null;
  reachable: boolean;
  battery: number | null;
  lastButtonEvent: number | null;
  lastUpdated: string | null;
}

export interface LampSchedule {
  lampId: string;
  enabled: boolean;
  intervals: LampScheduleInterval[];
}

export interface LampScheduleInterval {
  /** 1 = Monday … 7 = Sunday. */
  days: number[];
  start: string;
  end: string;
  brightness: number;
  temperatureKelvin: number | null;
  hue: number | null;
  saturation: number | null;
}
