import type { ColorConfig, Lamp } from "../shared/api.ts";

const hex = (channels: number[]) =>
  `#${channels.map((value) => Math.round(value * 255).toString(16).padStart(2, "0")).join("")}`;

/** Hue bridge hue (0–65535) and saturation (0–254) to `#rrggbb`. */
export function hueSatToHex(hue: number, saturation: number, value = 1): string {
  const h = ((hue / 65535) * 6) % 6;
  const s = saturation / 254;
  const channel = (offset: number) => {
    const k = (offset + h) % 6;
    return value * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return hex([channel(5), channel(3), channel(1)]);
}

export function hexToHueSat(color: string): { hue: number; saturation: number } {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  let h = 0;
  if (delta > 0) {
    if (max === r) h = (g - b) / delta + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
  }
  return { hue: Math.floor((h / 6) * 65535), saturation: Math.floor((max === 0 ? 0 : delta / max) * 254) };
}

/** Approximate display color for a color temperature in Mirek. */
export function temperatureToHex(mirek: number): string {
  const warmth = Math.min(1, Math.max(0, (mirek - 153) / (500 - 153)));
  return hex([1, 0.8 + (1 - warmth) * 0.2, 0.6 + (1 - warmth) * 0.4]);
}

export function lampColor(lamp: Lamp): string {
  // The bridge keeps reporting stale hue and saturation in color temperature mode.
  if (lamp.colorMode === "CT") return lamp.colorTemperature === null ? "#ffffff" : temperatureToHex(lamp.colorTemperature);
  if (lamp.hue !== null && lamp.saturation !== null) return hueSatToHex(lamp.hue, lamp.saturation);
  return lamp.colorTemperature === null ? "#ffeb3b" : temperatureToHex(lamp.colorTemperature);
}

export function configColor(config: ColorConfig): string {
  if (config.hue != null && config.saturation != null) {
    return hueSatToHex(config.hue, config.saturation, Math.max(0.3, config.brightness / 254));
  }
  return config.colorTemperature == null ? "#ffe4b5" : temperatureToHex(config.colorTemperature);
}
