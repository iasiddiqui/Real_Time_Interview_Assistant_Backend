import { prisma, isDatabaseConfigured } from "./prisma.js";

export type StoredUserContext = {
  id: string;
  title: string;
  resume: string;
  jobDescription: string;
  candidateSummary: string;
  updatedAt: string;
};

const MAX_FIELD = 20_000;
const MAX_TITLE = 80;

function clamp(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

export async function listUserContexts(
  userId: string,
): Promise<StoredUserContext[]> {
  if (!prisma || !isDatabaseConfigured()) return [];
  const rows = await prisma.userContext.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    resume: r.resume,
    jobDescription: r.jobDescription,
    candidateSummary: r.candidateSummary,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function getUserContext(
  userId: string,
  id: string,
): Promise<StoredUserContext | null> {
  if (!prisma || !isDatabaseConfigured()) return null;
  const r = await prisma.userContext.findFirst({ where: { id, userId } });
  if (!r) return null;
  return {
    id: r.id,
    title: r.title,
    resume: r.resume,
    jobDescription: r.jobDescription,
    candidateSummary: r.candidateSummary,
    updatedAt: r.updatedAt.toISOString(),
  };
}

export async function saveUserContext(input: {
  userId: string;
  id?: string;
  title?: string;
  resume: string;
  jobDescription: string;
  candidateSummary?: string;
}): Promise<
  { ok: true; item: StoredUserContext } | { ok: false; message: string }
> {
  if (!prisma || !isDatabaseConfigured()) {
    return { ok: false, message: "DATABASE_URL is not configured" };
  }

  const title = clamp((input.title?.trim() || "My profile"), MAX_TITLE);
  const resume = clamp(input.resume ?? "", MAX_FIELD);
  const jobDescription = clamp(input.jobDescription ?? "", MAX_FIELD);
  const candidateSummary = clamp(input.candidateSummary ?? "", 5_000);

  if (input.id) {
    const existing = await prisma.userContext.findFirst({
      where: { id: input.id, userId: input.userId },
    });
    if (!existing) {
      return { ok: false, message: "Saved profile not found" };
    }
    const r = await prisma.userContext.update({
      where: { id: input.id },
      data: { title, resume, jobDescription, candidateSummary },
    });
    return {
      ok: true,
      item: {
        id: r.id,
        title: r.title,
        resume: r.resume,
        jobDescription: r.jobDescription,
        candidateSummary: r.candidateSummary,
        updatedAt: r.updatedAt.toISOString(),
      },
    };
  }

  const r = await prisma.userContext.create({
    data: {
      userId: input.userId,
      title,
      resume,
      jobDescription,
      candidateSummary,
    },
  });
  return {
    ok: true,
    item: {
      id: r.id,
      title: r.title,
      resume: r.resume,
      jobDescription: r.jobDescription,
      candidateSummary: r.candidateSummary,
      updatedAt: r.updatedAt.toISOString(),
    },
  };
}

export async function deleteUserContext(
  userId: string,
  id: string,
): Promise<boolean> {
  if (!prisma || !isDatabaseConfigured()) return false;
  const result = await prisma.userContext.deleteMany({
    where: { id, userId },
  });
  return result.count > 0;
}
