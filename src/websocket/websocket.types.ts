import type WebSocket from "ws";
import type {
  AnswerMode,
  AudioConfig,
  ContextUpdate,
  LatencyMetrics,
  SessionStatus,
} from "../types/events.js";

export interface QaPair {
  questionId: string;
  question: string;
  answer: string;
  createdAt: number;
}

export interface SessionState {
  id: string;
  ws: WebSocket;
  status: SessionStatus;
  /** primary = normal interview session; overlay = capture-hidden watcher */
  role: "primary" | "overlay";
  /** Logged-in user id (from create account / login) */
  userId: string | null;
  audioConfig: AudioConfig | null;
  context: ContextUpdate;
  answerMode: AnswerMode;
  history: QaPair[];
  metrics: LatencyMetrics;
  createdAt: number;
  lastActivityAt: number;
  /** Opaque handle for Deepgram live connection (set in later phases) */
  deepgram: unknown | null;
  /** AbortController for in-flight LLM generation */
  generationAbort: AbortController | null;
  activeQuestionId: string | null;
}

export function createEmptyMetrics(): LatencyMetrics {
  return {
    speechEndAt: null,
    questionDetectedAt: null,
    llmRequestStartAt: null,
    firstTokenAt: null,
    answerCompletedAt: null,
    questionDetectionDelayMs: null,
    llmTimeToFirstTokenMs: null,
    speechEndToFirstTokenMs: null,
    totalAnswerDurationMs: null,
  };
}
