import type { WebSocket } from "ws";
import type { ServerEventName, ServerMessage } from "../types/events.js";
import { logger } from "../utils/logger.js";

const MIRROR_EVENTS = new Set<ServerEventName>([
  "QUESTION_DETECTED",
  "ANSWER_STARTED",
  "ANSWER_TOKEN",
  "ANSWER_COMPLETED",
  "STATUS_CHANGED",
  "SESSION_STOPPED",
  "ERROR",
]);

/**
 * Fans out selected primary-session events to stealth overlay watchers
 * (separate WebSocket connections that do not capture audio).
 */
class OverlayHub {
  private primarySessionId: string | null = null;
  private readonly watchers = new Map<WebSocket, string>();

  setPrimary(sessionId: string): void {
    this.primarySessionId = sessionId;
  }

  clearPrimary(sessionId: string): void {
    if (this.primarySessionId === sessionId) {
      this.primarySessionId = null;
    }
  }

  addWatcher(ws: WebSocket, watcherSessionId: string): void {
    this.watchers.set(ws, watcherSessionId);
  }

  removeWatcher(ws: WebSocket): void {
    this.watchers.delete(ws);
  }

  mirror(
    fromSessionId: string,
    type: ServerEventName,
    payload: ServerMessage["payload"],
  ): void {
    if (!this.primarySessionId || fromSessionId !== this.primarySessionId) {
      return;
    }
    if (!MIRROR_EVENTS.has(type)) return;

    const timestamp = Date.now();
    for (const [ws, watcherId] of this.watchers) {
      if (ws.readyState !== ws.OPEN) continue;
      try {
        ws.send(
          JSON.stringify({
            type,
            sessionId: watcherId,
            timestamp,
            payload,
          }),
        );
      } catch (err) {
        logger.error("Failed to mirror event to overlay", {
          type,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
}

export const overlayHub = new OverlayHub();
