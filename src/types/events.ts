import { z } from "zod";

/** Client → Server control event names */
export const ClientEvent = {
  SESSION_START: "SESSION_START",
  AUDIO_CONFIG: "AUDIO_CONFIG",
  SESSION_STOP: "SESSION_STOP",
  CONTEXT_UPDATE: "CONTEXT_UPDATE",
  ANSWER_MODE_UPDATE: "ANSWER_MODE_UPDATE",
  CANCEL_GENERATION: "CANCEL_GENERATION",
  /** Stealth overlay: receive mirrored Q&A events, no audio */
  OVERLAY_SUBSCRIBE: "OVERLAY_SUBSCRIBE",
} as const;

export type ClientEventName = (typeof ClientEvent)[keyof typeof ClientEvent];

/** Server → Client event names */
export const ServerEvent = {
  SESSION_READY: "SESSION_READY",
  TRANSCRIPT_INTERIM: "TRANSCRIPT_INTERIM",
  TRANSCRIPT_FINAL: "TRANSCRIPT_FINAL",
  QUESTION_DETECTED: "QUESTION_DETECTED",
  ANSWER_STARTED: "ANSWER_STARTED",
  ANSWER_TOKEN: "ANSWER_TOKEN",
  ANSWER_COMPLETED: "ANSWER_COMPLETED",
  STATUS_CHANGED: "STATUS_CHANGED",
  METRICS_UPDATE: "METRICS_UPDATE",
  HISTORY_UPDATE: "HISTORY_UPDATE",
  ERROR: "ERROR",
  SESSION_STOPPED: "SESSION_STOPPED",
} as const;

export type ServerEventName = (typeof ServerEvent)[keyof typeof ServerEvent];

export const AnswerModeSchema = z.enum(["concise", "detailed", "star"]);
export type AnswerMode = z.infer<typeof AnswerModeSchema>;

export const SessionStatusSchema = z.enum([
  "idle",
  "connecting",
  "listening",
  "processing",
  "question_detected",
  "thinking",
  "answering",
  "reconnecting",
  "error",
  "stopped",
]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const AudioConfigSchema = z.object({
  sampleRate: z.number().int().positive(),
  channels: z.number().int().positive().default(1),
  encoding: z.literal("linear16").default("linear16"),
  source: z.enum(["microphone", "tab"]),
});
export type AudioConfig = z.infer<typeof AudioConfigSchema>;

export const ContextUpdateSchema = z.object({
  resume: z.string().max(20_000).default(""),
  jobDescription: z.string().max(20_000).default(""),
  candidateSummary: z.string().max(5_000).optional().default(""),
});
export type ContextUpdate = z.infer<typeof ContextUpdateSchema>;

export const SessionStartSchema = z.object({
  audio: AudioConfigSchema.optional(),
  context: ContextUpdateSchema.optional(),
  answerMode: AnswerModeSchema.optional().default("concise"),
  /** JWT from login/register — preferred over spoofable userId */
  authToken: z.string().min(10).max(4096).optional(),
});
export type SessionStartPayload = z.infer<typeof SessionStartSchema>;

export const ClientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal(ClientEvent.SESSION_START), payload: SessionStartSchema }),
  z.object({ type: z.literal(ClientEvent.AUDIO_CONFIG), payload: AudioConfigSchema }),
  z.object({ type: z.literal(ClientEvent.SESSION_STOP), payload: z.object({}).optional() }),
  z.object({ type: z.literal(ClientEvent.CONTEXT_UPDATE), payload: ContextUpdateSchema }),
  z.object({
    type: z.literal(ClientEvent.ANSWER_MODE_UPDATE),
    payload: z.object({ mode: AnswerModeSchema }),
  }),
  z.object({
    type: z.literal(ClientEvent.CANCEL_GENERATION),
    payload: z.object({ reason: z.string().optional() }).optional(),
  }),
  z.object({
    type: z.literal(ClientEvent.OVERLAY_SUBSCRIBE),
    payload: z.object({}).optional(),
  }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

export interface LatencyMetrics {
  speechEndAt: number | null;
  questionDetectedAt: number | null;
  llmRequestStartAt: number | null;
  firstTokenAt: number | null;
  answerCompletedAt: number | null;
  questionDetectionDelayMs: number | null;
  llmTimeToFirstTokenMs: number | null;
  speechEndToFirstTokenMs: number | null;
  totalAnswerDurationMs: number | null;
}

export interface ServerMessageBase {
  type: ServerEventName;
  sessionId: string;
  timestamp: number;
}

export type ServerMessage =
  | (ServerMessageBase & {
      type: "SESSION_READY";
      payload: {
        status: SessionStatus;
        warnings: string[];
        providers: { deepgram: boolean; groq: boolean };
      };
    })
  | (ServerMessageBase & {
      type: "TRANSCRIPT_INTERIM";
      payload: {
        text: string;
        speechFinal?: boolean;
        speaker?: "interviewer" | "you";
      };
    })
  | (ServerMessageBase & {
      type: "TRANSCRIPT_FINAL";
      payload: {
        text: string;
        utteranceId?: string;
        speaker?: "interviewer" | "you";
      };
    })
  | (ServerMessageBase & {
      type: "QUESTION_DETECTED";
      payload: { questionId: string; question: string; confidence: number };
    })
  | (ServerMessageBase & {
      type: "ANSWER_STARTED";
      payload: { questionId: string; mode: AnswerMode };
    })
  | (ServerMessageBase & {
      type: "ANSWER_TOKEN";
      payload: { questionId: string; token: string };
    })
  | (ServerMessageBase & {
      type: "ANSWER_COMPLETED";
      payload: { questionId: string; answer: string; cancelled?: boolean };
    })
  | (ServerMessageBase & {
      type: "STATUS_CHANGED";
      payload: { status: SessionStatus; detail?: string };
    })
  | (ServerMessageBase & {
      type: "METRICS_UPDATE";
      payload: LatencyMetrics;
    })
  | (ServerMessageBase & {
      type: "HISTORY_UPDATE";
      payload: {
        items: Array<{
          questionId: string;
          question: string;
          answer: string;
          createdAt: number;
        }>;
      };
    })
  | (ServerMessageBase & {
      type: "ERROR";
      payload: { code: string; message: string; recoverable: boolean };
    })
  | (ServerMessageBase & {
      type: "SESSION_STOPPED";
      payload: { reason?: string };
    });
