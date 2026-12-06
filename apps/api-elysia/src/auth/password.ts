export const PASSWORD_HASH_CONFIG = {
  algorithm: "argon2id",
  memoryCost: 19456,
  timeCost: 2,
} as const;

const LETTER_PATTERN = /[A-Za-z]/;
const DIGIT_PATTERN = /[0-9]/;

// Valid Argon2id hash used to equalize login latency when an email is unknown.
const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export async function hashPassword(plainPassword: string): Promise<string> {
  return Bun.password.hash(plainPassword, PASSWORD_HASH_CONFIG);
}

export async function verifyPassword(
  plainPassword: string,
  passwordHash: string,
): Promise<boolean> {
  return Bun.password.verify(plainPassword, passwordHash);
}

export async function verifyDummyPassword(
  plainPassword: string,
): Promise<void> {
  try {
    await Bun.password.verify(plainPassword, DUMMY_PASSWORD_HASH);
  } catch {
    // Ignore malformed dummy verify edge cases; callers always reject login.
  }
}

export function isStrongPassword(password: string): boolean {
  return (
    password.length >= 12 &&
    password.length <= 128 &&
    LETTER_PATTERN.test(password) &&
    DIGIT_PATTERN.test(password)
  );
}
