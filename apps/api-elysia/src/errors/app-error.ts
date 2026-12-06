import {
  type ApiErrorEnvelope,
  ERROR_STATUS_BY_CODE,
  type ErrorCode,
  type ErrorDetail,
} from "./codes";

export interface AppErrorOptions {
  details?: ErrorDetail[];
  cause?: unknown;
}

/**
 * Base typed application error mapped directly to canonical HTTP status codes and error envelopes.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: ErrorDetail[];

  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(
      message,
      options.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = new.target.name;
    this.code = code;
    this.status = ERROR_STATUS_BY_CODE[code];
    this.details = options.details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationAppError extends AppError {
  constructor(
    message = "Request validation failed",
    options?: AppErrorOptions,
  ) {
    super("VALIDATION_ERROR", message, options);
  }
}

export class UnauthenticatedError extends AppError {
  constructor(message = "Authentication required", options?: AppErrorOptions) {
    super("UNAUTHENTICATED", message, options);
  }
}

export class TokenExpiredError extends AppError {
  constructor(message = "Access token has expired", options?: AppErrorOptions) {
    super("TOKEN_EXPIRED", message, options);
  }
}

export class InvalidRefreshTokenError extends AppError {
  constructor(
    message = "Refresh token is invalid, expired, or revoked",
    options?: AppErrorOptions,
  ) {
    super("INVALID_REFRESH_TOKEN", message, options);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "Access denied", options?: AppErrorOptions) {
    super("FORBIDDEN", message, options);
  }
}

export class NotFoundAppError extends AppError {
  constructor(message = "Resource not found", options?: AppErrorOptions) {
    super("NOT_FOUND", message, options);
  }
}

export class ConflictError extends AppError {
  constructor(message = "Resource conflict", options?: AppErrorOptions) {
    super("CONFLICT", message, options);
  }
}

export class InsufficientStockError extends AppError {
  constructor(message = "Insufficient stock", options?: AppErrorOptions) {
    super("INSUFFICIENT_STOCK", message, options);
  }
}

export class CouponInvalidError extends AppError {
  constructor(
    message = "Coupon is invalid or not applicable",
    options?: AppErrorOptions,
  ) {
    super("COUPON_INVALID", message, options);
  }
}

export class IdempotencyConflictError extends AppError {
  constructor(
    message = "Idempotency key already used with a different payload",
    options?: AppErrorOptions,
  ) {
    super("IDEMPOTENCY_CONFLICT", message, options);
  }
}

export class UnprocessableError extends AppError {
  constructor(
    message = "Unprocessable state transition",
    options?: AppErrorOptions,
  ) {
    super("UNPROCESSABLE", message, options);
  }
}

export class RateLimitedError extends AppError {
  constructor(message = "Rate limit exceeded", options?: AppErrorOptions) {
    super("RATE_LIMITED", message, options);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(
    message = "Service temporarily unavailable",
    options?: AppErrorOptions,
  ) {
    super("SERVICE_UNAVAILABLE", message, options);
  }
}

export function createErrorEnvelope(
  code: ErrorCode,
  message: string,
  requestId: string,
  details?: ErrorDetail[],
): ApiErrorEnvelope {
  const errorBody: ApiErrorEnvelope["error"] = {
    code,
    message,
    request_id: requestId,
  };

  if (details && details.length > 0) {
    errorBody.details = details;
  }

  return { error: errorBody };
}
