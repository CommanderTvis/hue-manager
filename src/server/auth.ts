import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.ts";

const ISSUER = "hue-manager";
const SUBJECT = "admin";
const HEADER = Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url");

const equal = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/** The single password, and the session JWT the web client gets in exchange for it. */
export class Auth {
  constructor(private readonly config: Pick<Config, "passwordHash" | "jwtSecret" | "jwtTtlDays">) {}

  verifyPassword(password: string): boolean {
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
