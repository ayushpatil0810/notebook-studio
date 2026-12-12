import pino, { type Logger } from "pino";
import { webEnv } from "./env.js";

let logger: Logger | undefined;

export function appLogger(): Logger {
  logger ??= pino({
    level: webEnv().LOG_LEVEL,
    redact: ["authorization", "cookie", "*.password", "*.token", "*.apiKey"],
  });
  return logger;
}
