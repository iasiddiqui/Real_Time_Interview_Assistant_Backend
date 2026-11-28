import { createRequire } from "node:module";
import type { RequestHandler } from "express";

const require = createRequire(import.meta.url);

type HelmetFactory = (options?: {
  contentSecurityPolicy?: boolean | object;
  crossOriginResourcePolicy?: boolean | { policy?: string };
}) => RequestHandler;

/** CJS require avoids NodeNext default-export typing issues on Vercel. */
export const helmet = require("helmet") as HelmetFactory;
