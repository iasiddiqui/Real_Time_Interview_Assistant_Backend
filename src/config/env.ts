import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load backend/.env only (no root monorepo env)
loadDotenv({ path: path.resolve(__dirname, "../../.env"), override: true });

const envSchema = z.object({
  DEEPGRAM_API_KEY: z.string().min(1, "DEEPGRAM_API_KEY is required"),
  GROQ_API_KEY: z.string().min(1, "GROQ_API_KEY is required"),
  GROQ_MODEL: z.string().min(1, "GROQ_MODEL is required"),
  FRONTEND_URL: z
    .string()
    .min(1, "FRONTEND_URL is required")
    .transform((v) => v.trim().replace(/\/$/, "")),
  BACKEND_PORT: z.coerce.number().int().positive({
    message: "BACKEND_PORT is required",
  }),
  NODE_ENV: z.enum(["development", "production", "test"], {
    required_error: "NODE_ENV is required",
  }),
  /** Neon / Postgres — optional; chats/profiles persist when set */
  DATABASE_URL: z.string().optional().default(""),
  AUTH_SECRET: z.string().min(16, "AUTH_SECRET is required (min 16 characters)"),
});

export type AppEnv = z.infer<typeof envSchema>;

/** Render/dashboard env values often include trailing newlines — strip before validate. */
function trimmedProcessEnv(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    out[key] = typeof value === "string" ? value.trim() : value;
  }
  return out;
}

function parseEnv(): AppEnv {
  const parsed = envSchema.safeParse(trimmedProcessEnv());
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}

export const env = parseEnv();

export function assertProviderKeysForSession(): { deepgram: boolean; groq: boolean } {
  return {
    deepgram: Boolean(env.DEEPGRAM_API_KEY?.trim()),
    groq: Boolean(env.GROQ_API_KEY?.trim()),
  };
}

export function getMissingProviderMessages(): string[] {
  const messages: string[] = [];
  if (!env.DEEPGRAM_API_KEY?.trim()) {
    messages.push(
      "DEEPGRAM_API_KEY is missing. Transcription will fail until you set it in backend/.env",
    );
  }
  if (!env.GROQ_API_KEY?.trim()) {
    messages.push(
      "GROQ_API_KEY is missing. Answer generation will fail until you set it in backend/.env",
    );
  }
  return messages;
}
