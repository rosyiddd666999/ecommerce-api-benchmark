const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

const requestIdsByRequest = new WeakMap<Request, string>();

/**
 * Echo a safe incoming X-Request-Id header or generate a new opaque request ID.
 */
export function resolveRequestId(request: Request): string {
  const incoming = request.headers.get("x-request-id")?.trim();
  if (incoming && SAFE_REQUEST_ID_PATTERN.test(incoming)) {
    return incoming;
  }

  return `req_${crypto.randomUUID()}`;
}

/**
 * Return a stable request ID per Request instance across hooks and error handlers.
 */
export function getRequestId(request: Request): string {
  const existing = requestIdsByRequest.get(request);
  if (existing) {
    return existing;
  }

  const requestId = resolveRequestId(request);
  requestIdsByRequest.set(request, requestId);
  return requestId;
}
