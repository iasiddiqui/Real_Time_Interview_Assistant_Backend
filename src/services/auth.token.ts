import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

export type AuthTokenPayload = {
  sub: string;
  email: string;
  name?: string | null;
};

const TOKEN_TTL = "7d";
const COOKIE_NAME = "ia_session";

export function authCookieName(): string {
  return COOKIE_NAME;
}

export function signAuthToken(payload: AuthTokenPayload): string {
  return jwt.sign(
    {
      email: payload.email,
      name: payload.name ?? null,
    },
    env.AUTH_SECRET,
    {
      subject: payload.sub,
      expiresIn: TOKEN_TTL,
    },
  );
}

export function verifyAuthToken(token: string): AuthTokenPayload | null {
  try {
    const decoded = jwt.verify(token, env.AUTH_SECRET);
    if (typeof decoded !== "object" || decoded === null) return null;
    const sub = typeof decoded.sub === "string" ? decoded.sub : null;
    const email = typeof (decoded as { email?: unknown }).email === "string"
      ? (decoded as { email: string }).email
      : null;
    if (!sub || !email) return null;
    const name =
      typeof (decoded as { name?: unknown }).name === "string"
        ? (decoded as { name: string }).name
        : null;
    return { sub, email, name };
  } catch {
    return null;
  }
}

export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, token] = header.split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token) return null;
  return token.trim() || null;
}
