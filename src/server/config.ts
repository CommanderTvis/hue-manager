export interface GeoLocation {
  latitude: number;
  longitude: number;
}

export interface Config {
  port: number;
  publicUrl: string;
  databasePath: string;
  webDir: string;
  passwordHash: string;
  jwtSecret: string;
  jwtTtlDays: number;
  /** Cloudflare Turnstile on the password forms; off when null. */
  turnstile: { siteKey: string; secretKey: string; verifyUrl: string } | null;
  /** Header the reverse proxy puts the client address in, for the password attempt limit. */
  clientIpHeader: string;
  region: GeoLocation;
  pseudoSunset: string;
  timezone: string;
  hue: {
    apiUrl: string;
    clientId: string;
    clientSecret: string;
    appId: string;
    redirectUri: string | null;
    accessToken: string | null;
    refreshToken: string | null;
    username: string | null;
  };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const optional = (key: string) => env[key]?.trim() || null;
  const required = (key: string) => {
    const value = optional(key);
    if (value === null) throw new Error(`${key} is required`);
    return value;
  };
  const number = (key: string, fallback: number) => {
    const value = Number(optional(key) ?? fallback);
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${key} must be a positive number`);
    return value;
  };

  const [latitude, longitude, ...rest] = required("HUE_REGION").split(",").map((part) => Number(part.trim() || NaN));
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || rest.length > 0) {
    throw new Error("HUE_REGION must be in format: latitude,longitude (e.g., 55.7558,37.6173)");
  }

  const jwtSecret = required("HUE_JWT_SECRET");
  if (Buffer.byteLength(jwtSecret) < 32) throw new Error("HUE_JWT_SECRET must be at least 32 bytes for HS256");

  const siteKey = optional("HUE_TURNSTILE_SITE_KEY");
  const secretKey = optional("HUE_TURNSTILE_SECRET_KEY");
  if ((siteKey === null) !== (secretKey === null)) {
    throw new Error("HUE_TURNSTILE_SITE_KEY and HUE_TURNSTILE_SECRET_KEY must be set together");
  }
  const verifyUrl = optional("HUE_TURNSTILE_VERIFY_URL") ?? "https://challenges.cloudflare.com/turnstile/v0/siteverify";

  const timezone = optional("HUE_TIMEZONE") ?? "Europe/Berlin";
  new Intl.DateTimeFormat("en-US", { timeZone: timezone }); // throws on an unknown zone

  return {
    port: number("PORT", 8080),
    publicUrl: (optional("APP_PUBLIC_URL") ?? "http://localhost:8080").replace(/\/+$/, ""),
    databasePath: optional("DATABASE_PATH") ?? "data/hue.db",
    webDir: optional("WEB_DIR") ?? "web",
    passwordHash: required("HUE_PASSWORD_HASH").toLowerCase(),
    jwtSecret,
    jwtTtlDays: number("HUE_JWT_TTL_DAYS", 30),
    turnstile: siteKey && secretKey ? { siteKey, secretKey, verifyUrl } : null,
    clientIpHeader: (optional("HUE_CLIENT_IP_HEADER") ?? "x-forwarded-for").toLowerCase(),
    region: { latitude: latitude!, longitude: longitude! },
    pseudoSunset: optional("HUE_PSEUDO_SUNSET") ?? "21:05",
    timezone,
    hue: {
      apiUrl: optional("HUE_API_URL") ?? "https://api.meethue.com",
      clientId: required("HUE_CLIENT_ID"),
      clientSecret: required("HUE_CLIENT_SECRET"),
      appId: required("HUE_APP_ID"),
      redirectUri: optional("HUE_REDIRECT_URI"),
      accessToken: optional("HUE_ACCESS_TOKEN"),
      refreshToken: optional("HUE_REFRESH_TOKEN"),
      username: optional("HUE_USERNAME"),
    },
  };
}
