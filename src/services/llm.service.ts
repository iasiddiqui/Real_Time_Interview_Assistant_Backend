import Groq from "groq-sdk";
import { env } from "../config/env.js";
import { SYSTEM_PROMPT } from "../prompts/system.prompt.js";
import {
  buildAnswerUserPrompt,
  type AnswerPromptInput,
} from "../prompts/answer.prompt.js";
import { logger } from "../utils/logger.js";

export interface StreamAnswerHandlers {
  onToken: (token: string) => void;
  onFirstToken?: () => void;
  onComplete: (fullAnswer: string) => void;
  onError: (error: Error) => void;
}

function isGptOssModel(model: string): boolean {
  return /gpt-oss/i.test(model);
}

function isQwenReasoningModel(model: string): boolean {
  return /qwen3/i.test(model);
}

export class LlmService {
  private readonly client: Groq;

  constructor() {
    if (!env.GROQ_API_KEY?.trim()) {
      throw new Error("GROQ_API_KEY is missing");
    }
    this.client = new Groq({ apiKey: env.GROQ_API_KEY });
  }

  buildPrompt(input: AnswerPromptInput): { system: string; user: string } {
    return {
      system: SYSTEM_PROMPT,
      user: buildAnswerUserPrompt(input),
    };
  }

  /**
   * Uses non-stream completion for reliability (stream was truncating to
   * fragments like "Wi-Fi a." / "Good afternoon. It a"), then pushes the
   * full text to the UI as tokens so the panel still updates live.
   */
  async streamAnswer(
    input: AnswerPromptInput,
    handlers: StreamAnswerHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) {
      handlers.onComplete("");
      return;
    }

    try {
      let answer = sanitizeAnswer(await this.completeAnswer(input, signal));
      if (signal?.aborted) {
        handlers.onComplete("");
        return;
      }

      if (!answer || isGarbageAnswer(answer, input)) {
        logger.warn("Groq answer empty/garbage; retrying once", {
          preview: answer.slice(0, 80),
        });
        answer = sanitizeAnswer(await this.completeAnswer(input, signal));
        if (signal?.aborted) {
          handlers.onComplete("");
          return;
        }
      }

      if (!answer || isGarbageAnswer(answer, input)) {
        handlers.onError(
          new Error(
            "Model returned an empty or broken answer. Ask the question again clearly.",
          ),
        );
        handlers.onComplete("");
        return;
      }

      handlers.onFirstToken?.();
      // Chunk so the UI still feels like streaming
      for (const piece of chunkForUi(answer)) {
        if (signal?.aborted) {
          handlers.onComplete("");
          return;
        }
        handlers.onToken(piece);
      }
      handlers.onComplete(answer);
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        handlers.onComplete("");
        return;
      }
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error("Groq answer failed", { message: error.message });
      handlers.onError(error);
    }
  }

  private async completeAnswer(
    input: AnswerPromptInput,
    signal?: AbortSignal,
  ): Promise<string> {
    const { system, user } = this.buildPrompt(input);
    const maxTokens =
      input.mode === "detailed" ? 1200 : input.mode === "star" ? 1100 : 700;

    const completion = await this.client.chat.completions.create(
      {
        model: env.GROQ_MODEL,
        temperature: input.mode === "concise" ? 0.3 : 0.45,
        max_tokens: maxTokens,
        stream: false,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        ...(isGptOssModel(env.GROQ_MODEL)
          ? { reasoning_effort: "low" as const }
          : {}),
        ...(isQwenReasoningModel(env.GROQ_MODEL)
          ? { reasoning_effort: "none" as const }
          : {}),
      },
      { signal },
    );

    const msg = completion.choices?.[0]?.message;
    const content = msg?.content?.trim() ?? "";
    // Some reasoning models put leftover text in other fields — prefer content only
    return content;
  }
}

function chunkForUi(text: string): string[] {
  const parts: string[] = [];
  const words = text.split(/(\s+)/);
  let buf = "";
  for (const w of words) {
    buf += w;
    if (buf.length >= 24) {
      parts.push(buf);
      buf = "";
    }
  }
  if (buf) parts.push(buf);
  return parts.length ? parts : [text];
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name;
  const message = (err as { message?: string }).message ?? "";
  return name === "AbortError" || /aborted|abort/i.test(message);
}

function sanitizeAnswer(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^\s*assistant:?\s*/i, "")
    .trim();
}

function isGreetingLike(question: string): boolean {
  const q = question.toLowerCase().replace(/[?.!,…]+$/g, "").trim();
  return /^(hi|hello|hey|good (morning|afternoon|evening)|how are you|how're you|what's up|whats up|thank you|thanks)$/i.test(
    q,
  );
}

/** Catches truncated / broken fragments like "Wi-Fi a." or "Good afternoon. It a" */
function isGarbageAnswer(text: string, input?: AnswerPromptInput): boolean {
  const t = text.trim();
  if (!t) return true;
  const words = t.split(/\s+/).filter(Boolean);
  const greetingQ = input ? isGreetingLike(input.question) : false;

  // Dangling endings: "Wi-Fi a." / "... It a" / ends on a tiny stub word
  if (
    /\b(a|an|the|to|of|and|or|but|with|for|it|is|are|was|were|my|your|i)\.?$/i.test(
      t,
    )
  ) {
    return true;
  }

  const last = words[words.length - 1]?.replace(/[.?!,"']+$/g, "") ?? "";
  if (last.length <= 1 && words.length <= 8) return true;

  // Technical answers that are tiny stubs
  if (!greetingQ && words.length < 8) return true;

  // Greetings need at least a short complete sentence
  if (greetingQ && words.length < 3) return true;
  if (greetingQ && !/[.!?]$/.test(t) && words.length < 6) return true;

  if (!/[.!?]$/.test(t) && words.length < 12) return true;

  if (/^i\s+that\s+you/i.test(t)) return true;
  if (
    /^(i|you|please|that|could|can)(\s+(i|you|please|that|could|can)){1,4}$/i.test(
      t,
    )
  ) {
    return true;
  }

  return false;
}

/** Test helper — exposes mode-specific prompt differences without network */
export function previewAnswerPrompt(input: AnswerPromptInput): string {
  return buildAnswerUserPrompt(input);
}
