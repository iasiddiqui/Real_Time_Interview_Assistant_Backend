# Backend

Express + WebSocket server for the interview assistant POC. Handles audio streaming, Deepgram STT, question detection, Groq answers, and (optional) Postgres for accounts / saved chats.

## Setup

1. Node 20+ recommended.
2. Create a `.env` file in this folder with:

```
DEEPGRAM_API_KEY=
GROQ_API_KEY=
GROQ_MODEL=qwen/qwen3.8-27b
FRONTEND_URL=http://localhost:3000
BACKEND_PORT=4000
NODE_ENV=development
DATABASE_URL=
AUTH_SECRET=change-me-to-a-long-random-string
```

Fill in Deepgram + Groq keys. `DATABASE_URL` is optional (Neon/Postgres); without it, chat/profile save is off. `AUTH_SECRET` should be a long random string.

3. Install and run:

```bash
npm install
npx prisma generate
npm run db:push   # only if DATABASE_URL is set
npm run dev
```

Server: `http://localhost:4000`  
WebSocket: `ws://localhost:4000/ws`

Useful scripts: `npm run typecheck`, `npm test`, `npm run build` / `npm start`.

## How the data flows

```
Browser PCM (WS binary)
  → Deepgram live STT
  → interim/final transcripts back to UI
  → question detector (pause + heuristics)
  → Groq stream (token → UI)
  → optional save of Q&A under logged-in user
```

Control messages (start/stop, context, answer mode) are JSON on the same socket. Audio is binary frames.

## Why these choices

**Deepgram** — real streaming, interim results, simple Node SDK. Good enough for a POC without babysitting a local Whisper process.

**Groq** — fast time-to-first-token, which matters more here than picking the “best” model. Default model is set via `GROQ_MODEL`.

**Question detection** — no extra LLM round-trip before answering. After a final transcript, we wait for a short silence, then heuristics (question marks, WH-words, interview phrases, ignore fillers). It’s imperfect on soft questions and noisy Meet audio, but it keeps latency down. An LLM classifier would be the next upgrade if false triggers become the main pain.

**WebSocket** — one connection for audio + events. Client reconnects with backoff; server has a simple per-connection rate limit.

**Auth / DB** — not required by the original brief, but added so sessions and resume/JD profiles can stick across refreshes. If you only want the core loop, leave `DATABASE_URL` empty and you’ll still get STT + answers (login will fail without DB).

## Latency note

Target is under ~3s from end-of-question to first answer token. Most of that is STT finalization + our debounce + LLM first token. If you’re over, check network to Deepgram/Groq, shorten debounce in the detector, or use a faster Groq model. Metrics are pushed to the UI when a turn completes.

## Known limitations

- Tab/system audio depends on the browser share picker; Electron/Meet quirks exist.
- Detector can fire on incomplete phrases or miss soft questions.
- Answers can still invent details if the resume/JD is thin — prompts try to stop that, not perfect.
- Overlay / “hidden mode” is local-dev oriented, not a hosted SaaS story.
- Free-tier API limits will bite under load.

## What I’d do with another week

Tighten detection confidence (maybe a cheap classifier on finals only), harden auth for real deploy, usage quotas so keys don’t get burned, and proper Prisma migrations instead of the push script. Docker compose for one-command local run would be nice too.

---

© 2026 Interview Assistant. Created by Ishan. All rights reserved.
