import { WebSocketServer, type WebSocket, type RawData } from "ws";
import type { IncomingMessage, Server } from "node:http";
import { randomUUID } from "node:crypto";
import {
  ClientEvent,
  ClientMessageSchema,
  ServerEvent,
  type AnswerMode,
  type AudioConfig,
  type ContextUpdate,
} from "../types/events.js";
import { sendEvent } from "./websocket.events.js";
import {
  createEmptyMetrics,
  type SessionState,
} from "./websocket.types.js";
import { assertProviderKeysForSession, getMissingProviderMessages } from "../config/env.js";
import { logger } from "../utils/logger.js";
import { InterviewSessionPipeline } from "../services/session-pipeline.service.js";
import { overlayHub } from "../services/overlay-hub.service.js";
import {
  authCookieName,
  verifyAuthToken,
} from "../services/auth.token.js";

const MAX_JSON_BYTES = 64 * 1024;
const MAX_BINARY_BYTES = 64 * 1024;
/** Control JSON only — audio is continuous and must not share this budget */
const MAX_CONTROL_PER_SECOND = 40;
/**
 * PCM frames ~50/s per stream. Meet+mic dual capture ≈ 100/s.
 * Allow headroom so normal listening never trips RATE_LIMIT.
 */
const MAX_BINARY_PER_SECOND = 250;

interface RateBucket {
  count: number;
  windowStart: number;
  warned: boolean;
}

export class InterviewWebSocketServer {
  private readonly wss: WebSocketServer;
  private readonly sessions = new Map<WebSocket, SessionState>();
  private readonly pipelines = new Map<string, InterviewSessionPipeline>();
  private readonly binaryRate = new Map<WebSocket, RateBucket>();
  private readonly controlRate = new Map<WebSocket, RateBucket>();

  constructor(server: Server) {
    this.wss = new WebSocketServer({
      server,
      path: "/ws",
      maxPayload: MAX_BINARY_BYTES,
    });

    this.wss.on("connection", (ws, req) => this.onConnection(ws, req));
    logger.info("WebSocket server listening on /ws");
  }

  private userIdFromUpgrade(req: IncomingMessage): string | null {
    const cookieHeader = req.headers.cookie ?? "";
    const parts = cookieHeader.split(";").map((p) => p.trim());
    const prefix = `${authCookieName()}=`;
    const raw = parts.find((p) => p.startsWith(prefix))?.slice(prefix.length);
    if (!raw) return null;
    const payload = verifyAuthToken(decodeURIComponent(raw));
    return payload?.sub ?? null;
  }

  private onConnection(ws: WebSocket, req: IncomingMessage): void {
    const session = this.createSession(ws);
    session.userId = this.userIdFromUpgrade(req);
    this.sessions.set(ws, session);
    logger.info("WebSocket connected", {
      sessionId: session.id,
      authenticated: Boolean(session.userId),
    });

    sendEvent(ws, session.id, ServerEvent.STATUS_CHANGED, {
      status: "idle",
      detail: "Connected. Start a session to begin listening.",
    });

    ws.on("message", (data, isBinary) => {
      void this.onMessage(ws, data, isBinary);
    });

    ws.on("close", () => {
      void this.cleanupSession(ws, "client_disconnect");
    });

    ws.on("error", (err) => {
      logger.error("WebSocket error", {
        sessionId: session.id,
        error: err.message,
      });
    });
  }

  private createSession(ws: WebSocket): SessionState {
    const now = Date.now();
    return {
      id: randomUUID(),
      ws,
      status: "idle",
      role: "primary",
      userId: null,
      audioConfig: null,
      context: { resume: "", jobDescription: "", candidateSummary: "" },
      answerMode: "concise",
      history: [],
      metrics: createEmptyMetrics(),
      createdAt: now,
      lastActivityAt: now,
      deepgram: null,
      generationAbort: null,
      activeQuestionId: null,
    };
  }

  private checkRate(
    map: Map<WebSocket, RateBucket>,
    ws: WebSocket,
    limit: number,
  ): { ok: boolean; shouldWarn: boolean } {
    const now = Date.now();
    const bucket = map.get(ws) ?? {
      count: 0,
      windowStart: now,
      warned: false,
    };
    if (now - bucket.windowStart >= 1000) {
      bucket.count = 0;
      bucket.windowStart = now;
      bucket.warned = false;
    }
    bucket.count += 1;
    map.set(ws, bucket);
    if (bucket.count <= limit) return { ok: true, shouldWarn: false };
    const shouldWarn = !bucket.warned;
    bucket.warned = true;
    return { ok: false, shouldWarn };
  }

  private async onMessage(
    ws: WebSocket,
    data: RawData,
    isBinary: boolean,
  ): Promise<void> {
    const session = this.sessions.get(ws);
    if (!session) return;

    session.lastActivityAt = Date.now();

    if (isBinary) {
      const rate = this.checkRate(this.binaryRate, ws, MAX_BINARY_PER_SECOND);
      if (!rate.ok) {
        if (rate.shouldWarn) {
          sendEvent(ws, session.id, ServerEvent.ERROR, {
            code: "RATE_LIMIT",
            message: "Audio stream too fast. Dropping excess frames briefly.",
            recoverable: true,
          });
        }
        return;
      }
      if (session.role === "overlay") return;
      await this.handleBinaryAudio(session, data);
      return;
    }

    const control = this.checkRate(this.controlRate, ws, MAX_CONTROL_PER_SECOND);
    if (!control.ok) {
      if (control.shouldWarn) {
        sendEvent(ws, session.id, ServerEvent.ERROR, {
          code: "RATE_LIMIT",
          message: "Too many control messages. Slow down.",
          recoverable: true,
        });
      }
      return;
    }

    const raw =
      typeof data === "string"
        ? data
        : Buffer.isBuffer(data)
          ? data.toString("utf8")
          : Buffer.from(data as ArrayBuffer).toString("utf8");

    if (Buffer.byteLength(raw, "utf8") > MAX_JSON_BYTES) {
      sendEvent(ws, session.id, ServerEvent.ERROR, {
        code: "MESSAGE_TOO_LARGE",
        message: "JSON control message exceeds size limit.",
        recoverable: true,
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      sendEvent(ws, session.id, ServerEvent.ERROR, {
        code: "INVALID_JSON",
        message: "Control messages must be valid JSON.",
        recoverable: true,
      });
      return;
    }

    const validated = ClientMessageSchema.safeParse(parsed);
    if (!validated.success) {
      sendEvent(ws, session.id, ServerEvent.ERROR, {
        code: "INVALID_EVENT",
        message: validated.error.issues.map((i) => i.message).join("; "),
        recoverable: true,
      });
      return;
    }

    await this.handleControlEvent(session, validated.data);
  }

  private async handleBinaryAudio(
    session: SessionState,
    data: RawData,
  ): Promise<void> {
    if (session.status === "idle" || session.status === "stopped") {
      return;
    }

    const buffer = Buffer.isBuffer(data)
      ? data
      : Buffer.from(data as ArrayBuffer);

    if (buffer.byteLength > MAX_BINARY_BYTES) {
      sendEvent(session.ws, session.id, ServerEvent.ERROR, {
        code: "AUDIO_CHUNK_TOO_LARGE",
        message: "Audio chunk exceeds size limit.",
        recoverable: true,
      });
      return;
    }

    const pipeline = this.pipelines.get(session.id);
    if (!pipeline) {
      // Drop early PCM while Deepgram is still connecting — do not spam the UI
      return;
    }

    // New clients prefix 1 byte: 0=interviewer, 1=candidate mic (memory only)
    if (buffer.byteLength >= 2) {
      const channel = buffer[0];
      const pcm = buffer.subarray(1);
      if (channel === 1) {
        pipeline.sendCandidateAudio(pcm);
        return;
      }
      if (channel === 0) {
        pipeline.sendAudio(pcm);
        return;
      }
    }

    // Legacy raw PCM (no channel byte)
    pipeline.sendAudio(buffer);
  }

  private async handleControlEvent(
    session: SessionState,
    message: ReturnType<typeof ClientMessageSchema.parse>,
  ): Promise<void> {
    switch (message.type) {
      case ClientEvent.SESSION_START:
        await this.startSession(session, message.payload);
        break;
      case ClientEvent.AUDIO_CONFIG:
        this.updateAudioConfig(session, message.payload);
        break;
      case ClientEvent.CONTEXT_UPDATE:
        this.updateContext(session, message.payload);
        break;
      case ClientEvent.ANSWER_MODE_UPDATE:
        this.updateAnswerMode(session, message.payload.mode);
        break;
      case ClientEvent.CANCEL_GENERATION:
        await this.cancelGeneration(session);
        break;
      case ClientEvent.SESSION_STOP:
        await this.stopSession(session, "client_stop");
        break;
      case ClientEvent.OVERLAY_SUBSCRIBE:
        this.subscribeOverlay(session);
        break;
      default:
        break;
    }
  }

  private subscribeOverlay(session: SessionState): void {
    session.role = "overlay";
    overlayHub.addWatcher(session.ws, session.id);
    sendEvent(
      session.ws,
      session.id,
      ServerEvent.STATUS_CHANGED,
      {
        status: "idle",
        detail: "Stealth overlay connected. Waiting for the listening session…",
      },
      { mirror: false },
    );
    logger.info("Overlay watcher subscribed", { sessionId: session.id });
  }

  private async startSession(
    session: SessionState,
    payload: {
      audio?: AudioConfig;
      context?: ContextUpdate;
      answerMode?: AnswerMode;
      authToken?: string;
    },
  ): Promise<void> {
    if (session.role === "overlay") {
      sendEvent(session.ws, session.id, ServerEvent.ERROR, {
        code: "OVERLAY_READ_ONLY",
        message: "Stealth overlay cannot start an audio session.",
        recoverable: true,
      }, { mirror: false });
      return;
    }

    if (payload.authToken) {
      const auth = verifyAuthToken(payload.authToken);
      if (!auth) {
        sendEvent(session.ws, session.id, ServerEvent.ERROR, {
          code: "AUTH_REQUIRED",
          message: "Invalid or expired login. Please log in again.",
          recoverable: true,
        });
        return;
      }
      session.userId = auth.sub;
    }

    if (!session.userId) {
      sendEvent(session.ws, session.id, ServerEvent.ERROR, {
        code: "AUTH_REQUIRED",
        message: "Please log in before starting an interview session.",
        recoverable: true,
      });
      sendEvent(session.ws, session.id, ServerEvent.STATUS_CHANGED, {
        status: "error",
        detail: "Login required",
      });
      return;
    }

    if (this.pipelines.has(session.id)) {
      await this.stopSession(session, "restart");
    }

    session.status = "connecting";
    sendEvent(session.ws, session.id, ServerEvent.STATUS_CHANGED, {
      status: "connecting",
      detail: "Initializing providers…",
    });

    if (payload.context) {
      session.context = {
        resume: payload.context.resume ?? "",
        jobDescription: payload.context.jobDescription ?? "",
        candidateSummary: payload.context.candidateSummary ?? "",
      };
    }
    if (payload.answerMode) {
      session.answerMode = payload.answerMode;
    }
    if (payload.audio) {
      session.audioConfig = payload.audio;
    }

    const providers = assertProviderKeysForSession();
    const warnings = getMissingProviderMessages();

    if (!providers.deepgram) {
      session.status = "error";
      sendEvent(session.ws, session.id, ServerEvent.ERROR, {
        code: "MISSING_DEEPGRAM_KEY",
        message:
          "DEEPGRAM_API_KEY is not configured. Set it in backend/.env and restart the backend.",
        recoverable: false,
      });
      sendEvent(session.ws, session.id, ServerEvent.STATUS_CHANGED, {
        status: "error",
        detail: "Missing Deepgram API key",
      });
      return;
    }

    try {
      const pipeline = new InterviewSessionPipeline(session);
      await pipeline.start();
      this.pipelines.set(session.id, pipeline);
      overlayHub.setPrimary(session.id);

      session.status = "listening";
      sendEvent(session.ws, session.id, ServerEvent.SESSION_READY, {
        status: "listening",
        warnings,
        providers,
      });
      sendEvent(session.ws, session.id, ServerEvent.STATUS_CHANGED, {
        status: "listening",
        detail: "Listening for interviewer audio",
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error("Failed to start session pipeline", {
        sessionId: session.id,
        error: message,
      });
      session.status = "error";
      sendEvent(session.ws, session.id, ServerEvent.ERROR, {
        code: "SESSION_START_FAILED",
        message,
        recoverable: true,
      });
      sendEvent(session.ws, session.id, ServerEvent.STATUS_CHANGED, {
        status: "error",
        detail: message,
      });
    }
  }

  private updateAudioConfig(session: SessionState, config: AudioConfig): void {
    session.audioConfig = config;
    const pipeline = this.pipelines.get(session.id);
    pipeline?.updateAudioConfig(config);
    logger.info("Audio config updated", {
      sessionId: session.id,
      sampleRate: config.sampleRate,
      source: config.source,
    });
  }

  private updateContext(session: SessionState, context: ContextUpdate): void {
    session.context = {
      resume: context.resume ?? "",
      jobDescription: context.jobDescription ?? "",
      candidateSummary: context.candidateSummary ?? "",
    };
    logger.info("Context updated", {
      sessionId: session.id,
      resumeChars: session.context.resume.length,
      jdChars: session.context.jobDescription.length,
    });
  }

  private updateAnswerMode(session: SessionState, mode: AnswerMode): void {
    session.answerMode = mode;
    logger.info("Answer mode updated", { sessionId: session.id, mode });
  }

  private async cancelGeneration(session: SessionState): Promise<void> {
    const pipeline = this.pipelines.get(session.id);
    await pipeline?.cancelGeneration("client_cancel");
  }

  private async stopSession(
    session: SessionState,
    reason: string,
  ): Promise<void> {
    const pipeline = this.pipelines.get(session.id);
    if (pipeline) {
      await pipeline.stop();
      this.pipelines.delete(session.id);
    }
    session.history = [];
    session.metrics = createEmptyMetrics();
    session.deepgram = null;
    session.generationAbort = null;
    session.activeQuestionId = null;
    session.status = "stopped";
    overlayHub.clearPrimary(session.id);

    sendEvent(session.ws, session.id, ServerEvent.SESSION_STOPPED, { reason });
    sendEvent(session.ws, session.id, ServerEvent.STATUS_CHANGED, {
      status: "stopped",
      detail: reason,
    });
  }

  private async cleanupSession(ws: WebSocket, reason: string): Promise<void> {
    const session = this.sessions.get(ws);
    if (!session) return;

    const pipeline = this.pipelines.get(session.id);
    if (pipeline) {
      await pipeline.stop();
      this.pipelines.delete(session.id);
    }

    overlayHub.clearPrimary(session.id);
    overlayHub.removeWatcher(ws);
    this.sessions.delete(ws);
    this.binaryRate.delete(ws);
    this.controlRate.delete(ws);
    logger.info("Session cleaned up", { sessionId: session.id, reason });
  }
}
