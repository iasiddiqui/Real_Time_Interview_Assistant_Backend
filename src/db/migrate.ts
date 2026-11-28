import { prisma, isDatabaseConfigured } from "./prisma.js";
import { logger } from "../utils/logger.js";

/**
 * Schema lives in prisma/schema.prisma; apply with `npm run db:push`.
 * This only verifies connectivity at startup.
 */
export async function ensureChatSchema(): Promise<boolean> {
  if (!prisma || !isDatabaseConfigured()) {
    logger.warn("DATABASE_URL not set — chat history will not be saved");
    return false;
  }

  try {
    await prisma.$queryRaw`SELECT 1`;
    logger.info("Prisma database connection ready");
    return true;
  } catch (err) {
    logger.error("Prisma database connection failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}
