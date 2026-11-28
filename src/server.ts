import http from "node:http";
import { createApp } from "./app.js";
import { env, getMissingProviderMessages } from "./config/env.js";
import { InterviewWebSocketServer } from "./websocket/websocket.server.js";
import { logger } from "./utils/logger.js";
import { ensureChatSchema } from "./db/migrate.js";
import { disconnectPrisma, isDatabaseConfigured } from "./db/prisma.js";

async function main(): Promise<void> {
  const warnings = getMissingProviderMessages();
  for (const w of warnings) {
    logger.warn(w);
  }

  if (isDatabaseConfigured()) {
    await ensureChatSchema();
  } else {
    logger.warn("DATABASE_URL missing — interview chats will not be saved");
  }

  const app = createApp();
  const server = http.createServer(app);

  new InterviewWebSocketServer(server);

  server.listen(env.BACKEND_PORT, () => {
    logger.info(`Backend listening on http://localhost:${env.BACKEND_PORT}`);
    logger.info(`WebSocket endpoint ws://localhost:${env.BACKEND_PORT}/ws`);
    logger.info(`CORS origin: ${env.FRONTEND_URL}`);
    logger.info(
      `Chat DB (Prisma): ${isDatabaseConfigured() ? "enabled" : "disabled"}`,
    );
  });

  const shutdown = async () => {
    logger.info("Shutting down…");
    await disconnectPrisma();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}

main().catch((err) => {
  logger.error("Fatal startup error", {
    message: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
