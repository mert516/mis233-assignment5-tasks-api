// Mehmet Mert Kaya - 2024502147
import bcrypt from "bcryptjs";
import { jwtVerify, SignJWT } from "jose";
import type { MiddlewareHandler } from "hono";

export type Role = "user" | "admin";

export type AppVariables = {
  userId: number;
  role: Role;
  requestId: string;
};

export type AppEnv = {
  Variables: AppVariables;
};

export const hashPassword = (plain: string): Promise<string> => bcrypt.hash(plain, 10);
export const checkPassword = (plain: string, hash: string): Promise<boolean> =>
  bcrypt.compare(plain, hash);

function secretBytes(overrideSecret?: string): Uint8Array {
  const raw = overrideSecret ?? Deno.env.get("JWT_SECRET") ?? "dev-secret";
  return new TextEncoder().encode(raw);
}

/** Issue a signed HS256 JWT containing user id (`sub`) and `role`, expiring in 1 hour by default. */
export function signToken(
  userId: number,
  role: Role = "user",
  options: { secret?: string; expiresIn?: string | number } = {},
): Promise<string> {
  return new SignJWT({ role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setExpirationTime(options.expiresIn ?? "1h")
    .sign(secretBytes(options.secret));
}

/** Verify a JWT and return `{ userId, role }`, or `null` if invalid/expired. */
export async function verifyToken(
  token: string,
  overrideSecret?: string,
): Promise<{ userId: number; role: Role } | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secretBytes(overrideSecret));
    const userId = Number(payload.sub);
    if (!Number.isInteger(userId) || userId <= 0) return null;
    const role: Role = payload.role === "admin" ? "admin" : "user";
    return { userId, role };
  } catch {
    return null;
  }
}

/** Middleware that requires a valid `Authorization: Bearer <token>` JWT. */
export const requireAuth =
  (overrideSecret?: string): MiddlewareHandler<AppEnv> => async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const verified = await verifyToken(token, overrideSecret);
    if (!verified) {
      return c.json({ error: "unauthorized", requestId: c.get("requestId") }, 401);
    }
    c.set("userId", verified.userId);
    c.set("role", verified.role);
    await next();
  };

/** Middleware factory enforcing role-based access control (401 unauthenticated, 403 forbidden). */
export const requireRole =
  (...roles: Role[]): MiddlewareHandler<AppEnv> => async (c, next) => {
    const role = c.get("role");
    if (!role) {
      return c.json({ error: "unauthenticated", requestId: c.get("requestId") }, 401);
    }
    if (!roles.includes(role)) {
      return c.json({ error: "forbidden", requestId: c.get("requestId") }, 403);
    }
    await next();
  };

/** Tracks per-email failed login attempts within a sliding window (default 5 failures / 60s). */
export class LoginRateLimiter {
  #fails = new Map<string, { count: number; resetAt: number }>();
  #maxAttempts: number;
  #windowMs: number;

  constructor(maxAttempts = 5, windowMs = 60_000) {
    this.#maxAttempts = maxAttempts;
    this.#windowMs = windowMs;
  }

  check(email: string, now = Date.now()): { blocked: false } | {
    blocked: true;
    retryAfterSec: number;
  } {
    const key = email.toLowerCase();
    const entry = this.#fails.get(key);
    if (!entry || entry.resetAt <= now) {
      if (entry) this.#fails.delete(key);
      return { blocked: false };
    }
    if (entry.count >= this.#maxAttempts) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      return { blocked: true, retryAfterSec };
    }
    return { blocked: false };
  }

  recordFailure(email: string, now = Date.now()): void {
    const key = email.toLowerCase();
    const entry = this.#fails.get(key);
    if (!entry || entry.resetAt <= now) {
      this.#fails.set(key, { count: 1, resetAt: now + this.#windowMs });
    } else {
      entry.count++;
    }
  }

  clear(email: string): void {
    this.#fails.delete(email.toLowerCase());
  }
}
