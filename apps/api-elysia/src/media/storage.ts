import { S3Client } from "bun";
import type { AppConfig } from "../config/env";
import { ValidationAppError } from "../errors/app-error";

export const ALLOWED_IMAGE_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type AllowedImageContentType =
  (typeof ALLOWED_IMAGE_CONTENT_TYPES)[number];

export const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024;
export const PRESIGN_EXPIRES_IN_SECONDS = 900;

const CONTENT_TYPE_DEFAULT_EXTENSION: Record<AllowedImageContentType, string> =
  {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
  };

const CONTENT_TYPE_ALLOWED_EXTENSIONS: Record<
  AllowedImageContentType,
  readonly string[]
> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/webp": ["webp"],
};

export interface ObjectMetadata {
  size: number;
  type?: string;
}

export interface PresignPutOptions {
  objectKey: string;
  contentType: AllowedImageContentType;
  expiresInSeconds?: number;
}

export interface MediaStorage {
  presignPutObject(options: PresignPutOptions): Promise<string>;
  statObject(objectKey: string): Promise<ObjectMetadata | null>;
  deleteObject(objectKey: string): Promise<void>;
}

/**
 * Validate uploaded filename safety and build a canonical product image object key.
 */
export function buildProductImageObjectKey(
  productId: number,
  contentType: AllowedImageContentType,
  fileName: string,
): string {
  const trimmed = fileName.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..")
  ) {
    throw new ValidationAppError("Request validation failed", {
      details: [
        {
          path: "body.file_name",
          message: "Invalid file_name; path separators are not allowed",
        },
      ],
    });
  }

  const lastDot = trimmed.lastIndexOf(".");
  const rawExt = lastDot > 0 ? trimmed.slice(lastDot + 1).toLowerCase() : "";
  const allowedExts = CONTENT_TYPE_ALLOWED_EXTENSIONS[contentType];
  const ext = allowedExts.includes(rawExt)
    ? rawExt
    : CONTENT_TYPE_DEFAULT_EXTENSION[contentType];

  return `products/${productId}/${crypto.randomUUID()}.${ext}`;
}

function isMissingObjectError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const record = error as { code?: unknown; status?: unknown; name?: unknown };
  return (
    record.code === "NoSuchKey" ||
    record.code === "ERR_S3_NO_SUCH_KEY" ||
    record.status === 404 ||
    record.name === "NoSuchKey"
  );
}

/**
 * Bun.S3Client-backed MinIO/S3 storage separating internal stat/delete and public presigned endpoints.
 */
export class BunS3MediaStorage implements MediaStorage {
  private readonly internalClient: S3Client;
  private readonly publicClient: S3Client;

  constructor(s3Config: AppConfig["s3"]) {
    this.internalClient = new S3Client({
      endpoint: s3Config.endpoint,
      region: s3Config.region,
      bucket: s3Config.bucket,
      accessKeyId: s3Config.accessKey,
      secretAccessKey: s3Config.secretKey,
    });

    this.publicClient = new S3Client({
      endpoint: s3Config.publicEndpoint,
      region: s3Config.region,
      bucket: s3Config.bucket,
      accessKeyId: s3Config.accessKey,
      secretAccessKey: s3Config.secretKey,
    });
  }

  async presignPutObject(options: PresignPutOptions): Promise<string> {
    return this.publicClient.presign(options.objectKey, {
      method: "PUT",
      expiresIn: options.expiresInSeconds ?? PRESIGN_EXPIRES_IN_SECONDS,
      type: options.contentType,
    });
  }

  async statObject(objectKey: string): Promise<ObjectMetadata | null> {
    try {
      const result = await this.internalClient.stat(objectKey);
      return {
        size: Number(result.size ?? 0),
        type: result.type,
      };
    } catch (error) {
      if (isMissingObjectError(error)) {
        return null;
      }
      throw error;
    }
  }

  async deleteObject(objectKey: string): Promise<void> {
    try {
      await this.internalClient.delete(objectKey);
    } catch (error) {
      if (isMissingObjectError(error)) {
        return;
      }
      throw error;
    }
  }
}

/**
 * In-memory S3 mock for isolated unit tests.
 */
export class MemoryMediaStorage implements MediaStorage {
  readonly objects = new Map<string, ObjectMetadata>();

  constructor(
    private readonly publicBaseUrl = "http://localhost:9000/ecommerce",
  ) {}

  putMockObject(objectKey: string, metadata: ObjectMetadata): void {
    this.objects.set(objectKey, metadata);
  }

  async presignPutObject(options: PresignPutOptions): Promise<string> {
    const expires = options.expiresInSeconds ?? PRESIGN_EXPIRES_IN_SECONDS;
    const base = this.publicBaseUrl.replace(/\/+$/, "");
    return `${base}/${options.objectKey}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=${expires}`;
  }

  async statObject(objectKey: string): Promise<ObjectMetadata | null> {
    return this.objects.get(objectKey) ?? null;
  }

  async deleteObject(objectKey: string): Promise<void> {
    this.objects.delete(objectKey);
  }
}
