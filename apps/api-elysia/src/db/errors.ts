function readMysqlErrorFields(error: unknown): {
  code?: unknown;
  errno?: unknown;
} {
  if (typeof error !== "object" || error === null) {
    return {};
  }

  const top = error as { code?: unknown; errno?: unknown; cause?: unknown };
  if (top.code !== undefined || top.errno !== undefined) {
    return { code: top.code, errno: top.errno };
  }

  if (typeof top.cause === "object" && top.cause !== null) {
    const cause = top.cause as { code?: unknown; errno?: unknown };
    return { code: cause.code, errno: cause.errno };
  }

  return {};
}

export function isDuplicateKeyError(error: unknown): boolean {
  const { code, errno } = readMysqlErrorFields(error);
  return code === "ER_DUP_ENTRY" || errno === 1062;
}

export function isForeignKeyReferencedError(error: unknown): boolean {
  const { code, errno } = readMysqlErrorFields(error);
  return (
    code === "ER_ROW_IS_REFERENCED_2" ||
    code === "ER_ROW_IS_REFERENCED" ||
    errno === 1451
  );
}

export function isForeignKeyMissingParentError(error: unknown): boolean {
  const { code, errno } = readMysqlErrorFields(error);
  return (
    code === "ER_NO_REFERENCED_ROW_2" ||
    code === "ER_NO_REFERENCED_ROW" ||
    errno === 1452
  );
}
