import type { ContextUpdate } from "../types/events.js";
import type { QaPair } from "../websocket/websocket.types.js";

/** How many Q&A pairs to send into the LLM prompt (interview follow-ups need memory) */
const LLM_CONTEXT_LIMIT = 12;
/** How many of the candidate's own spoken lines to remember */
const CANDIDATE_SPEECH_LIMIT = 20;

/**
 * In-memory conversation context for a single WebSocket session.
 * Stores every Q&A pair for the session; LLM only receives the latest few.
 * Also stores what the candidate said on their mic (never auto-answered).
 */
export class AnswerContextService {
  private context: ContextUpdate = {
    resume: "",
    jobDescription: "",
    candidateSummary: "",
  };
  private history: QaPair[] = [];
  private candidateSpoken: Array<{ text: string; at: number }> = [];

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

  /** Remember what the candidate said aloud (mic) — never trigger an AI reply */
  addCandidateSpoken(text: string, at = Date.now()): void {
    const cleaned = text.trim();
    if (!cleaned) return;
    this.candidateSpoken.push({ text: cleaned, at });
    if (this.candidateSpoken.length > CANDIDATE_SPEECH_LIMIT) {
      this.candidateSpoken = this.candidateSpoken.slice(-CANDIDATE_SPEECH_LIMIT);
    }
  }

  getCandidateSpoken(limit = 12): Array<{ text: string; at: number }> {
    return this.candidateSpoken.slice(-limit);
  }

  clear(): void {
    this.history = [];
    this.candidateSpoken = [];
  }

  clearAll(): void {
    this.history = [];
    this.candidateSpoken = [];
    this.context = { resume: "", jobDescription: "", candidateSummary: "" };
  }
}
