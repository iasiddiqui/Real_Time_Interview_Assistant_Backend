import { describe, expect, it } from "vitest";
import { ClientMessageSchema, ClientEvent } from "../src/types/events.js";
import { AnswerContextService } from "../src/services/answer-context.service.js";

describe("WebSocket event validation", () => {
  it("accepts SESSION_START payloads", () => {
    const parsed = ClientMessageSchema.safeParse({
      type: ClientEvent.SESSION_START,
      payload: {
        audio: {
          sampleRate: 48000,
          channels: 1,
          encoding: "linear16",
          source: "microphone",
        },
        answerMode: "concise",
      },
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects invalid answer modes", () => {
    const parsed = ClientMessageSchema.safeParse({
      type: ClientEvent.ANSWER_MODE_UPDATE,
      payload: { mode: "essay" },
    });
    expect(parsed.success).toBe(false);
  });

  it("validates CONTEXT_UPDATE size shape", () => {
    const parsed = ClientMessageSchema.safeParse({
      type: ClientEvent.CONTEXT_UPDATE,
      payload: {
        resume: "x".repeat(100),
        jobDescription: "y".repeat(100),
      },
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts OVERLAY_SUBSCRIBE", () => {
    const parsed = ClientMessageSchema.safeParse({
      type: ClientEvent.OVERLAY_SUBSCRIBE,
      payload: {},
    });
    expect(parsed.success).toBe(true);
  });
});

describe("session cleanup / memory", () => {
  it("stores every Q&A pair and limits only LLM context", () => {
    const ctx = new AnswerContextService();
    ctx.setContext({
      resume: "resume",
      jobDescription: "jd",
      candidateSummary: "",
    });

    for (let i = 0; i < 15; i++) {
      ctx.addExchange({
        questionId: String(i),
        question: `Q${i}`,
        answer: `A${i}`,
        createdAt: i,
      });
    }

    expect(ctx.getHistory()).toHaveLength(15);
    expect(ctx.getLlmHistory()).toHaveLength(12);
    expect(ctx.getLlmHistory()[0].question).toBe("Q3");

    ctx.clearAll();
    expect(ctx.getHistory()).toHaveLength(0);
    expect(ctx.getContext().resume).toBe("");
  });
});
