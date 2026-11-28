import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { rateLimit } from "express-rate-limit";
import { env } from "./config/env.js";
import { helmet } from "./middleware/security.js";
import { errorHandler, notFoundHandler } from "./middleware/error.middleware.js";
import {
  requireAuth,
  type AuthedRequest,
} from "./middleware/auth.middleware.js";
import {
  getOverlayLauncherStatus,
  launchStealthOverlay,
} from "./services/overlay-launcher.service.js";
import { isDatabaseConfigured } from "./db/prisma.js";
import {
  getChatMessagesForUser,
  listUserSessions,
} from "./db/chat.repository.js";
import {
  deleteUserContext,
  listUserContexts,
  saveUserContext,
} from "./db/context.repository.js";
import { getUserById, loginUser, registerUser } from "./db/user.repository.js";
import {
  authCookieName,
  signAuthToken,
} from "./services/auth.token.js";

function setAuthCookie(res: express.Response, token: string): void {
  res.cookie(authCookieName(), token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/",
  });
}

function clearAuthCookie(res: express.Response): void {
  res.clearCookie(authCookieName(), {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    path: "/",
  });
}

function isLocalRequest(req: express.Request): boolean {
  const ip = req.ip || req.socket.remoteAddress || "";
  return (
    ip === "127.0.0.1" ||
    ip === "::1" ||
    ip === "::ffff:127.0.0.1" ||
    ip.endsWith("127.0.0.1")
  );
}

export function createApp() {
  const app = express();
  app.set("trust proxy", 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: "cross-origin" },
    }),
  );

  app.use(
    cors({
      origin: env.FRONTEND_URL,
      methods: ["GET", "POST", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      credentials: true,
    }),
  );
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { ok: false, message: "Too many auth attempts. Try again later." },
  });

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.use(apiLimiter);

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      service: "real-time-interview-assistant-backend",
      timestamp: new Date().toISOString(),
      database: isDatabaseConfigured(),
    });
  });

  app.post("/auth/register", authLimiter, async (req, res, next) => {
    try {
      if (!isDatabaseConfigured()) {
        res.status(503).json({ ok: false, message: "DATABASE_URL is not configured" });
        return;
      }
      const { email, password, name } = req.body as {
        email?: string;
        password?: string;
        name?: string;
      };
      const result = await registerUser({
        email: email ?? "",
        password: password ?? "",
        name,
      });
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      const token = signAuthToken({
        sub: result.user.id,
        email: result.user.email,
        name: result.user.name,
      });
      setAuthCookie(res, token);
      res.status(201).json({ ok: true, user: result.user, token });
    } catch (err) {
      next(err);
    }
  });

  app.post("/auth/login", authLimiter, async (req, res, next) => {
    try {
      if (!isDatabaseConfigured()) {
        res.status(503).json({ ok: false, message: "DATABASE_URL is not configured" });
        return;
      }
      const { email, password } = req.body as {
        email?: string;
        password?: string;
      };
      const result = await loginUser({
        email: email ?? "",
        password: password ?? "",
      });
      if (!result.ok) {
        res.status(401).json(result);
        return;
      }
      const token = signAuthToken({
        sub: result.user.id,
        email: result.user.email,
        name: result.user.name,
      });
      setAuthCookie(res, token);
      res.json({ ok: true, user: result.user, token });
    } catch (err) {
      next(err);
    }
  });

  app.post("/auth/logout", (_req, res) => {
    clearAuthCookie(res);
    res.json({ ok: true });
  });

  app.get("/auth/me", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const user = await getUserById(req.auth!.sub);
      if (!user) {
        res.status(401).json({ ok: false, message: "User not found" });
        return;
      }
      res.json({ ok: true, user });
    } catch (err) {
      next(err);
    }
  });

  /** Local/dev only: spawn Electron on the machine running the backend */
  app.post("/overlay/launch", requireAuth, (req, res) => {
    if (env.NODE_ENV === "production" && !isLocalRequest(req)) {
      res.status(403).json({
        ok: false,
        message: "Overlay launch is only allowed from the local machine.",
      });
      return;
    }
    const result = launchStealthOverlay();
    res.status(result.ok ? 200 : 500).json(result);
  });

  app.get("/overlay/status", requireAuth, (_req, res) => {
    res.json(getOverlayLauncherStatus());
  });

  /** Saved resume / JD profiles for the logged-in user */
  app.get("/me/contexts", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      if (!isDatabaseConfigured()) {
        res.status(503).json({ ok: false, message: "DATABASE_URL is not configured", items: [] });
        return;
      }
      const items = await listUserContexts(req.auth!.sub);
      res.json({ ok: true, items });
    } catch (err) {
      next(err);
    }
  });

  app.post("/me/contexts", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      if (!isDatabaseConfigured()) {
        res.status(503).json({ ok: false, message: "DATABASE_URL is not configured" });
        return;
      }
      const body = req.body as {
        id?: string;
        title?: string;
        resume?: string;
        jobDescription?: string;
        candidateSummary?: string;
      };
      const result = await saveUserContext({
        userId: req.auth!.sub,
        id: body.id,
        title: body.title,
        resume: body.resume ?? "",
        jobDescription: body.jobDescription ?? "",
        candidateSummary: body.candidateSummary,
      });
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.status(body.id ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.delete(
    "/me/contexts/:id",
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        if (!isDatabaseConfigured()) {
          res.status(503).json({ ok: false, message: "DATABASE_URL is not configured" });
          return;
        }
        const ok = await deleteUserContext(req.auth!.sub, req.params.id);
        if (!ok) {
          res.status(404).json({ ok: false, message: "Profile not found" });
          return;
        }
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  /** Current user's sessions only */
  app.get("/chats", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      if (!isDatabaseConfigured()) {
        res.status(503).json({
          ok: false,
          message: "DATABASE_URL is not configured",
          items: [],
        });
        return;
      }
      const items = await listUserSessions(req.auth!.sub, 50);
      res.json({ ok: true, items });
    } catch (err) {
      next(err);
    }
  });

  /** Messages for a session owned by the authenticated user */
  app.get(
    "/chats/:sessionId",
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        if (!isDatabaseConfigured()) {
          res.status(503).json({
            ok: false,
            message: "DATABASE_URL is not configured",
            items: [],
          });
          return;
        }
        const items = await getChatMessagesForUser(
          req.params.sessionId,
          req.auth!.sub,
        );
        if (items === null) {
          res.status(404).json({
            ok: false,
            message: "Session not found",
            items: [],
          });
          return;
        }
        res.json({
          ok: true,
          sessionId: req.params.sessionId,
          items,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
