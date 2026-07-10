/**
 * Team-auth session endpoints: login sets the session cookie, logout clears it,
 * me reports the caller's identity. Mounted only in team mode (createApp decides
 * that — see app.ts); local mode never sees these routes.
 */
import type { Context } from "hono";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv } from "../app.ts";
import { hashToken, newSessionToken, verifyPassword } from "../auth.ts";
import type { AuthStore } from "../store/auth.ts";

export const SESSION_COOKIE = "pgx_session";
export const SESSION_IDLE_MS = 7 * 24 * 3600 * 1000;

/** Cookies over plaintext HTTP can't set Secure (browsers refuse to send it back). */
function isHttps(c: Context): boolean {
  return c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:";
}

export function authRoutes(store: AuthStore): Hono<AppEnv> {
  const api = new Hono<AppEnv>();

  api.post("/api/auth/login", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      username?: unknown;
      password?: unknown;
    };
    const username = String(body.username ?? "");
    const password = String(body.password ?? "");
    const user = store.getUserByUsername(username);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return c.json(
        { error: { code: "PGX_AUTH_FAILED", title: "Invalid username or password" } },
        401,
      );
    }
    const token = newSessionToken();
    const now = Date.now();
    store.createSession(hashToken(token), user.id, now);
    store.recordLogin(user.id, now);
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      secure: isHttps(c),
      maxAge: SESSION_IDLE_MS / 1000,
    });
    return c.json({ username: user.username, role: user.role });
  });

  api.post("/api/auth/logout", (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) store.deleteSession(hashToken(token));
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  api.get("/api/auth/me", (c) => {
    const user = c.get("authUser");
    if (!user) return c.json({ error: { code: "PGX_UNAUTHORIZED", title: "Not logged in" } }, 401);
    return c.json({ username: user.username, role: user.role });
  });

  return api;
}
