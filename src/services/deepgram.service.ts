import { DeepgramClient } from "@deepgram/sdk";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";
import type { AudioConfig } from "../types/events.js";

export interface TranscriptResult {
  text: string;
  isFinal: boolean;
  speechFinal: boolean;
  /** Deepgram utterance / speech end signal when available */
  utteranceEnd: boolean;
}

export type TranscriptHandler = (result: TranscriptResult) => void;
export type DeepgramErrorHandler = (error: Error) => void;

/**
 * Thin wrapper around Deepgram Listen v1 live WebSocket.
 * Audio must be linear16 PCM; sampleRate must match the capture AudioContext.
 */
export class DeepgramLiveService {
  private connection: Awaited<
    ReturnType<DeepgramClient["listen"]["v1"]["connect"]>
  > | null = null;
  private readonly client: DeepgramClient;
  private opened = false;
  private closed = false;

  constructor(
    private readonly onTranscript: TranscriptHandler,
    private readonly onError: DeepgramErrorHandler,
  ) {
    if (!env.DEEPGRAM_API_KEY?.trim()) {
      throw new Error("DEEPGRAM_API_KEY is missing");
    }
    this.client = new DeepgramClient({ apiKey: env.DEEPGRAM_API_KEY });
  }

  async connect(audio: AudioConfig): Promise<void> {
    if (this.connection) {
      throw new Error("Deepgram connection already exists for this session");
    }

    const sampleRate = audio.sampleRate;
    const channels = audio.channels ?? 1;

    // Interview vocabulary boost (Nova-3 keyterm prompting)
    const keyterms = [
      "Python",
      "FastAPI",
      "Flask",
      "Django",
      "JavaScript",
      "JS",
      "TypeScript",
      "TS",
      "React",
      "Node.js",
      "SQL",
      "NoSQL",
      "PostgreSQL",
      "MongoDB",
      "Docker",
      "Kubernetes",
      "AWS",
      "API",
      "REST",
      "GraphQL",
      "microservices",
      "asynchronous",
      "concurrency",
      "STAR method",
      "system design",
    ];

    // Boolean-like options must be strings in Deepgram JS SDK v5
    const connection = await this.client.listen.v1.connect({
      model: "nova-3",
      language: "en-US",
      encoding: "linear16",
      sample_rate: String(sampleRate),
      channels: String(channels),
      interim_results: "true",
      punctuate: "true",
      smart_format: "true",
      // Slightly longer endpointing helps meeting audio with short pauses
      endpointing: "500",
      utterance_end_ms: "1200",
      vad_events: "true",
      filler_words: "false",
      // Repeated keyterm query params improve recognition of tech terms
      keyterm: keyterms,
    } as Parameters<DeepgramClient["listen"]["v1"]["connect"]>[0]);

    this.connection = connection;

    connection.on("open", () => {
      this.opened = true;
      logger.info("Deepgram live connection open", { sampleRate, channels });
    });

    connection.on("message", (data: unknown) => {
      this.handleMessage(data);
    });

    connection.on("error", (err: unknown) => {
      const error =
        err instanceof Error ? err : new Error(typeof err === "string" ? err : "Deepgram error");
      logger.error("Deepgram connection error", { message: error.message });
      this.onError(error);
    });

    connection.on("close", () => {
      this.opened = false;
      logger.info("Deepgram live connection closed");
    });

    connection.connect();
    await connection.waitForOpen();
    this.opened = true;
  }

  private handleMessage(data: unknown): void {
    if (!data || typeof data !== "object") return;
    const msg = data as Record<string, unknown>;

    if (msg.type === "UtteranceEnd") {
      this.onTranscript({
        text: "",
        isFinal: true,
        speechFinal: true,
        utteranceEnd: true,
      });
      return;
    }

    if (msg.type !== "Results") return;

    const channel = msg.channel as
      | { alternatives?: Array<{ transcript?: string }> }
      | undefined;
    const text = channel?.alternatives?.[0]?.transcript?.trim() ?? "";
    const isFinal = Boolean(msg.is_final);
    const speechFinal = Boolean(msg.speech_final);

    // Empty interim/final without utterance-end can be ignored
    if (!text && !speechFinal) return;

    this.onTranscript({
      text,
      isFinal,
      speechFinal,
      utteranceEnd: false,
    });
  }

  sendAudio(chunk: Buffer): void {
    if (!this.connection || !this.opened || this.closed) return;
    try {
      // SDK accepts ArrayBufferView — use Uint8Array view over the Buffer
      this.connection.sendMedia(
        new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn("Failed to send audio to Deepgram", { message });
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const conn = this.connection;
    this.connection = null;
    this.opened = false;
    if (!conn) return;
    try {
      conn.close();
    } catch (err) {
      logger.warn("Error closing Deepgram connection", {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  get isOpen(): boolean {
    return this.opened && !this.closed;
  }
}
