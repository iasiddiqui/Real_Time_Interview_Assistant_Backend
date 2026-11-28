import { randomUUID } from "node:crypto";
import { DeepgramLiveService } from "./deepgram.service.js";
import { QuestionDetectorService } from "./question-detector.service.js";
import { LlmService } from "./llm.service.js";
import { AnswerContextService } from "./answer-context.service.js";
import { isRepeatRequest } from "../prompts/answer.prompt.js";
import { sendEvent } from "../websocket/websocket.events.js";
import { ServerEvent, type AudioConfig } from "../types/events.js";
import type { SessionState } from "../websocket/websocket.types.js";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";
import {
  markSessionStopped,
  saveChatMessage,
} from "../db/chat.repository.js";

/**
 * Owns one interview session's audio → STT → detection → LLM pipeline.
 */
export class InterviewSessionPipeline {
  private deepgram: DeepgramLiveService | null = null;
  /** Separate STT for candidate mic — remember only, never answer */
  private candidateDeepgram: DeepgramLiveService | null = null;
  private readonly detector = new QuestionDetectorService();
  private readonly context = new AnswerContextService();
  private llm: LlmService | null = null;
  private generationAbort: AbortController | null = null;
  private stopped = false;
  private answering = false;
  /** Monotonic id so stale LLM streams can never overwrite a newer question */
  private generationSeq = 0;
  private candidateSpeechBuffer = "";

  constructor(private readonly session: SessionState) {
    this.context.setContext(session.context);
    this.detector.onCommit((q) => {
      void this.handleDetectedQuestion(q.question, q.confidence);
    });
  }

  async start(): Promise<void> {
    const audio = this.session.audioConfig ?? {
      sampleRate: 48000,
      channels: 1,
      encoding: "linear16" as const,
      source: "microphone" as const,
    };
    this.session.audioConfig = audio;

    this.deepgram = new DeepgramLiveService(
      (result) => this.onTranscript(result),
      (error) => {
        sendEvent(this.session.ws, this.session.id, ServerEvent.ERROR, {
          code: "DEEPGRAM_ERROR",
          message: error.message,
          recoverable: true,
        });
        sendEvent(this.session.ws, this.session.id, ServerEvent.STATUS_CHANGED, {
          status: "error",
          detail: error.message,
        });
      },
    );

    await this.deepgram.connect(audio);
    this.session.deepgram = this.deepgram;

    // Always ready for optional candidate-mic channel (Meet/PC dual capture)
    this.candidateDeepgram = new DeepgramLiveService(
      (result) => this.onCandidateTranscript(result),
      (error) => {
        logger.warn("Candidate mic Deepgram error", {
          sessionId: this.session.id,
          message: error.message,
        });
      },
    );
    await this.candidateDeepgram.connect(audio);

    if (env.GROQ_API_KEY?.trim()) {
      this.llm = new LlmService();
    }
  }

  updateAudioConfig(config: AudioConfig): void {
    this.session.audioConfig = config;
    // Deepgram requires reconnect for sample-rate changes; POC keeps first config.
    logger.warn(
      "Audio config update received after start — sample rate changes require a new session",
      { sessionId: this.session.id },
    );
  }

  sendAudio(chunk: Buffer): void {
    if (this.stopped) return;
    this.deepgram?.sendAudio(chunk);
  }

  /** Candidate mic PCM — transcribed for memory only (no question answers) */
  sendCandidateAudio(chunk: Buffer): void {
    if (this.stopped) return;
    this.candidateDeepgram?.sendAudio(chunk);
  }

  async cancelGeneration(reason: string): Promise<void> {
    if (!this.generationAbort) return;
    const cancelledQuestionId = this.session.activeQuestionId;
    logger.info("Cancelling generation", {
      sessionId: this.session.id,
      reason,
      cancelledQuestionId,
    });
    this.generationAbort.abort();
    this.generationAbort = null;
    this.answering = false;
    // Only notify cancel for explicit user cancel — supersede is followed by ANSWER_STARTED
    if (reason === "client_cancel" || reason === "session_stop") {
      if (cancelledQuestionId) {
        sendEvent(this.session.ws, this.session.id, ServerEvent.ANSWER_COMPLETED, {
          questionId: cancelledQuestionId,
          answer: "",
          cancelled: true,
        });
      }
      sendEvent(this.session.ws, this.session.id, ServerEvent.STATUS_CHANGED, {
        status: "listening",
        detail: "Generation cancelled",
      });
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.cancelGeneration("session_stop");
    await this.deepgram?.close();
    this.deepgram = null;
    this.session.deepgram = null;
    await this.candidateDeepgram?.close();
    this.candidateDeepgram = null;
    this.detector.reset();
    this.context.clearAll();
    this.session.history = [];
    this.candidateSpeechBuffer = "";
    void markSessionStopped(this.session.id);
  }

  private onCandidateTranscript(result: {
    text: string;
    isFinal: boolean;
    speechFinal: boolean;
    utteranceEnd: boolean;
  }): void {
    if (this.stopped) return;
    if (result.text && result.isFinal) {
      this.candidateSpeechBuffer = [
        this.candidateSpeechBuffer,
        result.text.trim(),
      ]
        .filter(Boolean)
        .join(" ")
        .trim();
      sendEvent(this.session.ws, this.session.id, ServerEvent.TRANSCRIPT_FINAL, {
        text: result.text,
        speaker: "you",
      });
    }
    if (result.speechFinal || result.utteranceEnd) {
      const spoken = this.candidateSpeechBuffer.trim();
      this.candidateSpeechBuffer = "";
      if (spoken) {
        this.context.addCandidateSpoken(spoken);
        logger.info("Remembered candidate spoken answer", {
          sessionId: this.session.id,
          chars: spoken.length,
        });
      }
    }
  }

  private onTranscript(result: {
    text: string;
    isFinal: boolean;
    speechFinal: boolean;
    utteranceEnd: boolean;
  }): void {
    if (this.stopped) return;

    if (result.text && !result.isFinal) {
      sendEvent(this.session.ws, this.session.id, ServerEvent.TRANSCRIPT_INTERIM, {
        text: result.text,
        speechFinal: result.speechFinal,
        speaker: "interviewer",
      });
      if (!this.answering) {
        sendEvent(this.session.ws, this.session.id, ServerEvent.STATUS_CHANGED, {
          status: "processing",
          detail: "Transcribing…",
        });
      }
    }

    if (result.text && result.isFinal) {
      sendEvent(this.session.ws, this.session.id, ServerEvent.TRANSCRIPT_FINAL, {
        text: result.text,
        speaker: "interviewer",
      });
    }

    if (result.speechFinal || result.utteranceEnd) {
      const speechEnd = Date.now();
      this.session.metrics.speechEndAt = speechEnd;
    }

    const immediate = this.detector.ingest(result);
    if (immediate) {
      void this.handleDetectedQuestion(immediate.question, immediate.confidence);
      return;
    }

    // Return to listening after an utterance ends without a detected question
    if (
      (result.speechFinal || result.utteranceEnd) &&
      !this.answering &&
      !this.stopped
    ) {
      sendEvent(this.session.ws, this.session.id, ServerEvent.STATUS_CHANGED, {
        status: "listening",
        detail:
          "Speech heard — waiting for a complete interview question (then pause ~1s).",
      });
    }
  }

  private async handleDetectedQuestion(
    question: string,
    confidence: number,
  ): Promise<void> {
    if (this.stopped) return;

    const repeat = isRepeatRequest(question);
    const history = this.context.getLlmHistory();
    const last = history[history.length - 1];

    // "Could you please repeat again?" → re-answer the previous real question
    let effectiveQuestion = question;
    if (repeat && last?.question) {
      effectiveQuestion = last.question;
      logger.info("Repeat request mapped to previous question", {
        sessionId: this.session.id,
        heard: question,
        previous: effectiveQuestion,
      });
    }

    const questionId = randomUUID();
    const generation = ++this.generationSeq;
    const detectedAt = Date.now();
    this.session.activeQuestionId = questionId;
    this.session.metrics.questionDetectedAt = detectedAt;

    if (this.session.metrics.speechEndAt != null) {
      this.session.metrics.questionDetectionDelayMs =
        detectedAt - this.session.metrics.speechEndAt;
    }

    sendEvent(this.session.ws, this.session.id, ServerEvent.QUESTION_DETECTED, {
      questionId,
      question: effectiveQuestion,
      confidence,
    });
    sendEvent(this.session.ws, this.session.id, ServerEvent.STATUS_CHANGED, {
      status: "question_detected",
      detail: repeat
        ? `Repeat: ${effectiveQuestion}`
        : effectiveQuestion,
    });
    this.emitMetrics();

    // Cancel any in-flight answer for a newer question
    if (this.answering) {
      await this.cancelGeneration("superseded");
    }

    await this.generateAnswer(
      questionId,
      effectiveQuestion,
      generation,
      repeat && Boolean(last?.question),
    );
  }

  private async generateAnswer(
    questionId: string,
    question: string,
    generation: number,
    isRepeatRequest = false,
  ): Promise<void> {
    if (!this.llm) {
      sendEvent(this.session.ws, this.session.id, ServerEvent.ERROR, {
        code: "MISSING_GROQ_KEY",
        message:
          "GROQ_API_KEY is not configured. Question was detected but answer generation is unavailable.",
        recoverable: true,
      });
      sendEvent(this.session.ws, this.session.id, ServerEvent.STATUS_CHANGED, {
        status: "listening",
        detail: "Listening (LLM unavailable)",
      });
      return;
    }

    // Refresh context from session (may have been updated mid-session)
    this.context.setContext(this.session.context);

    const abort = new AbortController();
    this.generationAbort = abort;
    this.answering = true;

    const llmStart = Date.now();
    this.session.metrics.llmRequestStartAt = llmStart;
    this.session.metrics.firstTokenAt = null;
    this.session.metrics.answerCompletedAt = null;
    this.session.metrics.llmTimeToFirstTokenMs = null;
    this.session.metrics.speechEndToFirstTokenMs = null;
    this.session.metrics.totalAnswerDurationMs = null;

    sendEvent(this.session.ws, this.session.id, ServerEvent.ANSWER_STARTED, {
      questionId,
      mode: this.session.answerMode,
    });
    sendEvent(this.session.ws, this.session.id, ServerEvent.STATUS_CHANGED, {
      status: "thinking",
      detail: "Generating answer…",
    });

    let fullAnswer = "";

    const resumeChars = this.session.context.resume?.trim().length ?? 0;
    const jdChars = this.session.context.jobDescription?.trim().length ?? 0;
    logger.info("Generating answer with context", {
      sessionId: this.session.id,
      questionId,
      resumeChars,
      jdChars,
      historyPairs: this.context.getLlmHistory().length,
      isRepeatRequest,
    });

    if (resumeChars === 0 && jdChars === 0) {
      sendEvent(this.session.ws, this.session.id, ServerEvent.STATUS_CHANGED, {
        status: "thinking",
        detail:
          "Generating answer (no resume/JD saved yet — Save context on the dashboard first).",
      });
    }

    await this.llm.streamAnswer(
      {
        question,
        resume: this.session.context.resume,
        jobDescription: this.session.context.jobDescription,
        candidateSummary: this.session.context.candidateSummary,
        mode: this.session.answerMode,
        history: this.context.getLlmHistory(),
        candidateSpoken: this.context.getCandidateSpoken(),
        isRepeatRequest,
      },
      {
        onToken: (token) => {
          // Drop tokens if this generation was superseded
          if (abort.signal.aborted) return;
          if (generation !== this.generationSeq) return;
          if (this.session.activeQuestionId !== questionId) return;
          if (this.session.status !== "answering") {
            this.session.status = "answering";
            sendEvent(this.session.ws, this.session.id, ServerEvent.STATUS_CHANGED, {
              status: "answering",
            });
          }
          sendEvent(this.session.ws, this.session.id, ServerEvent.ANSWER_TOKEN, {
            questionId,
            token,
          });
        },
        onFirstToken: () => {
          if (
            abort.signal.aborted ||
            generation !== this.generationSeq ||
            this.session.activeQuestionId !== questionId
          ) {
            return;
          }
          const first = Date.now();
          this.session.metrics.firstTokenAt = first;
          this.session.metrics.llmTimeToFirstTokenMs = first - llmStart;
          if (this.session.metrics.speechEndAt != null) {
            this.session.metrics.speechEndToFirstTokenMs =
              first - this.session.metrics.speechEndAt;
          }
          this.emitMetrics();
        },
        onComplete: (answer) => {
          fullAnswer = answer;
        },
        onError: (error) => {
          if (generation !== this.generationSeq) return;
          if (this.session.activeQuestionId !== questionId) return;
          sendEvent(this.session.ws, this.session.id, ServerEvent.ERROR, {
            code: "LLM_ERROR",
            message: error.message,
            recoverable: true,
          });
        },
      },
      abort.signal,
    );

    if (this.stopped) return;

    // Another question took over — do not emit completion for this stale run
    if (
      generation !== this.generationSeq ||
      this.session.activeQuestionId !== questionId ||
      abort.signal.aborted
    ) {
      return;
    }

    const completedAt = Date.now();
    this.session.metrics.answerCompletedAt = completedAt;
    this.session.metrics.totalAnswerDurationMs = completedAt - llmStart;
    this.answering = false;
    this.generationAbort = null;

    const cleanAnswer = fullAnswer.trim();
    sendEvent(this.session.ws, this.session.id, ServerEvent.ANSWER_COMPLETED, {
      questionId,
      answer: cleanAnswer,
      cancelled: false,
    });

    if (cleanAnswer) {
      const pair = {
        questionId,
        question,
        answer: cleanAnswer,
        createdAt: completedAt,
      };
      this.context.addExchange(pair);
      this.session.history = this.context.getHistory();
      void saveChatMessage({
        sessionId: this.session.id,
        questionId,
        question,
        answer: cleanAnswer,
        createdAt: completedAt,
        userId: this.session.userId,
      });
      sendEvent(this.session.ws, this.session.id, ServerEvent.HISTORY_UPDATE, {
        items: this.session.history.map((item) => ({
          questionId: item.questionId,
          question: item.question,
          answer: item.answer,
          createdAt: item.createdAt,
        })),
      });
    }

    this.emitMetrics();
    sendEvent(this.session.ws, this.session.id, ServerEvent.STATUS_CHANGED, {
      status: "listening",
      detail: "Listening for next question",
    });
    this.session.status = "listening";
  }

  private emitMetrics(): void {
    sendEvent(this.session.ws, this.session.id, ServerEvent.METRICS_UPDATE, {
      ...this.session.metrics,
    });
  }
}
