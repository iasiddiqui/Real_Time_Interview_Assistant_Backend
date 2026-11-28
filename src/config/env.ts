import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load backend/.env only (no root monorepo env)
loadDotenv({ path: path.resolve(__dirname, "../../.env"), override: true });

const envSchema = z.object({
  DEEPGRAM_API_KEY: z.string().optional().default(""),
  GROQ_API_KEY: z.string().optional().default(""),
  GROQ_MODEL: z.string().default("qwen/qwen3.8-27b"),
  FRONTEND_URL: z
    .string()
    .default("http://localhost:3000")
    .transform((v) => v.trim().replace(/\/$/, "")),
  BACKEND_PORT: z.coerce.number().int().positive().default(4000),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  /** Neon / Postgres connection string — optional; chats persist when set */
  DATABASE_URL: z.string().optional().default(""),
  /** JWT signing secret — required in production */
  AUTH_SECRET: z.string().min(16).optional().default(""),
});

export type AppEnv = z.infer<typeof envSchema>;

function parseEnv(): AppEnv {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}

const parsedEnv = parseEnv();

if (!parsedEnv.AUTH_SECRET.trim()) {
  if (parsedEnv.NODE_ENV === "production") {
    throw new Error(
      "AUTH_SECRET is required in production (min 16 characters).",
    );
  }
  // Deterministic local-only fallback so login works without extra setup
  (parsedEnv as { AUTH_SECRET: string }).AUTH_SECRET =
    "dev-only-auth-secret-change-me";
}

export const env = parsedEnv;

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
