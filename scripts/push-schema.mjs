import pg from "pg";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname, "..", ".env");
const url = fs
  .readFileSync(envPath, "utf8")
  .match(/DATABASE_URL=(.+)/)[1]
  .trim();

const client = new pg.Client({
  connectionString: url,
  ssl: { rejectUnauthorized: false },
});

async function columnExists(table, column) {
  const res = await client.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column],
  );
  return res.rowCount > 0;
}

await client.connect();

await client.query(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT,
  password_hash TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS session_chats (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  question_id TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_contexts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'My profile',
  resume TEXT NOT NULL DEFAULT '',
  job_description TEXT NOT NULL DEFAULT '',
  candidate_summary TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS users_created_at_idx ON users (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_session_created ON session_chats (session_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_chat_user_updated ON session_chats (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_updated ON session_chats (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_session_question ON session_chats (session_id, question_id);
CREATE INDEX IF NOT EXISTS idx_context_user_updated ON user_contexts (user_id, updated_at DESC);
`);

if (!(await columnExists("users", "password_hash"))) {
  await client.query(
    `ALTER TABLE users ADD COLUMN password_hash TEXT NOT NULL DEFAULT ''`,
  );
  console.log("Added users.password_hash");
}

// Ensure email is NOT NULL for auth accounts
await client.query(`
UPDATE users SET email = 'unknown-' || id || '@local.invalid' WHERE email IS NULL OR email = '';
`);
await client.query(`
DO $$ BEGIN
  ALTER TABLE users ALTER COLUMN email SET NOT NULL;
EXCEPTION WHEN others THEN NULL;
END $$;
`);

const tables = await client.query(
  `SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1`,
);
const indexes = await client.query(
  `SELECT indexname FROM pg_indexes
   WHERE schemaname='public'
     AND tablename IN ('users','session_chats','user_contexts')
   ORDER BY 1`,
);

console.log("tables:", tables.rows.map((r) => r.tablename).join(", "));
console.log("indexes:", indexes.rows.map((r) => r.indexname).join(", "));
await client.end();
console.log("Schema applied.");
