import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "../../../frontend");

let lastLaunchAt = 0;
let child: ChildProcess | null = null;

export type LaunchResult = {
  ok: boolean;
  message: string;
};

/**
 * Spawns the Electron stealth window (excluded from Zoom/Teams/Meet capture).
 */
export function launchStealthOverlay(): LaunchResult {
  const mainJs = path.join(frontendRoot, "electron", "main.cjs");
  if (!existsSync(mainJs)) {
    return {
      ok: false,
      message: `Missing ${mainJs}. Keep electron/main.cjs under frontend/.`,
    };
  }

  let electronBinary: string;
  try {
    const require = createRequire(path.join(frontendRoot, "package.json"));
    electronBinary = require("electron") as string;
  } catch {
    return {
      ok: false,
      message: "Electron is not installed. Run: cd frontend && npm install",
    };
  }

  if (!electronBinary || !existsSync(electronBinary)) {
    return {
      ok: false,
      message: "Electron binary not found. Run: cd frontend && npm install",
    };
  }

  const now = Date.now();
  if (now - lastLaunchAt < 1500) {
    return { ok: true, message: "Stealth overlay already launching." };
  }
  lastLaunchAt = now;

  const frontendUrl = env.FRONTEND_URL.replace(/\/$/, "");

  try {
    const proc = spawn(electronBinary, [mainJs], {
      cwd: frontendRoot,
      detached: true,
      stdio: "ignore",
      windowsHide: false,
      env: {
        ...process.env,
        FRONTEND_URL: frontendUrl,
        ENGINE_URL: `${frontendUrl}/engine`,
        OVERLAY_URL: `${frontendUrl}/overlay`,
      },
    });
    proc.unref();
    child = proc;
    logger.info("Stealth overlay process spawned", {
      pid: proc.pid,
      frontendUrl,
    });
    return {
      ok: true,
      message:
        "Hidden engine + answer popup opened. Start Listening there, then close this Chrome tab — interviewer won’t see the assistant in screen share.",
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("Failed to launch stealth overlay", { error: message });
    return { ok: false, message: `Failed to launch overlay: ${message}` };
  }
}

export function getOverlayLauncherStatus(): {
  frontendRoot: string;
  electronReady: boolean;
  lastPid: number | null;
} {
  let electronReady = false;
  try {
    const require = createRequire(path.join(frontendRoot, "package.json"));
    const electronBinary = require("electron") as string;
    electronReady = Boolean(electronBinary && existsSync(electronBinary));
  } catch {
    electronReady = false;
  }
  return {
    frontendRoot,
    electronReady,
    lastPid: child?.pid ?? null,
  };
}
