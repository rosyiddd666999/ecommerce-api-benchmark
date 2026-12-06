const DURATION_UNITS_MS = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
} as const;

const DURATION_PATTERN = /^(\d+)([smhd])$/;

/**
 * Parse compact duration strings like "15m" or "7d" into milliseconds.
 */
export function parseDurationMs(value: string): number {
  const match = DURATION_PATTERN.exec(value.trim());
  if (!match) {
    throw new Error(`Invalid duration format: '${value}'`);
  }

  const amount = Number(match[1]);
  const unit = match[2] as keyof typeof DURATION_UNITS_MS;
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error(`Invalid duration magnitude: '${value}'`);
  }

  return amount * DURATION_UNITS_MS[unit];
}

export function parseDurationSeconds(value: string): number {
  return Math.floor(parseDurationMs(value) / 1000);
}
