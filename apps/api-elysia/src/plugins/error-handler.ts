import {
  Elysia,
  InvalidCookieSignature,
  NotFoundError,
  ParseError,
  ValidationError,
} from "elysia";
import { AppError, createErrorEnvelope } from "../errors/app-error";
import type { ErrorDetail } from "../errors/codes";
import { getRequestId } from "../http/request-id";
import { applySecurityHeaders } from "./security";

export interface ErrorHandlerPluginOptions {
  onUnexpectedError?: (error: unknown, requestId: string) => void;
  onErrorResponse?: (
    request: Request,
    route: string | undefined,
    status: number,
  ) => void;
}

function formatValidationPath(
  scope: string | undefined,
  rawPath: string,
): string {
  const cleaned = rawPath.replace(/^\/+/, "").replaceAll("/", ".");
  const normalizedScope = scope?.trim();
  if (!normalizedScope) {
    return cleaned || "input";
  }

  return cleaned ? `${normalizedScope}.${cleaned}` : normalizedScope;
}

function extractValidationDetails(error: ValidationError): ErrorDetail[] {
  const details: ErrorDetail[] = [];

  for (const item of error.all) {
    const summary =
      typeof item.summary === "string" && item.summary.trim()
        ? item.summary.trim()
        : item.message;

    details.push({
      path: formatValidationPath(error.type, item.path),
      message: summary || "Invalid value",
    });
  }

  if (details.length > 0) {
    return details;
  }

  return [
    {
      path: error.type || "input",
      message: "Invalid request input",
    },
  ];
}

/**
 * Global Elysia error mapper returning canonical { error: { code, message, request_id, details? } } envelopes.
 */
export function createErrorHandlerPlugin(
  options: ErrorHandlerPluginOptions = {},
) {
  return new Elysia({ name: "error-handler-plugin" }).onError(
    { as: "global" },
    ({ code, error, request, route, set }) => {
      const requestId = getRequestId(request);
      set.headers["x-request-id"] = requestId;
      applySecurityHeaders(set.headers);

      const respondWith = (
        status: number,
        envelope: ReturnType<typeof createErrorEnvelope>,
      ) => {
        set.status = status;
        options.onErrorResponse?.(request, route, status);
        return envelope;
      };

      if (error instanceof AppError) {
        return respondWith(
          error.status,
          createErrorEnvelope(
            error.code,
            error.message,
            requestId,
            error.details,
          ),
        );
      }

      if (code === "VALIDATION" || error instanceof ValidationError) {
        const details =
          error instanceof ValidationError
            ? extractValidationDetails(error)
            : undefined;
        return respondWith(
          400,
          createErrorEnvelope(
            "VALIDATION_ERROR",
            "Request validation failed",
            requestId,
            details,
          ),
        );
      }

      if (code === "PARSE" || error instanceof ParseError) {
        return respondWith(
          400,
          createErrorEnvelope(
            "VALIDATION_ERROR",
            "Malformed request payload",
            requestId,
          ),
        );
      }

      if (code === "NOT_FOUND" || error instanceof NotFoundError) {
        return respondWith(
          404,
          createErrorEnvelope("NOT_FOUND", "Resource not found", requestId),
        );
      }

      if (
        code === "INVALID_COOKIE_SIGNATURE" ||
        error instanceof InvalidCookieSignature
      ) {
        return respondWith(
          401,
          createErrorEnvelope(
            "UNAUTHENTICATED",
            "Invalid authentication credentials",
            requestId,
          ),
        );
      }

      options.onUnexpectedError?.(error, requestId);
      return respondWith(
        500,
        createErrorEnvelope(
          "INTERNAL_ERROR",
          "An unexpected error occurred",
          requestId,
        ),
      );
    },
  );
}
