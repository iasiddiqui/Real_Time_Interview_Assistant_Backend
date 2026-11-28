import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma, isDatabaseConfigured } from "./prisma.js";

export type PublicUser = {
  id: string;
  email: string;
  name: string | null;
};

const emailSchema = z.string().trim().email().max(254);
const passwordSchema = z.string().min(8).max(128);
const nameSchema = z.string().trim().max(120).optional();

function toPublic(user: {
  id: string;
  email: string;
  name: string | null;
}): PublicUser {
  return { id: user.id, email: user.email, name: user.name };
}

export async function registerUser(input: {
  email: string;
  password: string;
  name?: string;
}): Promise<{ ok: true; user: PublicUser } | { ok: false; message: string }> {
  if (!prisma || !isDatabaseConfigured()) {
    return { ok: false, message: "DATABASE_URL is not configured" };
  }

  const emailParsed = emailSchema.safeParse(input.email.toLowerCase());
  if (!emailParsed.success) {
    return { ok: false, message: "Enter a valid email" };
  }
  const passwordParsed = passwordSchema.safeParse(input.password);
  if (!passwordParsed.success) {
    return { ok: false, message: "Password must be 8–128 characters" };
  }
  const nameParsed = nameSchema.safeParse(input.name);
  if (!nameParsed.success) {
    return { ok: false, message: "Name is too long" };
  }

  const email = emailParsed.data;
  const password = passwordParsed.data;
  const name = nameParsed.data?.trim() || null;

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return { ok: false, message: "An account with this email already exists" };
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const user = await prisma.user.create({
    data: { email, name, passwordHash },
  });
  return { ok: true, user: toPublic(user) };
}

export async function loginUser(input: {
  email: string;
  password: string;
}): Promise<{ ok: true; user: PublicUser } | { ok: false; message: string }> {
  if (!prisma || !isDatabaseConfigured()) {
    return { ok: false, message: "DATABASE_URL is not configured" };
  }

  const emailParsed = emailSchema.safeParse(input.email.toLowerCase());
  if (!emailParsed.success || !input.password) {
    return { ok: false, message: "Email and password are required" };
  }

  const user = await prisma.user.findUnique({
    where: { email: emailParsed.data },
  });
  if (!user) {
    return { ok: false, message: "Invalid email or password" };
  }

  const match = await bcrypt.compare(input.password, user.passwordHash);
  if (!match) {
    return { ok: false, message: "Invalid email or password" };
  }

  return { ok: true, user: toPublic(user) };
}

export async function getUserById(id: string): Promise<PublicUser | null> {
  if (!prisma || !isDatabaseConfigured()) return null;
  const user = await prisma.user.findUnique({ where: { id } });
  return user ? toPublic(user) : null;
}
