import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import pg from "pg";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
  pgPool?: pg.Pool;
};

export function isDatabaseConfigured(): boolean {
  return Boolean(env.DATABASE_URL?.trim());
}

function createPrismaClient(): PrismaClient {
  const connectionString = env.DATABASE_URL!.replace(
    /&?channel_binding=require/g,
    "",
  );

  const pool =
    globalForPrisma.pgPool ??
    new pg.Pool({
      connectionString,
      ssl: { rejectUnauthorized: false },
      max: 5,
    });

  if (env.NODE_ENV !== "production") {
    globalForPrisma.pgPool = pool;
  }

  const adapter = new PrismaPg(pool);
  return new PrismaClient({
    adapter,
    log: env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });
}

export const prisma: PrismaClient | null = isDatabaseConfigured()
  ? (globalForPrisma.prisma ?? createPrismaClient())
  : null;

if (prisma && env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

export async function disconnectPrisma(): Promise<void> {
  if (!prisma) return;
  await prisma.$disconnect();
  await globalForPrisma.pgPool?.end();
  globalForPrisma.pgPool = undefined;
  logger.info("Prisma disconnected");
}
