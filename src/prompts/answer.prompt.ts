import type { AnswerMode } from "../types/events.js";
import type { QaPair } from "../websocket/websocket.types.js";

export interface AnswerPromptInput {
  question: string;
  resume: string;
  jobDescription: string;
  candidateSummary?: string;
  mode: AnswerMode;
  history: QaPair[];
  /** What the candidate already said aloud on their mic (do not contradict) */
  candidateSpoken?: Array<{ text: string; at: number }>;
  /** Interviewer asked to repeat the previous answer */
  isRepeatRequest?: boolean;
}

function modeInstructions(mode: AnswerMode): string {
  switch (mode) {
    case "concise":
      return `Answer mode: CONCISE.
- For greetings/small talk: 1 short friendly sentence is enough.
- For real questions: target 45-70 words, 2-4 short sentences.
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
  if (!history.length) return "None yet — this is the first turn.";
  const pairs = history.slice(-12);
  return pairs
    .map((item, index) => {
      const isLatest = index === pairs.length - 1;
      // Keep more of recent answers so follow-ups stay accurate
      const maxAnswer = isLatest ? 1500 : index >= pairs.length - 3 ? 1000 : 600;
      const answer =
        item.answer.length > maxAnswer
          ? `${item.answer.slice(0, maxAnswer)}…`
          : item.answer;
      const tag = isLatest ? " (LATEST — use this for follow-ups)" : "";
      return `${index + 1}.${tag}\n   Q: ${item.question}\n   A: ${answer}`;
    })
    .join("\n");
}

function formatCandidateSpoken(
  lines: Array<{ text: string; at: number }> | undefined,
): string {
  if (!lines?.length) return "None captured yet.";
  return lines
    .slice(-12)
    .map((item, index) => `${index + 1}. ${item.text}`)
    .join("\n");
}

function looksLikeFollowUp(question: string): boolean {
  const q = question.toLowerCase().replace(/[?.!,…]+$/g, "").trim();
  if (!q) return false;
  if (
    /^(why|how|what about|and|also|same|more|continue|go on|example|examples)\b/.test(
      q,
    )
  ) {
    return true;
  }
  if (
    /\b(that|this|it|those|these|them|earlier|previous|same|above)\b/.test(q) &&
    q.split(/\s+/).length <= 12
  ) {
    return true;
  }
  return false;
}

export function buildAnswerUserPrompt(input: AnswerPromptInput): string {
  const summary = input.candidateSummary?.trim() || "Not provided.";
  const resume = input.resume.trim() || "Not provided.";
  const jd = input.jobDescription.trim() || "Not provided.";
  const last = input.history[input.history.length - 1];
  const followUp =
    Boolean(last) &&
    (input.isRepeatRequest || looksLikeFollowUp(input.question));

  const repeatBlock = input.isRepeatRequest
    ? `
The interviewer asked you to REPEAT. Re-answer the previous question from history more clearly. Do not say only "please repeat". Give the full improved answer again.
`
    : "";

  const followUpBlock =
    followUp && last
      ? `
This looks like a FOLLOW-UP. Stay on the same topic as the LATEST Q&A below.
Latest question was: ${last.question}
Your latest answer was: ${last.answer.slice(0, 1200)}
Continue from that — do not switch topics or contradict it.
`
      : `
Use Recent Q&A as memory. If this relates to something already answered, stay consistent and build on it.
`;

  return `${modeInstructions(input.mode)}
${repeatBlock}${followUpBlock}
Answer anything they said: greetings, chat, or interview questions. Match their language when possible.
If the text is unintelligible, say you did not catch it and ask them to repeat.

Candidate summary:
${summary}

Resume / experience context:
${resume}

Job description:
${jd}

Recent AI-suggested Q&A memory (oldest → newest). Follow-ups refer to these answers:
${formatHistory(input.history)}

What the CANDIDATE already said out loud (from their microphone — ground truth). Prefer consistency with this over inventing new stories:
${formatCandidateSpoken(input.candidateSpoken)}

Current interviewer spoken line:
${input.question}

Write the suggested spoken reply for THIS line only. Complete sentences. No fragments. Stay consistent with Q&A memory and what the candidate already said aloud.`;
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
