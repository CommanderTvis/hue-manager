import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.ts";
import { log } from "./log.ts";

const ISSUER = "hue-manager";
const SUBJECT = "admin";
const HEADER = Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url");

const ATTEMPTS_PER_MINUTE = 5;

export type LoginResult = "ok" | "rate-limited" | "challenge-failed" | "wrong-password";

export const loginFailures = {
  "rate-limited": { status: 429, message: "Too many attempts, try again in a minute" },
  "challenge-failed": { status: 403, message: "Verification failed, try again" },
  "wrong-password": { status: 401, message: "Invalid password" },
} as const;

const equal = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/** The single password, and the session JWT the web client gets in exchange for it. */
export class Auth {
  private readonly attempts = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly config: Pick<Config, "passwordHash" | "jwtSecret" | "jwtTtlDays" | "turnstile">) {}

  /** One password attempt from either form: the per-address limit, then Turnstile, then the password. */
  async login(password: string, challenge: string, address: string): Promise<LoginResult> {
    if (!this.allowAttempt(address)) return "rate-limited";
    if (!(await this.passesChallenge(challenge, address))) return "challenge-failed";
    return this.verifyPassword(password) ? "ok" : "wrong-password";
  }

  private allowAttempt(address: string, now = Date.now()): boolean {
    for (const [key, window] of this.attempts) if (window.resetAt <= now) this.attempts.delete(key);
    const window = this.attempts.get(address) ?? { count: 0, resetAt: now + 60_000 };
    this.attempts.set(address, window);
    return ++window.count <= ATTEMPTS_PER_MINUTE;
  }

  private async passesChallenge(response: string, remoteip: string): Promise<boolean> {
    const { turnstile } = this.config;
    if (!turnstile) return true;
    if (!response) return false;
    try {
      const result = await fetch(turnstile.verifyUrl, {
        method: "POST",
        body: new URLSearchParams({ secret: turnstile.secretKey, response, remoteip }),
        signal: AbortSignal.timeout(10_000),
      });
      return ((await result.json()) as { success?: boolean }).success === true;
    } catch (error) {
      log.error("Turnstile verification unavailable", error);
      return false;
    }
  }

  private verifyPassword(password: string): boolean {
    return equal(createHash("sha256").update(password).digest("hex"), this.config.passwordHash);
  }

  issueToken(now = Date.now()): string {
    const issuedAt = Math.floor(now / 1000);
    const claims = {
      iss: ISSUER,
      sub: SUBJECT,
      iat: issuedAt,
      exp: issuedAt + this.config.jwtTtlDays * 24 * 60 * 60,
      jti: randomUUID(),
    };
    const body = `${HEADER}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
    return `${body}.${this.sign(body)}`;
  }

  isValidToken(token: string, now = Date.now()): boolean {
    const [header, payload, signature, ...rest] = token.split(".");
    if (!header || !payload || !signature || rest.length > 0) return false;
    if (!equal(signature, this.sign(`${header}.${payload}`))) return false;
    try {
      const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
      const claims = decode(payload);
      return (
        decode(header).alg === "HS256" && claims.iss === ISSUER && claims.sub === SUBJECT && claims.exp > now / 1000
      );
    } catch {
      return false;
    }
  }

  isAuthorized(request: Request): boolean {
    const token = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization")?.trim() ?? "")?.[1];
    return token !== undefined && this.isValidToken(token);
  }

  private sign(body: string): string {
    return createHmac("sha256", this.config.jwtSecret).update(body).digest("base64url");
  }
}
