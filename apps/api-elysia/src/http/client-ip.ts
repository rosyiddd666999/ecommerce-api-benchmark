/**
 * Resolve client IP while preventing X-Forwarded-For spoofing when TRUST_PROXY=false.
 */
export function resolveClientIp(
  request: Request,
  socketAddress: string | undefined,
  trustProxy: boolean,
): string {
  if (trustProxy) {
    const forwardedFor = request.headers.get("x-forwarded-for");
    if (forwardedFor) {
      const firstHop = forwardedFor.split(",")[0]?.trim();
      if (firstHop) {
        return firstHop;
      }
    }

    const realIp = request.headers.get("x-real-ip")?.trim();
    if (realIp) {
      return realIp;
    }
  }

  return socketAddress?.trim() || "127.0.0.1";
}
