import type { AnswerMode } from "../types/events.js";
import type { QaPair } from "../websocket/websocket.types.js";

export interface AnswerPromptInput {
  question: string;
  resume: string;
  jobDescription: string;
  candidateSummary?: string;
  mode: AnswerMode;
  history: QaPair[];
  /** Interviewer asked to repeat the previous answer */
  isRepeatRequest?: boolean;
}

function modeInstructions(mode: AnswerMode): string {
  switch (mode) {
    case "concise":
      return `Answer mode: CONCISE.
- Target 45-70 words.
- Prefer 2-4 short sentences.
- No bullet lists unless essential.
- Lead with the direct answer immediately.`;
    case "detailed":
      return `Answer mode: DETAILED.
- Target 90-140 words.
- Cover definition/approach, a concrete example from the resume when available, and a brief closing point tied to the job.
- You may use up to 4 short bullets if clearer.`;
    case "star":
      return `Answer mode: STAR.
- Structure the answer as Situation, Task, Action, Result.
- Keep each section to one short sentence when possible.
- Use only experiences present in the resume/summary.
- If no personal story fits, give a brief technical answer and note that a STAR story is not available from the provided context.`;
    default:
      return `Answer mode: CONCISE.`;
  }
}

function formatHistory(history: QaPair[]): string {
  if (!history.length) return "None.";
  return history
    .slice(-5)
    .map(
      (item, index) =>
        `${index + 1}. Q: ${item.question}\n   A: ${item.answer.slice(0, 500)}`,
    )
    .join("\n");
}

export function buildAnswerUserPrompt(input: AnswerPromptInput): string {
  const summary = input.candidateSummary?.trim() || "Not provided.";
  const resume = input.resume.trim() || "Not provided.";
  const jd = input.jobDescription.trim() || "Not provided.";
  const repeatBlock = input.isRepeatRequest
    ? `
The interviewer asked you to REPEAT. Re-answer the previous technical question from history more clearly. Do not say only "please repeat". Give the full improved answer again.
`
    : "";

  return `${modeInstructions(input.mode)}
${repeatBlock}
Candidate summary:
${summary}

Resume / experience context:
${resume}

Job description:
${jd}

Recent interview Q&A (for follow-ups and repeats):
${formatHistory(input.history)}

Current interviewer question:
${input.question}

Write the suggested spoken answer for THIS question only, in clear fluent English.`;
}

/** Soft politeness / "say again" with no technical content */
export function isRepeatRequest(question: string): boolean {
  const q = question
    .toLowerCase()
    .replace(/[?.!,…]+$/g, "")
    .trim();
  if (!q) return false;
  if (
    /^(can|could|would|will)\s+you(\s+please)?\s+(repeat|say)\b/.test(q) ||
    /^(please\s+)?(repeat|say)\s+(that|it|again|the question|your answer)\b/.test(
      q,
    ) ||
    /^(one more time|again please|sorry\s+what|pardon)\b/.test(q) ||
    /repeat again/.test(q)
  ) {
    // If it also contains a real topic, treat as normal question
    if (
      /\b(what|why|how|when|where|who|explain|fastapi|python|sql|react|java|api|database)\b/.test(
        q,
      )
    ) {
      return false;
    }
    return true;
  }
  return false;
}
