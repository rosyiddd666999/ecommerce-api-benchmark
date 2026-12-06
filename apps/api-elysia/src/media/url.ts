/**
 * Resolve a stored S3/MinIO object key into a public HTTP(S) asset URL.
 */
export function resolvePublicAssetUrl(
  objectKey: string | null | undefined,
  publicBaseUrl: string,
): string | null {
  const cleanedKey = objectKey?.trim().replace(/^\/+/, "");
  if (!cleanedKey) {
    return null;
  }

  const cleanBase = publicBaseUrl.trim().replace(/\/+$/, "");
  return `${cleanBase}/${cleanedKey}`;
}
