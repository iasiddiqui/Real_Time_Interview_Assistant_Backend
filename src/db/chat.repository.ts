import { prisma, isDatabaseConfigured } from "./prisma.js";
import { logger } from "../utils/logger.js";

export type StoredChatSession = {
  id: string;
  userId: string | null;
  createdAt: string;
  updatedAt: string;
  status: string;
  messageCount: number;
  preview: string | null;
};

export type StoredChatMessage = {
  id: string;
  sessionId: string;
  questionId: string;
  question: string;
  answer: string;
  createdAt: string;
};

export async function markSessionStopped(sessionId: string): Promise<void> {
  if (!prisma || !isDatabaseConfigured()) return;
  try {
    await prisma.sessionChat.updateMany({
      where: { sessionId },
      data: { status: "stopped" },
    });
  } catch (err) {
    logger.error("Failed to mark session stopped", {
      sessionId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function saveChatMessage(input: {
  sessionId: string;
  questionId: string;
  question: string;
  answer: string;
  createdAt: number;
  userId?: string | null;
}): Promise<void> {
  if (!prisma || !isDatabaseConfigured()) return;
  if (!input.userId) {
    logger.warn("Skipping chat save — no authenticated userId", {
      sessionId: input.sessionId,
    });
    return;
  }

  try {
    await prisma.sessionChat.create({
      data: {
        sessionId: input.sessionId,
        userId: input.userId,
        questionId: input.questionId,
        question: input.question,
        answer: input.answer,
        status: "active",
        createdAt: new Date(input.createdAt),
      },
    });
  } catch (err) {
    logger.error("Failed to save chat message", {
      sessionId: input.sessionId,
      questionId: input.questionId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function listUserSessions(
  userId: string,
  limit = 50,
): Promise<StoredChatSession[]> {
  if (!prisma || !isDatabaseConfigured()) return [];

  const rows = await prisma.$queryRaw<
    Array<{
      session_id: string;
      user_id: string | null;
      created_at: Date;
      updated_at: Date;
      status: string;
      message_count: bigint;
      preview: string | null;
    }>
  >`
    SELECT
      session_id,
      (ARRAY_AGG(user_id ORDER BY created_at ASC))[1] AS user_id,
      MIN(created_at) AS created_at,
      MAX(updated_at) AS updated_at,
      (ARRAY_AGG(status ORDER BY updated_at DESC))[1] AS status,
      COUNT(*)::bigint AS message_count,
      (ARRAY_AGG(question ORDER BY created_at ASC))[1] AS preview
    FROM session_chats
    WHERE user_id = ${userId}
    GROUP BY session_id
    ORDER BY MAX(updated_at) DESC
    LIMIT ${limit}
  `;

  return rows.map((r) => ({
    id: r.session_id,
    userId: r.user_id,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
    status: r.status,
    messageCount: Number(r.message_count),
    preview: r.preview,
  }));
}

/** Returns messages only if the session belongs to userId */
export async function getChatMessagesForUser(
  sessionId: string,
  userId: string,
): Promise<StoredChatMessage[] | null> {
  if (!prisma || !isDatabaseConfigured()) return [];

  const owned = await prisma.sessionChat.findFirst({
    where: { sessionId, userId },
    select: { id: true },
  });
  if (!owned) return null;

  const rows = await prisma.sessionChat.findMany({
    where: { sessionId, userId },
    orderBy: { createdAt: "asc" },
  });

  return rows.map((row) => ({
    id: row.id,
    sessionId: row.sessionId,
    questionId: row.questionId,
    question: row.question,
    answer: row.answer,
    createdAt: row.createdAt.toISOString(),
  }));
}
