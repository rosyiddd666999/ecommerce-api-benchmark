import pino, { type DestinationStream, type Logger } from "pino";
import type { LogLevel } from "../config/env";

const SENSITIVE_FIELD_NAMES = [
  "authorization",
  "cookie",
  "set-cookie",
  "password",
  "password_hash",
  "current_password",
  "new_password",
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "secret",
  "jwt_secret",
  "webhook_secret",
  "api_key",
  "secret_key",
] as const;

const REDACT_PREFIXES = ["", "*.", "*.*.", "*.*.*."] as const;

export const LOG_REDACT_PATHS: string[] = REDACT_PREFIXES.flatMap((prefix) =>
  SENSITIVE_FIELD_NAMES.map((field) => {
    if (field.includes("-")) {
      return prefix ? `${prefix}["${field}"]` : `["${field}"]`;
    }
    return `${prefix}${field}`;
  }),
);

export type AppLogger = Logger;

export interface CreateLoggerOptions {
  level?: LogLevel;
  enabled?: boolean;
  destination?: DestinationStream;
}

/**
 * Create a structured JSON Pino logger with strict credential and PII redaction.
 */
export function createLogger(options: CreateLoggerOptions = {}): AppLogger {
  const pinoOptions: pino.LoggerOptions = {
    level: options.level ?? "info",
    enabled: options.enabled ?? true,
    redact: {
      paths: LOG_REDACT_PATHS,
      censor: "[REDACTED]",
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level: (label) => ({ level: label }),
    },
  };

  if (options.destination) {
    return pino(pinoOptions, options.destination);
  }

  return pino(pinoOptions);
}

const URL_CREDENTIALS_PATTERN =
  /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^:@\s]+:[^@\s]+@/g;

export function sanitizeErrorForLog(error: unknown): {
  name: string;
  message: string;
} {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message.replaceAll(
        URL_CREDENTIALS_PATTERN,
        "$1[REDACTED]@",
      ),
    };
  }

  return {
    name: "UnknownError",
    message: "Unexpected non-Error thrown",
  };
}
