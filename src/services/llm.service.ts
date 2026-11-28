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

  async streamAnswer(
    input: AnswerPromptInput,
    handlers: StreamAnswerHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) {
      handlers.onComplete("");
      return;
    }

    const { system, user } = this.buildPrompt(input);
    let full = "";
    let sawFirst = false;

    // gpt-oss models spend many tokens on hidden reasoning first.
    // A low max_tokens (e.g. 220) can produce ZERO visible answer content.
    const maxTokens =
      input.mode === "detailed" ? 1200 : input.mode === "star" ? 1100 : 900;

    try {
      const stream = await this.client.chat.completions.create(
        {
          model: env.GROQ_MODEL,
          temperature: input.mode === "concise" ? 0.3 : 0.45,
          max_tokens: maxTokens,
          stream: true,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          // Avoid hidden-reasoning eating the token budget
          ...(isGptOssModel(env.GROQ_MODEL)
            ? { reasoning_effort: "low" as const }
            : {}),
          ...(isQwenReasoningModel(env.GROQ_MODEL)
            ? { reasoning_effort: "none" as const }
            : {}),
        },
        { signal },
      );

      for await (const chunk of stream) {
        if (signal?.aborted) break;
        const token = chunk.choices?.[0]?.delta?.content ?? "";
        if (!token) continue;
        if (!sawFirst) {
          sawFirst = true;
          handlers.onFirstToken?.();
        }
        full += token;
        handlers.onToken(token);
      }

      if (signal?.aborted) {
        handlers.onComplete("");
        return;
      }

      let answer = sanitizeAnswer(full.trim());
      if (!answer || isGarbageAnswer(answer)) {
        logger.warn("Groq stream empty/garbage; retrying non-stream", {
          preview: full.slice(0, 80),
        });
        const fallback = sanitizeAnswer(await this.nonStreamAnswer(input, signal));
        if (signal?.aborted) {
          handlers.onComplete("");
          return;
        }
        if (fallback && !isGarbageAnswer(fallback)) {
          // onComplete replaces any streamed junk in the UI
          handlers.onComplete(fallback);
          return;
        }
        handlers.onError(
          new Error(
            "Model returned an empty or broken answer. Ask the question again clearly.",
          ),
        );
        handlers.onComplete("");
        return;
      }

      handlers.onComplete(answer);
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        handlers.onComplete("");
        return;
      }
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error("Groq streaming failed", { message: error.message });
      handlers.onError(error);
    }
  }

  private async nonStreamAnswer(
    input: AnswerPromptInput,
    signal?: AbortSignal,
  ): Promise<string> {
    const { system, user } = this.buildPrompt(input);
    const completion = await this.client.chat.completions.create(
      {
        model: env.GROQ_MODEL,
        temperature: 0.3,
        max_tokens: 900,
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

    return completion.choices?.[0]?.message?.content?.trim() ?? "";
  }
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

/** Catches broken fragments like "I that you please" / "I apologize my Since specific about" */
function isGarbageAnswer(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length < 8 && !/[.?!]$/.test(t)) return true;
  if (/^i\s+that\s+you/i.test(t)) return true;
  if (/^(i|you|please|that|could|can)(\s+(i|you|please|that|could|can)){1,4}$/i.test(t)) {
    return true;
  }
  // Capitalized mid-sentence junk ("my Since specific") without real punctuation flow
  if (words.length <= 12 && /(?:^|\s)[a-z]+(?:\s+[A-Z][a-z]+){2,}/.test(t) && !/[.?!]/.test(t)) {
    return true;
  }
  // Mostly function / apology filler with no technical content
  if (words.length <= 10) {
    const content = words.filter(
      (w) =>
        !/^(i|you|me|my|the|a|an|to|of|and|or|please|could|can|that|this|it|about|since|specific|apologize|sorry|am|is|are)$/i.test(
          w,
        ),
    );
    if (content.length <= 1) return true;
  }
  return false;
}

/** Test helper — exposes mode-specific prompt differences without network */
export function previewAnswerPrompt(input: AnswerPromptInput): string {
  return buildAnswerUserPrompt(input);
}
