export const REFRESH_TOKEN_COOKIE_NAME = "refresh_token";
export const REFRESH_TOKEN_COOKIE_PATH = "/api/v1/auth";

export interface RefreshCookieConfig {
  secure: boolean;
  domain?: string;
  maxAgeSeconds: number;
}

export interface WritableCookie {
  value: unknown;
  set(options: {
    value?: unknown;
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: "lax" | "strict" | "none" | boolean;
    path?: string;
    maxAge?: number;
    expires?: Date;
    domain?: string;
  }): void;
}

export function setRefreshTokenCookie(
  cookie: WritableCookie | undefined,
  token: string,
  config: RefreshCookieConfig,
): void {
  if (!cookie) {
    return;
  }

  cookie.set({
    value: token,
    httpOnly: true,
    secure: config.secure,
    sameSite: "lax",
    path: REFRESH_TOKEN_COOKIE_PATH,
    maxAge: config.maxAgeSeconds,
    domain: config.domain || undefined,
  });
}

export function clearRefreshTokenCookie(
  cookie: WritableCookie | undefined,
  config: RefreshCookieConfig,
): void {
  if (!cookie) {
    return;
  }

  cookie.set({
    value: "",
    httpOnly: true,
    secure: config.secure,
    sameSite: "lax",
    path: REFRESH_TOKEN_COOKIE_PATH,
    maxAge: 0,
    expires: new Date(0),
    domain: config.domain || undefined,
  });
}
