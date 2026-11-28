import type { ContextUpdate } from "../types/events.js";
import type { QaPair } from "../websocket/websocket.types.js";

/** How many Q&A pairs to send into the LLM prompt */
const LLM_CONTEXT_LIMIT = 5;

/**
 * In-memory conversation context for a single WebSocket session.
 * Stores every Q&A pair for the session; LLM only receives the latest few.
 */
export class AnswerContextService {
  private context: ContextUpdate = {
    resume: "",
    jobDescription: "",
    candidateSummary: "",
  };
  private history: QaPair[] = [];

  setContext(context: ContextUpdate): void {
    this.context = {
      resume: context.resume ?? "",
      jobDescription: context.jobDescription ?? "",
      candidateSummary: context.candidateSummary ?? "",
    };
  }

  getContext(): ContextUpdate {
    return { ...this.context };
  }

  /** Full session history (all stored Q&A) */
  getHistory(): QaPair[] {
    return [...this.history];
  }

  /** Latest N pairs for LLM prompt context */
  getLlmHistory(limit = LLM_CONTEXT_LIMIT): QaPair[] {
    return this.history.slice(-limit);
  }

  addExchange(pair: QaPair): void {
    this.history.push(pair);
  }

  clear(): void {
    this.history = [];
  }

  clearAll(): void {
    this.history = [];
    this.context = { resume: "", jobDescription: "", candidateSummary: "" };
  }
}
