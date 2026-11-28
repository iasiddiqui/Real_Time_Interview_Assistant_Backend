import type { WebSocket } from "ws";
import type { ServerMessage, ServerEventName } from "../types/events.js";
import { logger } from "../utils/logger.js";
import { overlayHub } from "../services/overlay-hub.service.js";

export function sendEvent(
  ws: WebSocket,
  sessionId: string,
  type: ServerEventName,
  payload: ServerMessage["payload"],
  options?: { mirror?: boolean },
): void {
  if (ws.readyState !== ws.OPEN) {
    logger.warn("Skipping send — WebSocket not open", { sessionId, type });
    return;
  }

  const message = {
    type,
    sessionId,
    timestamp: Date.now(),
    payload,
  };

  try {
    ws.send(JSON.stringify(message));
  } catch (err) {
    logger.error("Failed to send WebSocket event", {
      sessionId,
      type,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Default: mirror primary-session events to stealth overlay watchers
  if (options?.mirror !== false) {
    overlayHub.mirror(sessionId, type, payload);
  }
}
