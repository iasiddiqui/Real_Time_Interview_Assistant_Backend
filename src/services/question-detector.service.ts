export interface QuestionDetectorConfig {
  /** Pause after speech-final / utterance-end before committing (ms) */
  debounceMs: number;
  /** Fallback if Deepgram never sends speech_final / UtteranceEnd */
  finalFallbackMs: number;
  minChars: number;
  minWords: number;
  duplicateSimilarity: number;
  duplicateWindowMs: number;
}

export interface DetectionInput {
  text: string;
  isFinal: boolean;
  speechFinal: boolean;
  utteranceEnd: boolean;
  now?: number;
}

export interface DetectedQuestion {
  question: string;
  confidence: number;
  reason: string;
}

const DEFAULT_CONFIG: QuestionDetectorConfig = {
  // Wait longer so "What is Java?" is not committed while the speaker continues
  debounceMs: 1100,
  finalFallbackMs: 1800,
  minChars: 12,
  minWords: 3,
  // Only suppress near-echoes of the same utterance (not re-asks minutes later)
  duplicateSimilarity: 0.92,
  duplicateWindowMs: 8_000,
};

const SMALL_TALK = new Set([
  "hello",
  "hi",
  "hey",
  "thanks",
  "thank you",
  "thank you so much",
  "okay",
  "ok",
  "alright",
  "all right",
  "sure",
  "yes",
  "no",
  "yeah",
  "yep",
  "nope",
  "hmm",
  "uh",
  "um",
  "good morning",
  "good afternoon",
  "good evening",
  "nice to meet you",
  "how are you",
  "how are you doing",
  "are you ready",
  "are you comfortable",
  "let us begin",
  "lets begin",
  "let's begin",
  "shall we start",
  "we can start",
  "please continue",
  "go ahead",
  "got it",
  "i see",
  "makes sense",
  "great",
  "perfect",
  "cool",
]);

const STRONG_STARTERS =
  /^(what|why|how|when|where|who|whom|which|tell|explain|describe|walk|give|share|compare|discuss|talk|define|outline|summarize|introduce)\b/i;

const SOFT_MODAL_STARTERS =
  /^(can|could|would|should|do|does|did|is|are|was|were|have|has|had)\b/i;

const INSTRUCTION_VERBS =
  /\b(explain|describe|tell me|walk me through|talk about|give me|share|compare|discuss|define|outline|summarize|introduce yourself|introduce)\b/i;

const CONTENT_ACTION =
  /\b(explain|describe|tell|walk|talk|give|share|compare|discuss|define|outline|summarize|introduce|show|demonstrate|implement|design|build|write|solve|difference|advantages?|disadvantages?|experience|yourself|background|project|python|fastapi|flask|sql|nosql|javascript|typescript|react|node|api|async|asynchronous|database|system|architecture)\b/i;

const FOLLOW_UP =
  /\b(that|this|it|them|those|these|again|earlier|previous|same|more about|go deeper|expand|elaborate|advantages|disadvantages|pros|cons|example|trade-?offs?)\b/i;

/** “Have you knowledge about SQL?” / “Do you know React?” */
const KNOWLEDGE_ASK =
  /\b((do|did|have|has|had|are|were)\s+you\s+(know|knowledge|familiar|experience|worked|used|use)|know\s+about|familiar\s+with|experience\s+with|have\s+you\s+knowledge)\b/i;

const EMPTY_POLITE =
  /^(could|can|would|will)\s+you(\s+please)?\??$/i;

const CASUAL_MEETING =
  /^(you want|do you want|can you hear|can you see|are you there|is this working|testing|test test)\b/i;

/**
 * Hybrid interview-question detector.
 */
export class QuestionDetectorService {
  private readonly config: QuestionDetectorConfig;
  private buffer = "";
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastEmitted: Array<{ normalized: string; at: number }> = [];
  private speechEndedAt: number | null = null;
  private commitListener: ((q: DetectedQuestion) => void) | null = null;

  constructor(config: Partial<QuestionDetectorConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  getSpeechEndedAt(): number | null {
    return this.speechEndedAt;
  }

  reset(): void {
    this.clearDebounce();
    this.buffer = "";
    this.speechEndedAt = null;
    this.lastEmitted = [];
  }

  ingest(input: DetectionInput): DetectedQuestion | null {
    const now = input.now ?? Date.now();

    if (input.utteranceEnd && !input.text) {
      this.speechEndedAt = now;
      return this.scheduleCommit(now, this.config.debounceMs);
    }

    const text = input.text.trim();
    if (!text) return null;

    if (input.isFinal) {
      this.buffer = joinUtterance(this.buffer, text);
    }

    if (input.speechFinal || input.utteranceEnd) {
      this.speechEndedAt = now;
      return this.scheduleCommit(now, this.config.debounceMs);
    }

    if (input.isFinal) {
      this.speechEndedAt = this.speechEndedAt ?? now;
      return this.scheduleCommit(now, this.config.finalFallbackMs);
    }

    return null;
  }

  flush(now = Date.now()): DetectedQuestion | null {
    this.clearDebounce();
    return this.evaluateBuffer(now);
  }

  onCommit(listener: (q: DetectedQuestion) => void): void {
    this.commitListener = listener;
  }

  private scheduleCommit(now: number, delayMs = this.config.debounceMs): DetectedQuestion | null {
    this.clearDebounce();

    // If the buffer has a statement but not yet a "?", wait longer — interviewer
    // often says "Let's talk SQL." then "Have you knowledge about SQL?"
    const buf = this.buffer.trim();
    let wait = delayMs;
    if (
      delayMs > 0 &&
      buf &&
      !/[?]\s*$/.test(buf) &&
      !INSTRUCTION_VERBS.test(buf) &&
      !KNOWLEDGE_ASK.test(buf) &&
      !STRONG_STARTERS.test(buf)
    ) {
      wait = Math.max(delayMs, this.config.finalFallbackMs + 700);
    }

    if (wait <= 0) {
      return this.evaluateBuffer(now);
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.evaluateBuffer(Date.now());
    }, wait);

    return null;
  }

  private evaluateBuffer(now: number): DetectedQuestion | null {
    const candidate = normalizeWhitespace(this.buffer);
    if (!candidate) return null;

    const decision = classifyQuestion(candidate, this.config);
    if (!decision) {
      // Drop greetings / noise so they cannot poison the next question
      if (isDisposableNoise(candidate) || !looksIncomplete(candidate)) {
        this.buffer = "";
      }
      return null;
    }

    const normalized = normalizeForCompare(decision.question);
    this.pruneDuplicates(now);
    // Exact/near duplicates ignored — but a longer refinement ("What is Java?" →
    // "What is Java in programming language?") must still fire
    if (this.isDuplicate(normalized, now) && !this.isLongerRefinement(normalized)) {
      this.buffer = "";
      return null;
    }

    this.lastEmitted.push({ normalized, at: now });
    this.buffer = "";

    const detected: DetectedQuestion = {
      question: decision.question,
      confidence: decision.confidence,
      reason: decision.reason,
    };

    this.commitListener?.(detected);
    return detected;
  }

  private clearDebounce(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private pruneDuplicates(now: number): void {
    this.lastEmitted = this.lastEmitted.filter(
      (item) => now - item.at <= this.config.duplicateWindowMs,
    );
  }

  private isDuplicate(normalized: string, now: number): boolean {
    return this.lastEmitted.some((item) => {
      if (now - item.at > this.config.duplicateWindowMs) return false;
      return similarity(item.normalized, normalized) >= this.config.duplicateSimilarity;
    });
  }

  private isLongerRefinement(normalized: string): boolean {
    return this.lastEmitted.some((item) => {
      if (normalized.length < item.normalized.length + 8) return false;
      return (
        normalized.includes(item.normalized) ||
        similarity(item.normalized, normalized) >= 0.7
      );
    });
  }
}

export function classifyQuestion(
  raw: string,
  config: QuestionDetectorConfig = DEFAULT_CONFIG,
): DetectedQuestion | null {
  // Try full text, then each sentence (handles "Hi. What is Python?")
  const candidates = expandCandidates(raw);
  let best: DetectedQuestion | null = null;

  for (const candidate of candidates) {
    const result = classifySingle(candidate, config);
    if (!result) continue;
    if (!best || result.confidence > best.confidence) {
      best = result;
    }
  }

  return best;
}

function classifySingle(
  raw: string,
  config: QuestionDetectorConfig,
): DetectedQuestion | null {
  const text = normalizeWhitespace(raw);
  if (!text) return null;

  const hasQuestionMark = /\?\s*$/.test(text);
  const lower = text.toLowerCase().replace(/[?.!,…]+$/g, "").trim();
  const words = lower.split(/\s+/).filter(Boolean);

  const instructionEarly = INSTRUCTION_VERBS.test(lower);
  // Clear spoken questions ("How are you?", "What is Java?") need only 2 words
  const minWords =
    hasQuestionMark || instructionEarly
      ? Math.min(2, config.minWords)
      : config.minWords;
  if (text.length < Math.min(6, config.minChars) || words.length < minWords) {
    return null;
  }

  // Drop bare greetings ("Hello", "Hi?") — but answer real asked questions
  if (isBareGreeting(lower, words, hasQuestionMark)) return null;
  if (!hasQuestionMark && SMALL_TALK.has(lower)) return null;
  if (!hasQuestionMark && isPureSmallTalk(lower, words)) return null;
  if (!hasQuestionMark && words.length <= 4 && CASUAL_MEETING.test(lower)) {
    return null;
  }
  if (isWeakPolitePrompt(text)) return null;
  if (looksLikeAsrGarbage(text)) return null;
  // Keep incomplete only for obvious cutoffs without "?"
  if (!hasQuestionMark && looksIncomplete(text)) return null;

  const strongStart = STRONG_STARTERS.test(lower);
  const softModal =
    SOFT_MODAL_STARTERS.test(lower) ||
    /\b(should|can|could|would|do|does|did|is|are)\s+(we|you|i|it|they)\b/i.test(lower);
  const knowledgeAsk = KNOWLEDGE_ASK.test(lower);
  const instruction = instructionEarly;
  const hasContent =
    CONTENT_ACTION.test(lower) ||
    hasTopicNoun(words) ||
    /\b(sql|react|python|javascript|typescript|java|llm|api|node)\b/i.test(lower);
  const followUp = FOLLOW_UP.test(lower) && words.length >= 3;
  const substantial = words.length >= 5 && hasContent;

  let confidence = 0;
  const reasons: string[] = [];

  // Permissive: any clear "?" with 2+ words is a question worth answering
  if (hasQuestionMark && words.length >= 2) {
    confidence = Math.max(confidence, 0.72);
    reasons.push("heard_question");
  }
  if (knowledgeAsk) {
    confidence = Math.max(confidence, 0.75);
    reasons.push("knowledge_ask");
  }
  if (hasQuestionMark) {
    confidence += 0.15;
    reasons.push("question_mark");
  }
  if (strongStart) {
    confidence += 0.35;
    reasons.push("question_starter");
  }
  if (softModal) {
    confidence += 0.3;
    reasons.push("modal_request");
  }
  if (instruction) {
    confidence += 0.35;
    reasons.push("instruction_verb");
  }
  if (followUp) {
    confidence += 0.15;
    reasons.push("follow_up_cue");
  }
  // Imperative / interview prompts without "?": "Explain React briefly"
  if (!hasQuestionMark && (instruction || strongStart) && words.length >= 2) {
    confidence = Math.max(confidence, 0.55);
    reasons.push("spoken_prompt");
  }
  // Longer substantive turns after a pause — still answer (meeting speech often lacks "?")
  if (!hasQuestionMark && substantial && (softModal || followUp || strongStart || instruction)) {
    confidence = Math.max(confidence, 0.5);
    reasons.push("substantive_turn");
  }
  if (words.length >= 5) {
    confidence += 0.05;
  }

  // Low bar: prefer answering over missing interviewer questions
  if (confidence < 0.3) {
    return null;
  }

  return {
    question: ensureTerminalPunctuation(
      text,
      hasQuestionMark || strongStart || softModal || Boolean(instruction),
    ),
    confidence: Math.min(confidence, 0.99),
    reason: reasons.join("+") || "heuristic",
  };
}

/** Split / strip greetings so "Hi. What is Python?" still detects */
function expandCandidates(raw: string): string[] {
  const full = normalizeWhitespace(raw);
  if (!full) return [];

  const parts = full
    .split(/(?<=[.?!])\s+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const stripped = stripLeadingDiscourse(full);
  const out: string[] = [];
  const push = (s: string) => {
    if (s && !out.includes(s)) out.push(s);
  };

  push(full);
  if (stripped && stripped !== full) push(stripped);
  for (const part of parts) {
    push(part);
    const partStripped = stripLeadingDiscourse(part);
    if (partStripped && partStripped !== part) push(partStripped);
  }
  if (parts.length) {
    const last = parts[parts.length - 1];
    push(last);
    push(stripLeadingDiscourse(last));
  }

  return out;
}

/**
 * Remove greetings / filler openers so follow-ups like
 * "Okay. So should we use JavaScript in React?" become detectable.
 */
function stripLeadingDiscourse(text: string): string {
  let current = text.trim();
  // Repeat because speakers stack fillers: "Okay. So, could you please, What is..."
  for (let i = 0; i < 6; i++) {
    const next = current
      .replace(
        /^(hi|hello|hey|okay|ok|alright|all right|thanks|thank you|right|yeah|yes|well|now|then|so|and|but)[.!,?\s]+/i,
        "",
      )
      .replace(/^(so|well|now|then|okay|ok)\s+/i, "")
      .replace(
        /^(could|can|would|will)\s+you(\s+please)?[,.\s]+/i,
        "",
      )
      .replace(/^please[,.\s]+/i, "")
      .trim();
    if (next === current) break;
    current = next;
  }
  return current;
}

function isDisposableNoise(text: string): boolean {
  const lower = text.toLowerCase().replace(/[?.!,…]+$/g, "").trim();
  if (SMALL_TALK.has(lower)) return true;
  if (isPureSmallTalk(lower, lower.split(/\s+/).filter(Boolean))) return true;
  if (isWeakPolitePrompt(text)) return true;
  return false;
}

function isWeakPolitePrompt(text: string): boolean {
  const cleaned = normalizeWhitespace(text).replace(/[.…]+/g, " ").trim();
  if (EMPTY_POLITE.test(cleaned)) return true;
  const lower = cleaned.toLowerCase().replace(/[?.!]+$/g, "").trim();
  if (/^(could|can|would)\s+you\s+please\b/.test(lower)) {
    const after = lower.replace(/^(could|can|would)\s+you\s+please\s*/i, "").trim();
    if (!after || after.split(/\s+/).length < 2) return true;
  }
  return false;
}

function looksLikeAsrGarbage(text: string): boolean {
  if (/\.\.\.|…/.test(text)) return true;
  const words = text.trim().split(/\s+/);
  if (words.length <= 6 && !INSTRUCTION_VERBS.test(text) && !STRONG_STARTERS.test(text)) {
    if (/\byour\s+\w+\s+item\b/i.test(text)) return true;
  }
  return false;
}

function hasTopicNoun(words: string[]): boolean {
  const stop = new Set([
    "a", "an", "the", "you", "your", "me", "my", "please", "could", "can",
    "would", "should", "do", "does", "did", "is", "are", "was", "were",
    "have", "has", "had", "to", "of", "in", "on", "for", "with", "about",
    "and", "or", "what", "why", "how", "when", "where", "who",
  ]);
  return words.some((w) => w.length >= 4 && !stop.has(w));
}

/** Only true when the ENTIRE utterance is small talk — not "Hi. What is Python?" */
function isPureSmallTalk(lower: string, words: string[]): boolean {
  if (SMALL_TALK.has(lower)) return true;
  if (words.length > 4) return false;
  const politeOnly =
    /^(hello|hi|hey|thanks|thank you|okay|ok|alright|good luck|nice talking)([!.]?)$/i;
  return politeOnly.test(lower);
}

/** "Hello" / "Hi?" — not "How are you?" or "What is Python?" */
function isBareGreeting(
  lower: string,
  words: string[],
  hasQuestionMark: boolean,
): boolean {
  if (words.length === 0) return true;
  if (words.length === 1) {
    return /^(hello|hi|hey|thanks|okay|ok|alright|yes|no|yeah|yep|nope|hmm|uh|um|great|perfect|cool)$/i.test(
      lower,
    );
  }
  // Two-word empty greetings even with "?"
  if (
    hasQuestionMark &&
    words.length <= 2 &&
    /^(hello|hi|hey|thanks|thank you|good morning|good afternoon|good evening)$/i.test(
      lower,
    )
  ) {
    return true;
  }
  return false;
}

function looksIncomplete(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (/\.\.\.|…\s*$/.test(trimmed)) return true;

  if (
    /\b(and|or|but|so|because|with|to|for|of|the|a|an|my|your|is|are|was|were|do|does|did|can|could|would|should|please)\s*$/i.test(
      trimmed,
    )
  ) {
    return true;
  }

  const words = trimmed.split(/\s+/);
  if (
    words.length < 3 &&
    !INSTRUCTION_VERBS.test(trimmed) &&
    !STRONG_STARTERS.test(trimmed)
  ) {
    return true;
  }

  if (/^(what|why|how|when|where|who)\s+\w{1,6}\??$/i.test(trimmed) && words.length < 4) {
    if (!CONTENT_ACTION.test(trimmed) && !hasTopicNoun(words.map((w) => w.toLowerCase()))) {
      return true;
    }
  }

  return false;
}

function joinUtterance(prev: string, next: string): string {
  if (!prev) return next;
  if (!next) return prev;

  // New interview question replaces leftover greeting / noise
  if (STRONG_STARTERS.test(next) || INSTRUCTION_VERBS.test(next)) {
    if (isDisposableNoise(prev) || !STRONG_STARTERS.test(prev)) {
      // Keep prev only if it already looks like part of a question
      if (isDisposableNoise(prev) || prev.split(/\s+/).length <= 3) {
        return next;
      }
    }
  }

  if (
    STRONG_STARTERS.test(next) &&
    prev.length > 0 &&
    !STRONG_STARTERS.test(prev) &&
    (isWeakPolitePrompt(prev) || isDisposableNoise(prev))
  ) {
    return next;
  }

  const needsSpace = !/\s$/.test(prev) && !/^[,.;!?]/.test(next);
  return needsSpace ? `${prev} ${next}` : `${prev}${next}`;
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function normalizeForCompare(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function ensureTerminalPunctuation(text: string, asQuestion: boolean): string {
  const cleaned = text.replace(/\s*\.\.\.\s*$/, "").replace(/\s*…\s*$/, "").trim();
  if (/[.?!]$/.test(cleaned)) return cleaned;
  return asQuestion ? `${cleaned}?` : `${cleaned}.`;
}

export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const bg = (s: string): Map<string, number> => {
    const map = new Map<string, number>();
    const padded = ` ${s} `;
    for (let i = 0; i < padded.length - 1; i++) {
      const g = padded.slice(i, i + 2);
      map.set(g, (map.get(g) ?? 0) + 1);
    }
    return map;
  };
  const A = bg(a);
  const B = bg(b);
  let overlap = 0;
  let total = 0;
  for (const [, c] of A) total += c;
  for (const [, c] of B) total += c;
  for (const [g, c] of A) {
    const o = B.get(g);
    if (o) overlap += Math.min(c, o);
  }
  return total === 0 ? 0 : (2 * overlap) / total;
}
