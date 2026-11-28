import { describe, expect, it } from "vitest";
import {
  classifyQuestion,
  QuestionDetectorService,
  similarity,
} from "../src/services/question-detector.service.js";

describe("classifyQuestion", () => {
  it("detects ordinary interview questions", () => {
    const q = classifyQuestion("What is Python?");
    expect(q).not.toBeNull();
    expect(q!.question.toLowerCase()).toContain("python");
  });

  it("detects instruction-style questions without question marks", () => {
    const q = classifyQuestion("Explain FastAPI.");
    expect(q).not.toBeNull();
    expect(q!.reason).toMatch(/instruction/);
  });

  it("detects tell-me style prompts", () => {
    const q = classifyQuestion("Tell me about yourself");
    expect(q).not.toBeNull();
  });

  it("ignores bare greetings but answers real spoken questions", () => {
    expect(classifyQuestion("Hello.")).toBeNull();
    expect(classifyQuestion("Hello?")).toBeNull();
    expect(classifyQuestion("Thank you")).toBeNull();
    expect(classifyQuestion("Okay")).toBeNull();
    // Short but real questions should still fire (demo / Meet speech)
    expect(classifyQuestion("How are you?")).not.toBeNull();
    expect(classifyQuestion("What is Java?")).not.toBeNull();
  });

  it("ignores incomplete transcripts", () => {
    expect(classifyQuestion("What is")).toBeNull();
    expect(classifyQuestion("Explain the")).toBeNull();
  });

  it("ignores weak polite fragments that caused false answers", () => {
    expect(classifyQuestion("Could you please?")).toBeNull();
    expect(classifyQuestion("Could you please")).toBeNull();
    expect(classifyQuestion("Could you please... Your artist item?")).toBeNull();
  });

  it("still accepts complete polite interview requests", () => {
    const q = classifyQuestion("Could you please explain FastAPI?");
    expect(q).not.toBeNull();
  });

  it("supports follow-up style questions", () => {
    const q = classifyQuestion("What are its advantages over Flask?");
    expect(q).not.toBeNull();
  });

  it("detects What is Python even when preceded by Hi", () => {
    const q = classifyQuestion("Hi. What is Python?");
    expect(q).not.toBeNull();
    expect(q!.question.toLowerCase()).toContain("python");
  });

  it("strips could-you-please filler before FastAPI questions", () => {
    const q = classifyQuestion(
      "So could you please, what is FastAPI in Python?",
    );
    expect(q).not.toBeNull();
    expect(q!.question.toLowerCase()).toMatch(/fastapi/);
  });

  it("detects follow-ups that start with Okay/So fillers", () => {
    const q = classifyQuestion("Okay. So should we use JavaScript in React?");
    expect(q).not.toBeNull();
    expect(q!.question.toLowerCase()).toMatch(/javascript|react/);
  });

  it("answers whatever meaningful question was heard", () => {
    expect(classifyQuestion("What is JavaScript?")).not.toBeNull();
    expect(classifyQuestion("Okay. So should we use JavaScript in React?")).not.toBeNull();
    expect(classifyQuestion("Can you walk me through your last project?")).not.toBeNull();
    expect(classifyQuestion("Tell me about yourself")).not.toBeNull();
  });

  it("detects SQL knowledge questions after a lead-in sentence", () => {
    const q = classifyQuestion(
      "Just let me go through the SQL. Have you knowledge about the SQL?",
    );
    expect(q).not.toBeNull();
    expect(q!.question.toLowerCase()).toMatch(/sql/);
  });
});

describe("QuestionDetectorService", () => {
  it("suppresses duplicate questions", () => {
    const detector = new QuestionDetectorService({ debounceMs: 0 });
    const first = detector.ingest({
      text: "What is the difference between SQL and NoSQL?",
      isFinal: true,
      speechFinal: true,
      utteranceEnd: false,
      now: 1000,
    });
    expect(first).not.toBeNull();

    const second = detector.ingest({
      text: "What is the difference between SQL and NoSQL?",
      isFinal: true,
      speechFinal: true,
      utteranceEnd: false,
      now: 2000,
    });
    expect(second).toBeNull();
  });

  it("does not emit on interim-only fragments", () => {
    const detector = new QuestionDetectorService({ debounceMs: 0 });
    const result = detector.ingest({
      text: "What is asynchron",
      isFinal: false,
      speechFinal: false,
      utteranceEnd: false,
    });
    expect(result).toBeNull();
  });

  it("can commit from is_final fallback when speech_final never arrives", () => {
    const detector = new QuestionDetectorService({
      debounceMs: 0,
      finalFallbackMs: 0,
    });
    const result = detector.ingest({
      text: "What is Python?",
      isFinal: true,
      speechFinal: false,
      utteranceEnd: false,
      now: 1,
    });
    expect(result).not.toBeNull();
    expect(result!.question.toLowerCase()).toContain("python");
  });

  it("detects after a prior Hi greeting in the same session buffer", () => {
    const detector = new QuestionDetectorService({
      debounceMs: 0,
      finalFallbackMs: 0,
    });
    expect(
      detector.ingest({
        text: "Hi.",
        isFinal: true,
        speechFinal: false,
        utteranceEnd: false,
        now: 1,
      }),
    ).toBeNull();

    const result = detector.ingest({
      text: "What is Python?",
      isFinal: true,
      speechFinal: false,
      utteranceEnd: false,
      now: 2,
    });
    expect(result).not.toBeNull();
    expect(result!.question.toLowerCase()).toContain("python");
  });

  it("detects informal spoken questions", () => {
    expect(classifyQuestion("What you done?")).not.toBeNull();
  });

  it("commits after utterance end with accumulated finals", () => {
    const detector = new QuestionDetectorService({ debounceMs: 0 });
    const result = detector.ingest({
      text: "How does asynchronous programming work",
      isFinal: true,
      speechFinal: true,
      utteranceEnd: true,
      now: 2,
    });
    expect(result).not.toBeNull();
    expect(result!.question.toLowerCase()).toContain("asynchronous");
  });
});

describe("similarity", () => {
  it("scores identical strings highly", () => {
    expect(similarity("hello world", "hello world")).toBe(1);
  });
});
