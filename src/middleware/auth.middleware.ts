import type { NextFunction, Request, Response } from "express";
import {
  authCookieName,
  extractBearerToken,
  verifyAuthToken,
  type AuthTokenPayload,
} from "../services/auth.token.js";

export type AuthedRequest = Request & {
  auth?: AuthTokenPayload;
};

function tokenFromRequest(req: Request): string | null {
  const bearer = extractBearerToken(req.header("authorization") ?? undefined);
  if (bearer) return bearer;
  const cookie = (req as Request & { cookies?: Record<string, string> }).cookies?.[
    authCookieName()
  ];
  return cookie ?? null;
}

export function requireAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): void {
  const token = tokenFromRequest(req);
  if (!token) {
    res.status(401).json({ ok: false, message: "Authentication required" });
    return;
  }
  const payload = verifyAuthToken(token);
  if (!payload) {
    res.status(401).json({ ok: false, message: "Invalid or expired session" });
    return;
  }
  req.auth = payload;
  next();
}

export function optionalAuth(
  req: AuthedRequest,
  _res: Response,
  next: NextFunction,
): void {
  const token = tokenFromRequest(req);
  if (token) {
    const payload = verifyAuthToken(token);
    if (payload) req.auth = payload;
  }
  next();
}
