// Workout accounts: their own usernames and passwords (separate from the library app's),
// a long-lived login cookie per device, and one-time links to set a password.

import { createHash, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import type { RequestHandler, Response } from "express";
import { workoutDb } from "./db.js";

export interface User {
  id: number;
  username: string;
}

export const LOGIN_COOKIE = "workout_login";
const LOGIN_DAYS = 365;
const SETUP_LINK_DAYS = 7;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const newToken = () => randomBytes(32).toString("hex");
const daysFromNow = (days: number) => new Date(Date.now() + days * 86400000).toISOString();

export const USERNAME_RE = /^[A-Za-z0-9_-]{2,30}$/;
export const MIN_PASSWORD = 6;

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

function passwordMatches(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const [salt, hash] = stored.split(":");
  const expected = Buffer.from(hash, "hex");
  const given = scryptSync(password, salt, 64);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function findUser(username: string): User | null {
  return (
    (workoutDb.prepare("SELECT id, username FROM users WHERE username = ?").get(username) as User | undefined) ?? null
  );
}

/** Creates an account; null if the username is taken. A null password means "set it with a link". */
export function createUser(username: string, password: string | null): User | null {
  if (findUser(username)) return null;
  const { lastInsertRowid } = workoutDb
    .prepare("INSERT INTO users (username, password_hash) VALUES (?, ?)")
    .run(username, password === null ? null : hashPassword(password));
  return { id: Number(lastInsertRowid), username };
}

// Failed logins per username, so a password can't be guessed quickly
const failures = new Map<string, { count: number; since: number }>();
const FAILURE_LIMIT = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

export function tooManyFailures(username: string): boolean {
  const f = failures.get(username.toLowerCase());
  if (!f || Date.now() - f.since > FAILURE_WINDOW_MS) return false;
  return f.count >= FAILURE_LIMIT;
}

/** The user if the password is right */
export function checkPassword(username: string, password: string): User | null {
  const row = workoutDb.prepare("SELECT id, username, password_hash FROM users WHERE username = ?").get(username) as
    | (User & { password_hash: string | null })
    | undefined;
  // Hash even for unknown users so timing doesn't reveal which usernames exist
  const ok = passwordMatches(password, row?.password_hash ?? `00:${"00".repeat(64)}`) && !!row?.password_hash;
  const key = username.toLowerCase();
  if (!ok) {
    const f = failures.get(key);
    failures.set(key, f && Date.now() - f.since <= FAILURE_WINDOW_MS ? { ...f, count: f.count + 1 } : { count: 1, since: Date.now() });
    return null;
  }
  failures.delete(key);
  return { id: row!.id, username: row!.username };
}

// --- Logins (one per device) ---

export function startLogin(res: Response, user: User): void {
  const token = newToken();
  workoutDb.prepare("DELETE FROM logins WHERE expires_at < ?").run(new Date().toISOString());
  workoutDb
    .prepare("INSERT INTO logins (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(sha256(token), user.id, daysFromNow(LOGIN_DAYS));
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${LOGIN_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${LOGIN_DAYS * 86400}${secure}`
  );
}

export function endLogin(res: Response, token: string | undefined): void {
  if (token) workoutDb.prepare("DELETE FROM logins WHERE token_hash = ?").run(sha256(token));
  res.setHeader("Set-Cookie", `${LOGIN_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

export function loginToken(cookieHeader: string | undefined): string | undefined {
  for (const part of (cookieHeader ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === LOGIN_COOKIE) return rest.join("=") || undefined;
  }
  return undefined;
}

/** The user logged in with this request's cookie, if any */
export function cookieUser(cookieHeader: string | undefined): User | null {
  return userForToken(loginToken(cookieHeader));
}

function userForToken(token: string | undefined): User | null {
  if (!token) return null;
  return (
    (workoutDb
      .prepare(
        `SELECT u.id, u.username FROM logins l JOIN users u ON u.id = l.user_id
         WHERE l.token_hash = ? AND l.expires_at > ?`
      )
      .get(sha256(token), new Date().toISOString()) as User | undefined) ?? null
  );
}

// --- Setup links ---

/** A one-time link token to set this user's password; replaces any earlier one */
export function createSetupLink(user: User): string {
  const token = newToken();
  workoutDb.prepare("DELETE FROM setup_links WHERE user_id = ?").run(user.id);
  workoutDb
    .prepare("INSERT INTO setup_links (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(sha256(token), user.id, daysFromNow(SETUP_LINK_DAYS));
  return token;
}

export function setupLinkUser(token: string): User | null {
  return (
    (workoutDb
      .prepare(
        `SELECT u.id, u.username FROM setup_links s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`
      )
      .get(sha256(token), new Date().toISOString()) as User | undefined) ?? null
  );
}

/** Sets the password and uses up the link; null if the link is bad or expired */
export function useSetupLink(token: string, password: string): User | null {
  return workoutDb.transaction(() => {
    const user = setupLinkUser(token);
    if (!user) return null;
    workoutDb.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(password), user.id);
    workoutDb.prepare("DELETE FROM setup_links WHERE user_id = ?").run(user.id);
    // A new password signs out every other device
    workoutDb.prepare("DELETE FROM logins WHERE user_id = ?").run(user.id);
    return user;
  })();
}

// --- Middleware ---

function digest(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

/** Whether the request carries WORKOUT_ADMIN_TOKEN as a bearer token */
export function hasAdminToken(authorization: string | undefined): boolean {
  const token = process.env.WORKOUT_ADMIN_TOKEN;
  const given = (authorization ?? "").replace(/^Bearer\s+/i, "");
  return !!token && !!given && timingSafeEqual(digest(given), digest(token));
}

/**
 * Who's asking: the logged-in user from the cookie, or (for scripts) the admin token
 * acting as the user named in X-Workout-User, or WORKOUT_ADMIN_USER, or "josh".
 * Sets res.locals.user, or answers 401.
 */
export const requireUser: RequestHandler = (req, res, next) => {
  let user: User | null = null;
  if (req.headers.authorization) {
    if (!hasAdminToken(req.headers.authorization)) {
      res.status(401).json({ error: "Wrong token" });
      return;
    }
    const name = String(req.headers["x-workout-user"] ?? process.env.WORKOUT_ADMIN_USER ?? "josh");
    user = findUser(name);
    if (!user) {
      res.status(404).json({ error: `No user ${name}` });
      return;
    }
  } else {
    user = cookieUser(req.headers.cookie);
  }
  if (!user) {
    res.status(401).json({ error: "Log in first" });
    return;
  }
  res.locals.user = user;
  next();
};
