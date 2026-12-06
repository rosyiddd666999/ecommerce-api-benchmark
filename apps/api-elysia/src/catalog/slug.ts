/**
 * Convert arbitrary text into a lowercase URL-safe kebab slug.
 */
export function slugify(input: string, maxLength = 100): string {
  const normalized = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  const base = normalized.length > 0 ? normalized : "item";
  return base.slice(0, maxLength).replace(/-+$/, "") || "item";
}

/**
 * Resolve a unique slug by appending numeric suffixes (-2, -3, ...) when collisions occur.
 */
export async function resolveUniqueSlug(
  sourceText: string,
  exists: (candidate: string) => Promise<boolean>,
  maxLength = 120,
): Promise<string> {
  const base = slugify(sourceText, maxLength);
  if (!(await exists(base))) {
    return base;
  }

  for (let suffixNum = 2; suffixNum < 10_000; suffixNum++) {
    const suffix = `-${suffixNum}`;
    const trimmedBase = base
      .slice(0, Math.max(1, maxLength - suffix.length))
      .replace(/-+$/, "");
    const candidate = `${trimmedBase || "item"}${suffix}`;
    if (!(await exists(candidate))) {
      return candidate;
    }
  }

  throw new Error(`Unable to allocate unique slug for '${sourceText}'`);
}
