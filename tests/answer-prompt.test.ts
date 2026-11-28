import { describe, expect, it } from "vitest";
import {
  buildAnswerUserPrompt,
  isRepeatRequest,
} from "../src/prompts/answer.prompt.js";
import { previewAnswerPrompt } from "../src/services/llm.service.js";

describe("answer prompt construction", () => {
  it("includes resume and job description", () => {
    const prompt = buildAnswerUserPrompt({
      question: "Why do you want to join our company?",
      resume: "Built APIs with FastAPI at Acme.",
      jobDescription: "Looking for backend engineers with Python.",
      candidateSummary: "Backend engineer",
      mode: "concise",
      history: [],
    });

    expect(prompt).toContain("Built APIs with FastAPI at Acme.");
    expect(prompt).toContain("Looking for backend engineers with Python.");
    expect(prompt).toContain("Why do you want to join our company?");
  });

  it("changes behavior by answer mode", () => {
    const base = {
      question: "Describe a challenging project.",
      resume: "Led migration to microservices.",
      jobDescription: "Senior backend role",
      mode: "concise" as const,
      history: [],
    };

    const concise = previewAnswerPrompt(base);
    const detailed = previewAnswerPrompt({ ...base, mode: "detailed" });
    const star = previewAnswerPrompt({ ...base, mode: "star" });

    expect(concise).toMatch(/CONCISE/);
    expect(detailed).toMatch(/DETAILED/);
    expect(star).toMatch(/STAR/);
    expect(star).not.toEqual(concise);
  });

  it("includes recent history for follow-ups", () => {
    const prompt = buildAnswerUserPrompt({
      question: "What are its advantages over Flask?",
      resume: "Python backend experience",
      jobDescription: "API role",
      mode: "concise",
      history: [
        {
          questionId: "1",
          question: "What is FastAPI?",
          answer: "FastAPI is a modern Python web framework.",
          createdAt: Date.now(),
        },
      ],
    });

    expect(prompt).toContain("What is FastAPI?");
    expect(prompt).toContain("FastAPI is a modern Python web framework.");
  });

  it("detects repeat-only interviewer phrases", () => {
    expect(isRepeatRequest("Could you please repeat again?")).toBe(true);
    expect(isRepeatRequest("What is FastAPI in Python?")).toBe(false);
  });
});
