import "./style.css";
import { heroOfTheDay } from "./heroes.js";

const API_URL = "/workout/api";

type Unit = "reps" | "breaths" | "steps" | "m";
type Side = "left" | "right";

/** A sequence slot at its ladder's current rung */
interface SequenceItem {
  ladderId: string;
  ladderName: string;
  label?: string;
  rung: number;
  rungCount: number;
  extraSide?: Side;
  exerciseId: string;
  name: string;
  weighted: boolean;
  timed: boolean;
  toFailure: boolean;
  sets?: number;
  reps?: number;
  repsMax?: number;
  seconds?: number;
  secondsMax?: number;
  unit?: Unit;
  perSide?: boolean;
  weight?: number;
  cue?: string;
}

interface Sequence {
  id: string;
  name: string;
  /** Usual length in minutes, from recent finished sessions; null until there are some */
  typicalMinutes: number | null;
  items: SequenceItem[];
}

interface Rung {
  exerciseId: string;
  sets?: number;
  reps?: number;
  repsMax?: number;
  seconds?: number;
  secondsMax?: number;
  unit?: Unit;
  perSide?: boolean;
  weight?: number;
  cue?: string;
}

interface Ladder {
  id: string;
  name: string;
  extraSide?: Side;
  currentRung: number;
  rungs: Rung[];
}

interface Exercise {
  id: string;
  name: string;
}

interface SessionSummary {
  id: number;
  sequence_id: string;
  sequence_name: string;
  date: string;
  created_at: string;
  finished_at: string | null;
  /** Start to Finish, in whole minutes */
  duration_minutes: number | null;
  word: string | null;
  effort: number | null;
  conscientiousness: number | null;
  total: number;
  done: number;
  skipped: number;
}

interface SessionItem {
  id: number;
  name: string;
  cue: string;
  label: string;
  target_sets: number | null;
  target_reps: number | null;
  target_reps_max: number | null;
  target_seconds: number | null;
  target_seconds_max: number | null;
  target_weight: number | null;
  unit: Unit;
  per_side: number;
  extra_side: Side | null;
  sets_done: number;
  skipped: number;
  weight: number | null;
  seconds: number | null;
  notes: string;
  exercise_id: string | null;
  /** The exercise's own rest after a set; null uses the workout's */
  rest_seconds: number | null;
  ladder_id: string | null;
  rung: number | null;
  weighted: number;
  timed: number;
  to_failure: number;
  hit_top: number;
  set_reps: (number | null)[];
  last_set_reps: (number | null)[];
  last_note: LatestNote | null;
  description: string;
  cues: string[];
}

interface PastNote {
  date: string;
  text: string;
}

interface LatestNote extends PastNote {
  count: number;
}

interface Session {
  id: number;
  sequence_id: string;
  sequence_name: string;
  date: string;
  notes: string;
  finished_at: string | null;
  word: string | null;
  effort: number | null;
  conscientiousness: number | null;
  last_session_note: LatestNote | null;
  /** Seconds of rest after a set; 0 means no rest timer */
  rest_seconds: number;
  items: SessionItem[];
}

interface WeekItem {
  sequenceId: string;
  name: string;
  optional: boolean;
  session: { id: number; finished: boolean; word: string | null; done: number; total: number } | null;
}

interface WeekDay {
  date: string;
  weekday: number;
  isToday: boolean;
  isPast: boolean;
  changed: boolean;
  items: WeekItem[];
  extras: {
    id: number;
    sequenceId: string;
    sequenceName: string;
    finished: boolean;
    word: string | null;
    done: number;
    total: number;
  }[];
}

interface Week {
  days: WeekDay[];
  progress: { sequenceId: string; name: string; target: number; done: number; minimum: number | null }[];
  minimumMet: boolean | null;
}

interface PlanItem {
  sequenceId: string;
  optional?: boolean;
}

const app = document.getElementById("app")!;

// --- API ---

// Reads give up after this long and fall back to what's saved on the phone; writes get
// longer, and the save queue retries them anyway
const READ_TIMEOUT_MS = 15000;
const WRITE_TIMEOUT_MS = 20000;

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`${status}`);
  }
}

const newRequestId = () =>
  crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/**
 * One request to the API. GETs are saved on the phone as they arrive (see readCache).
 * Writes carry an id so a retried one counts only once on the server.
 */
async function api<T>(path: string, init?: RequestInit & { requestId?: string; timeoutMs?: number }): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const controller = new AbortController();
  const timer = window.setTimeout(
    () => controller.abort(),
    init?.timeoutMs ?? (method === "GET" ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS)
  );
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...(method === "GET" ? {} : { "X-Request-Id": init?.requestId ?? newRequestId() }),
      },
    });
  } finally {
    clearTimeout(timer);
  }
  // Logged out (or the login expired): show the login screen, and leave the caller
  // waiting so its error handling doesn't paint over it
  if (res.status === 401 && path !== "/me") {
    me = null;
    forgetMe();
    void route();
    return new Promise<T>(() => {});
  }
  if (!res.ok) throw new HttpError(res.status);
  const data = (await res.json()) as T;
  if (method === "GET") writeCache(path, data);
  return data;
}

// --- Saved on the phone ---
// Every screen draws from the last copy it saw, so the app opens instantly with or
// without signal, then refreshes when the network answers. Kept per user.

const CACHE_PREFIX = "workout-cache:";
const cacheKey = (path: string) => `${CACHE_PREFIX}${me?.id ?? 0}:${path}`;

function readCache<T>(path: string): T | null {
  try {
    const raw = localStorage.getItem(cacheKey(path));
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeCache(path: string, data: unknown): void {
  if (!me) return;
  const value = JSON.stringify(data);
  try {
    localStorage.setItem(cacheKey(path), value);
  } catch {
    // Full: drop the other saved copies and try once more
    clearCache(cacheKey(path));
    try {
      localStorage.setItem(cacheKey(path), value);
    } catch {
      /* the app still works, just without this copy */
    }
  }
}

/** Removes saved copies for the current user (all but `keep`) */
function clearCache(keep?: string): void {
  const prefix = `${CACHE_PREFIX}${me?.id ?? 0}:`;
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(prefix) && k !== keep)
      .forEach((k) => localStorage.removeItem(k));
  } catch {
    /* nothing to clear */
  }
}

/** The network's answer, or the saved copy when the network fails or is too slow */
async function apiOrCache<T>(path: string): Promise<T> {
  try {
    return await api<T>(path);
  } catch (e) {
    const saved = readCache<T>(path);
    if (saved !== null) return saved;
    throw e;
  }
}

const sheetOpen = () => !!document.querySelector(".sheet-backdrop");

/**
 * Loads a screen's data and draws it. With a saved copy of everything, it draws at once
 * and again when fresh data arrives (only if it changed and canRedraw says it's safe).
 * Without one it shows Loading and waits. False if nothing could be drawn.
 */
async function loadScreen<T extends unknown[]>(
  paths: string[],
  draw: (data: T, redraw: boolean) => void,
  opts: { stillHere: () => boolean; canRedraw?: () => boolean; saved?: (path: string) => unknown; quiet?: boolean }
): Promise<boolean> {
  const saved = paths.map((p) => readCache(p) ?? opts.saved?.(p) ?? null);
  let drawn = false;
  if (saved.every((v) => v !== null)) {
    draw(saved as T, !!opts.quiet);
    drawn = true;
  } else if (!opts.quiet) {
    app.innerHTML = `<p class="loading">Loading…</p>`;
  }
  try {
    const fresh = await Promise.all(paths.map((p) => api(p)));
    if (!opts.stillHere()) return true;
    if (!drawn) draw(fresh as T, !!opts.quiet);
    else if (JSON.stringify(fresh) !== JSON.stringify(saved) && (opts.canRedraw?.() ?? !sheetOpen())) {
      draw(fresh as T, true);
    }
    return true;
  } catch {
    return drawn;
  }
}

// --- Save queue ---
// Every change is written to a queue on the phone first, then sent in order whenever
// there's signal, so nothing is lost at a gym with bad reception or if the app is closed.

interface QueuedWrite {
  id: string;
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}

const outboxKey = () => `workout-outbox:${me?.id ?? 0}`;

function readOutbox(): QueuedWrite[] {
  try {
    return JSON.parse(localStorage.getItem(outboxKey()) ?? "[]") as QueuedWrite[];
  } catch {
    return [];
  }
}

function writeOutbox(queue: QueuedWrite[]): void {
  try {
    if (queue.length) localStorage.setItem(outboxKey(), JSON.stringify(queue));
    else localStorage.removeItem(outboxKey());
  } catch {
    /* kept in memory for this visit */
  }
  outbox = queue;
}

let outbox: QueuedWrite[] = [];
let flushing = false;
let syncFailing = false;
let retryTimer = 0;
let retryDelay = 2000;

/** Whether any queued change touches this path (or anything under it) */
const pendingFor = (prefix: string) => outbox.some((w) => w.path === prefix || w.path.startsWith(`${prefix}/`));

function enqueue(method: string, path: string, body: Record<string, unknown> | null, id = newRequestId()): void {
  const queue = readOutbox();
  const last = queue[queue.length - 1];
  // Back-to-back edits of the same thing go out as one (not the one being sent right now)
  if (last && last.method === method && last.path === path && method !== "POST" && method !== "DELETE" && !(flushing && queue.length === 1)) {
    last.body = { ...(last.body ?? {}), ...(body ?? {}) };
  } else {
    queue.push({ id, method, path, body });
  }
  writeOutbox(queue);
  paintSyncStatus();
  void flushOutbox();
}

/** Sends queued changes in order; stops at the first one that can't go yet and retries later */
async function flushOutbox(): Promise<void> {
  if (flushing || !me) return;
  flushing = true;
  clearTimeout(retryTimer);
  try {
    for (let queue = readOutbox(); queue.length; queue = readOutbox()) {
      const next = queue[0];
      try {
        await api(next.path, {
          method: next.method,
          body: next.body ? JSON.stringify(next.body) : undefined,
          requestId: next.id,
        });
      } catch (e) {
        const status = e instanceof HttpError ? e.status : 0;
        // No signal, too slow, or the server's busy: keep it and try again later
        if (status === 0 || status >= 500 || status === 408 || status === 429) {
          syncFailing = true;
          retryTimer = window.setTimeout(() => void flushOutbox(), retryDelay);
          retryDelay = Math.min(retryDelay * 2, 30000);
          return;
        }
        // The server won't take it (e.g. the workout was deleted): drop it and move on
        console.warn("Dropped a change the server refused", next, status);
      }
      writeOutbox(readOutbox().filter((w) => w.id !== next.id));
      syncFailing = false;
      retryDelay = 2000;
    }
  } finally {
    flushing = false;
    paintSyncStatus();
  }
}

window.addEventListener("online", () => void flushOutbox());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void flushOutbox();
  else flushDebounced();
});
window.addEventListener("pagehide", flushDebounced);

/** The small "saved on your phone" note, in a workout's header and at the foot of home */
function paintSyncStatus(): void {
  const waiting = readOutbox().length;
  const text = waiting && syncFailing ? "Saved on your phone · syncs when there's signal" : "";
  const el = document.getElementById("save-status");
  if (el) {
    el.textContent = text;
    el.classList.remove("failed");
  }
  const note = document.getElementById("sync-note");
  if (note) {
    note.hidden = !waiting;
    note.textContent = waiting
      ? `${waiting} change${waiting === 1 ? "" : "s"} saved on your phone, waiting to sync`
      : "";
  }
}

/** Like api, but hands back the server's error message for forms to show */
async function send<T>(path: string, body: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(`${API_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return res.ok ? { ok: true, data } : { ok: false, error: data.error ?? "Something went wrong" };
  } catch {
    return { ok: false, error: "Couldn't reach the server. Check your connection." };
  }
}

// --- Accounts ---

interface Me {
  id: number;
  username: string;
}

/** Who's logged in on this device: undefined until checked, null when no one is */
let me: Me | null | undefined;

// Remembered so the app opens without waiting on the network; the server still checks
const ME_KEY = "workout-me";

function rememberMe(user: Me): void {
  try {
    localStorage.setItem(ME_KEY, JSON.stringify(user));
  } catch {
    /* asks again next time */
  }
}

function forgetMe(): void {
  try {
    localStorage.removeItem(ME_KEY);
  } catch {
    /* nothing saved */
  }
}

function savedMe(): Me | null {
  try {
    const user = JSON.parse(localStorage.getItem(ME_KEY) ?? "null") as Me | null;
    return user && typeof user.id === "number" ? user : null;
  } catch {
    return null;
  }
}

function renderLogin(mode: "login" | "signup" = "login"): void {
  const signup = mode === "signup";
  app.innerHTML = `
    <header class="home-header">
      <div>
        <h1>Workouts</h1>
        <p class="greeting">${signup ? "Make an account to start." : "Log in to see your workouts."}</p>
      </div>
    </header>
    <form class="account-form sticker" novalidate>
      <div class="account-tabs" role="tablist">
        <button type="button" role="tab" class="account-tab${signup ? "" : " on"}" data-mode="login" aria-selected="${!signup}">Log in</button>
        <button type="button" role="tab" class="account-tab${signup ? " on" : ""}" data-mode="signup" aria-selected="${signup}">Sign up</button>
      </div>
      <label class="account-field">
        <span>Username</span>
        <input name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required>
      </label>
      <label class="account-field">
        <span>Password</span>
        <input name="password" type="password" autocomplete="${signup ? "new-password" : "current-password"}" required>
      </label>
      ${signup ? `<p class="account-hint">Letters, numbers, - and _ for the username; 6+ characters for the password.</p>` : ""}
      <p class="account-error" role="alert" hidden></p>
      <button class="start account-go sticker">${signup ? "Sign up" : "Log in"}</button>
    </form>`;
  const form = app.querySelector<HTMLFormElement>(".account-form")!;
  form.querySelectorAll<HTMLButtonElement>(".account-tab").forEach((tab) =>
    tab.addEventListener("click", () => renderLogin(tab.dataset.mode as "login" | "signup"))
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const go = form.querySelector<HTMLButtonElement>(".account-go")!;
    const error = form.querySelector<HTMLElement>(".account-error")!;
    go.disabled = true;
    const result = await send<{ user: Me }>(signup ? "/register" : "/login", {
      username: form.username.value.trim(),
      password: form.password.value,
    });
    go.disabled = false;
    if (!result.ok) {
      error.hidden = false;
      error.textContent = result.error;
      return;
    }
    me = result.data.user;
    rememberMe(me);
    route();
  });
  form.querySelector<HTMLInputElement>("input")!.focus();
}

/** A one-time link to choose a password (how existing accounts get theirs) */
async function renderSetup(token: string): Promise<void> {
  app.innerHTML = `<p class="loading">Loading…</p>`;
  const res = await fetch(`${API_URL}/setup/${token}`).catch(() => null);
  const info = res && res.ok ? ((await res.json()) as { username: string }) : null;
  if (!info) {
    app.innerHTML = `
      <header class="home-header"><div><h1>Workouts</h1></div></header>
      <p class="empty">This link has expired or already been used.</p>
      <a class="link-button account-switch" href="#">Go to log in</a>`;
    return;
  }
  app.innerHTML = `
    <header class="home-header">
      <div>
        <h1>Workouts</h1>
        <p class="greeting">Choose a password for <strong>${escapeHtml(info.username)}</strong>.</p>
      </div>
    </header>
    <form class="account-form sticker" novalidate>
      <input type="text" name="username" autocomplete="username" value="${escapeHtml(info.username)}" hidden>
      <label class="account-field">
        <span>New password</span>
        <input name="password" type="password" autocomplete="new-password" required>
      </label>
      <p class="account-hint">At least 6 characters.</p>
      <p class="account-error" role="alert" hidden></p>
      <button class="start account-go sticker">Save and log in</button>
    </form>`;
  const form = app.querySelector<HTMLFormElement>(".account-form")!;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const go = form.querySelector<HTMLButtonElement>(".account-go")!;
    const error = form.querySelector<HTMLElement>(".account-error")!;
    go.disabled = true;
    const result = await send<{ user: Me }>(`/setup/${token}`, { password: form.password.value });
    go.disabled = false;
    if (!result.ok) {
      error.hidden = false;
      error.textContent = result.error;
      return;
    }
    me = result.data.user;
    rememberMe(me);
    // Drop the used token from the address bar and history
    history.replaceState(null, "", location.pathname);
    route();
  });
  form.querySelector<HTMLInputElement>('input[name="password"]')!.focus();
}

async function logOut(): Promise<void> {
  const waiting = readOutbox().length;
  if (waiting && !confirm(`${waiting} change${waiting === 1 ? " hasn't" : "s haven't"} synced yet and will be lost. Log out anyway?`)) {
    return;
  }
  await fetch(`${API_URL}/logout`, { method: "POST" }).catch(() => null);
  // Nothing of this account stays on the phone
  clearCache();
  writeOutbox([]);
  forgetMe();
  me = null;
  history.replaceState(null, "", location.pathname);
  route();
}

/** The workout on screen, kept on the phone as it changes so it survives bad signal */
let liveSession: Session | null = null;
/** Set when the workout on screen is changed here, so fresh server data doesn't redraw over it */
let liveSessionTouched = false;

/** Queues a change (it always succeeds: it's on the phone) and keeps the open workout saved */
async function save(path: string, body: Record<string, unknown>, method = "PATCH"): Promise<boolean> {
  if (liveSession && path.startsWith(`/sessions/${liveSession.id}`)) {
    liveSessionTouched = true;
    writeCache(`/sessions/${liveSession.id}`, { session: liveSession });
  }
  enqueue(method, path, body);
  return true;
}

const debounced = new Map<string, { timer: number; run: () => void }>();

function saveLater(key: string, path: string, body: Record<string, unknown>, method = "PATCH"): void {
  clearTimeout(debounced.get(key)?.timer);
  const run = () => {
    debounced.delete(key);
    void save(path, body, method);
  };
  debounced.set(key, { timer: window.setTimeout(run, 600), run });
}

/** Typing that hasn't been saved yet goes into the queue now (the app is closing or hiding) */
function flushDebounced(): void {
  for (const { timer, run } of [...debounced.values()]) {
    clearTimeout(timer);
    run();
  }
}

// --- Formatting ---

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function localToday(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function formatDate(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  if (dateStr === localToday()) return "Today";
  return `${DAYS[date.getDay()]} ${MONTHS[m - 1]} ${d}`;
}

function dayNumber(dateStr: string): number {
  return Number(dateStr.slice(8));
}

function formatDuration(from: number, to: number | null): string {
  const minutes = from >= 60 && from % 60 === 0 && (to === null || to % 60 === 0);
  if (minutes) return `${from / 60}${to ? `–${to / 60}` : ""} min`;
  return `${from}${to ? `–${to}` : ""}s`;
}

interface Target {
  sets: number | null;
  reps: number | null;
  repsMax: number | null;
  seconds: number | null;
  secondsMax: number | null;
  weight: number | null;
  unit: Unit;
  perSide: boolean;
  extraSide: Side | null;
  toFailure: boolean;
}

const UNIT_SUFFIX: Record<Unit, string> = { reps: "", breaths: " breaths", steps: " steps", m: "m" };

/** e.g. "3 × 8–12", "2 × 20–30s/side (+1 R)", "4 × 5 breaths", "2 sets to failure" */
function targetText(t: Target): string {
  let each = "";
  if (t.reps) each = `${t.reps}${t.repsMax ? `–${t.repsMax}` : ""}${UNIT_SUFFIX[t.unit]}`;
  else if (t.seconds) each = formatDuration(t.seconds, t.secondsMax);
  if (each && t.perSide) each += t.unit === "steps" ? " each way" : "/side";

  let text = "";
  if (t.sets && each) text = `${t.sets} × ${each}`;
  else if (t.sets === 1 && t.toFailure) text = "1 set";
  else if (t.sets) text = `${t.sets} sets`;
  else text = t.reps && t.unit === "reps" ? `${each} reps` : each;
  if (t.extraSide) text += ` (+1 ${t.extraSide === "left" ? "L" : "R"})`;
  if (t.weight) text += ` @ ${t.weight} lb`;
  if (t.toFailure) text = `${text ? `${text} ` : ""}to failure`;
  return text;
}

function rungTarget(r: Rung, extras: { extraSide?: Side; toFailure?: boolean }): string {
  return targetText({
    sets: r.sets ?? null,
    reps: r.reps ?? null,
    repsMax: r.repsMax ?? null,
    seconds: r.seconds ?? null,
    secondsMax: r.secondsMax ?? null,
    weight: r.weight ?? null,
    unit: r.unit ?? "reps",
    perSide: !!r.perSide,
    extraSide: extras.extraSide ?? null,
    toFailure: !!extras.toFailure,
  });
}

function sessionTarget(item: SessionItem): string {
  return targetText({
    sets: item.target_sets,
    reps: item.target_reps,
    repsMax: item.target_reps_max,
    seconds: item.target_seconds,
    secondsMax: item.target_seconds_max,
    weight: item.target_weight,
    unit: item.unit,
    perSide: !!item.per_side,
    extraSide: item.extra_side,
    toFailure: !!item.to_failure,
  });
}

function exerciseCount(n: number): string {
  return `${n} exercise${n === 1 ? "" : "s"}`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function parseNumber(value: string): number | null {
  const n = parseFloat(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Sets to tick: the target (a single check if none), plus the extra set on a biased side */
function totalSets(item: SessionItem): number {
  return Math.max(item.target_sets ?? 1, 1) + (item.extra_side ? 1 : 0);
}

function isDone(item: SessionItem): boolean {
  return !item.skipped && item.sets_done >= totalSets(item);
}

// --- Whimsy ---

const CHEERS = ["Nice!", "Crushed it", "Yesss", "Done!", "Beast", "Smooth", "Hot dog!", "Boom"];

function cheerFor(item: SessionItem): string {
  return CHEERS[item.id % CHEERS.length];
}

function stampText(item: SessionItem): string {
  if (item.skipped) return "Not today";
  return isDone(item) ? cheerFor(item) : "";
}

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return "Up late, night owl?";
  if (hour < 11) return "Morning, sunshine.";
  if (hour < 14) return "Lunchtime lift?";
  if (hour < 18) return "Afternoon, champ.";
  return "Evening, legend.";
}

const CONFETTI_COLORS = ["#ff6f4f", "#ffd84a", "#7be0a0", "#8f7bff", "#4fc3ff"];

function confetti(from: HTMLElement, count = 18): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const rect = from.getBoundingClientRect();
  for (let i = 0; i < count; i++) {
    const bit = document.createElement("span");
    bit.className = "confetti";
    bit.style.left = `${rect.left + rect.width / 2}px`;
    bit.style.top = `${rect.top + rect.height / 2}px`;
    bit.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
    const angle = Math.random() * Math.PI * 2;
    const distance = 60 + Math.random() * 110;
    bit.style.setProperty("--dx", `${Math.cos(angle) * distance}px`);
    bit.style.setProperty("--dy", `${Math.sin(angle) * distance - 40}px`);
    bit.style.setProperty("--spin", `${Math.random() * 720 - 360}deg`);
    document.body.appendChild(bit);
    bit.addEventListener("animationend", () => bit.remove());
  }
}

// --- Self-ratings out of 5 ---

const RATINGS = [
  { field: "effort", label: "Effort" },
  { field: "conscientiousness", label: "Conscientiousness" },
] as const;
type RatingField = (typeof RATINGS)[number]["field"];

/** e.g. "Effort ★4 · Conscientiousness ★5" as HTML, leaving out ones not given; each pair stays on one line */
/** "34 min" or "1h 05m" */
function minutesText(total: number): string {
  if (total < 60) return `${total} min`;
  return `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, "0")}m`;
}

function ratingsText(r: { effort: number | null; conscientiousness: number | null }): string {
  return RATINGS.filter(({ field }) => r[field] !== null)
    .map(({ field, label }) => `<span class="rating-pair">${label} ★${r[field]}</span>`)
    .join(" · ");
}

// --- Words for how a session went ---
// A dozen are drawn each time from across the range, so there's always one that fits

const WORD_GROUPS: string[][] = [
  // Flying
  ["Electric", "Unstoppable", "Rocket-fuelled", "Thunderous", "Supernova", "Turbo", "Main character", "Volcanic", "Legendary", "Lightning in a bottle"],
  // Solid
  ["Crisp", "Dialed", "Clockwork", "Shipshape", "Sturdy", "Buttoned-up", "Even-keeled", "No-drama", "Workmanlike", "Squared away"],
  // Smooth
  ["Buttery", "Silky", "Floaty", "Velvet", "Gliding", "Liquid", "Swan-like", "Frictionless", "Effortless", "Flowy"],
  // Meh
  ["Meh", "Lukewarm", "Beige", "Foggy", "Clunky", "Half-baked", "Off-key", "Static-y", "Bleh", "Unremarkable"],
  // Tough
  ["Spicy", "Gritty", "Gnarly", "Character-building", "Molten", "Uphill", "Grindy", "Swampy", "Hard-won", "Sweaty"],
  // Tired
  ["Noodly", "Running on fumes", "Zombie", "Jelly-legged", "Potato", "Molasses", "Low battery", "Snoozy", "Sluggish", "Creaky"],
  // Short
  ["Snack-sized", "Espresso shot", "Speedrun", "Drive-by", "Pocket-sized", "Tiny but mighty", "Zip-zap", "Express", "Bite-sized", "Blink-and-done"],
  // Careful
  ["Tender", "Bubble-wrapped", "Tiptoe", "Kid gloves", "Rusty", "Stiff", "Easy does it", "Gentle", "Babying it", "Achy"],
  // Fun
  ["Groovy", "Disco", "Giggly", "Jazzy", "Sunny", "Puppyish", "Confetti", "Bouncy", "Cha-cha", "Sparkly"],
  // Out there
  ["Cosmic", "Feral", "Gremlin", "Haunted", "Unhinged", "Wonky", "Kaleidoscope", "Spaghetti", "Squirrelly", "Interpretive dance"],
  // Focused
  ["Laser", "Monk mode", "Surgical", "Meditative", "Deliberate", "Precise", "Quiet", "Locked-in", "Intentional", "Zen"],
];

function pickWords(count = 12): string[] {
  const shuffle = <T,>(list: T[]) => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };
  const groups = WORD_GROUPS.map(shuffle);
  const picked: string[] = [];
  // Round-robin across the groups so every kind of day is represented
  for (let round = 0; picked.length < count; round++) {
    for (const group of shuffle(groups)) {
      if (picked.length < count && group[round]) picked.push(group[round]);
    }
  }
  return shuffle(picked);
}

// --- Sheet (a sticker that slides up for picking things) ---

function openSheet(
  title: string,
  body: string,
  onOpen: (sheet: HTMLElement, close: () => void) => void,
  onClose?: () => void
): void {
  const backdrop = document.createElement("div");
  backdrop.className = "sheet-backdrop";
  backdrop.innerHTML = `
    <div class="sheet sticker" role="dialog" aria-label="${escapeHtml(title)}">
      <div class="sheet-head">
        <h2 class="sheet-title">${escapeHtml(title)}</h2>
        <button class="sheet-close" aria-label="Close">×</button>
      </div>
      ${body}
    </div>`;
  const close = () => {
    backdrop.remove();
    onClose?.();
  };
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.querySelector(".sheet-close")!.addEventListener("click", close);
  document.body.appendChild(backdrop);
  onOpen(backdrop.querySelector(".sheet")!, close);
}

// --- Home ---

const TRASH_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none"
  stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>`;

const EDIT_ICON = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none"
  stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>`;

const SHORT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

type PillItem = { sequenceId: string; name: string; optional: boolean; session: WeekItem["session"]; extra?: boolean };

/** One session on a day of the week: tap to start it, or to reopen it once begun */
function sessionPill(item: PillItem, day: WeekDay): string {
  const s = item.session;
  const state = s?.finished
    ? "done"
    : s
      ? "started"
      : day.isPast
        ? "missed"
        : item.optional
          ? "optional"
          : "";
  const status = s?.finished
    ? `<span class="pill-status">✓</span>`
    : s
      ? `<span class="pill-status">${s.done}/${s.total}</span>`
      : "";
  const body = `<span class="pill-name">${escapeHtml(item.name)}</span>${status}`;
  // Nothing to open for a past day that was skipped
  if (state === "missed") return `<span class="session-pill missed">${body}</span>`;
  const href = s ? `#session-${s.id}` : `#sequence-${encodeURIComponent(item.sequenceId)}`;
  // Planned sessions not yet begun can be dragged to another day
  const drag = !s && !item.extra ? ` data-drag-from="${day.date}" data-sequence="${escapeHtml(item.sequenceId)}" draggable="false"` : "";
  return `<a class="session-pill ${state}${item.extra ? " extra" : ""}" href="${href}"${drag}>${body}</a>`;
}

function dayTitle(day: WeekDay): string {
  return day.isToday ? "Today" : formatDate(day.date);
}

function heroCard(): string {
  const hero = heroOfTheDay();
  if (!hero) return "";
  return `
    <figure class="hero">
      <img class="hero-face" src="${hero.face}" alt="${escapeHtml(hero.name)}" width="96" height="96" />
      <figcaption class="hero-name">${escapeHtml(hero.name)}</figcaption>
    </figure>`;
}

// Home opens on just today; tapping it shows the week around it (kept while the app is open)
let weekOpen = false;

/** The date this many days from a YYYY-MM-DD date */
function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const LATEST_WEEK = "/week:latest";

async function renderHome(keepScroll = false): Promise<void> {
  const today = localToday();
  // Three days back, today, three days ahead
  const weekPath = `/week?today=${today}&start=${shiftDate(today, -3)}`;
  const drawn = await loadScreen<[{ sequences: Sequence[] }, { sessions: SessionSummary[] }, { week: Week }, { reports: PainReport[] }]>(
    ["/sequences", "/sessions", weekPath, "/pain?limit=100"],
    ([{ sequences }, { sessions }, { week }, { reports }], redraw) => {
      writeCache(LATEST_WEEK, { week });
      paintHome(today, sequences, sessions, week, reports, keepScroll || redraw);
    },
    {
      stillHere: () => !location.hash.replace("#", ""),
      canRedraw: () => !sheetOpen() && !drag,
      quiet: keepScroll,
      // A new day without a saved week: use the last one if it covers today
      saved: (path) => {
        if (path !== weekPath) return null;
        const last = readCache<{ week: Week }>(LATEST_WEEK)?.week;
        if (!last?.days.some((d) => d.date === today)) return null;
        return {
          week: { ...last, days: last.days.map((d) => ({ ...d, isToday: d.date === today, isPast: d.date < today })) },
        };
      },
    }
  );
  if (!drawn) app.innerHTML = `<p class="loading">Couldn't load workouts. Check your connection and reopen.</p>`;
}

function paintHome(
  today: string,
  sequences: Sequence[],
  sessions: SessionSummary[],
  week: Week,
  pains: PainReport[],
  keepScroll: boolean
): void {
  const scrollY = window.scrollY;
  const allDays = week.days;

  const usual = new Map(sequences.map((s) => [s.id, s.typicalMinutes]));
  // What's still ahead that day, from how long each planned session usually takes
  const dayEstimate = (d: WeekDay): string => {
    if (d.isPast) return "";
    const known = d.items
      .filter((i) => !i.optional && !i.session?.finished)
      .map((i) => usual.get(i.sequenceId))
      .filter((m): m is number => typeof m === "number");
    if (!known.length) return "";
    const text = minutesText(known.reduce((a, b) => a + b, 0));
    return `<span class="week-time" aria-label="About ${text}">~${text}</span>`;
  };

  const dayRow = (d: WeekDay) => {
      const pills: PillItem[] = [
        ...d.items,
        ...d.extras.map((e) => ({
          sequenceId: e.sequenceId,
          name: e.sequenceName,
          optional: false,
          session: { id: e.id, finished: e.finished, word: e.word, done: e.done, total: e.total },
          extra: true,
        })),
      ];
      const content = pills.length
        ? pills.map((p) => sessionPill(p, d)).join("")
        : `<span class="rest">${d.isPast ? "Nothing" : "Rest"}</span>`;
      return `
        <div class="week-row${d.isToday ? " today" : ""}${d.isPast ? " past" : ""}"${d.isPast ? "" : ` data-drop="${d.date}"`}>
          <button class="week-day" aria-label="${d.isToday ? "Show or hide the rest of the week" : formatDate(d.date)}">
            <span class="week-dow">${d.isToday ? "Today" : SHORT_DAYS[d.weekday]}</span>
            <span class="week-date">${dayNumber(d.date)}${d.isToday ? `<span class="week-chevron" aria-hidden="true">▾</span>` : ""}</span>
            ${dayEstimate(d)}
          </button>
          <div class="week-sessions">${content}</div>
          ${d.isPast ? "" : `<button class="week-edit" data-date="${d.date}" aria-label="Change ${dayTitle(d)}">${EDIT_ICON}</button>`}
        </div>`;
  };

  const rows = allDays.map(dayRow).join("");

  const infoLine = (s: SessionSummary) =>
    // Under a minute means it was logged after the fact, not timed
    [s.duration_minutes ? `<span class="rating-pair">${minutesText(s.duration_minutes)}</span>` : "", ratingsText(s)]
      .filter(Boolean)
      .join(" · ");

  // Only reports as far back as the Log's oldest session, when the Log is cut off
  const oldest = sessions.length >= 30 ? sessions[sessions.length - 1].date : "";
  const painRow = (r: PainReport) => `
        <div class="log-row pain-row">
          <button class="history-row pain-entry" aria-label="Pain: ${escapeHtml(r.area)} on ${formatDate(r.date)}. Open report pain">
            <span class="history-date">${formatDate(r.date)}</span>
            <span class="pain-entry-what"><span class="pain-entry-icon" aria-hidden="true"></span>${escapeHtml(r.area)}${
              r.intensity ? ` <span class="pain-stars">${"★".repeat(r.intensity)}</span>` : ""
            }${r.note ? `<span class="pain-entry-note">${escapeHtml(r.note)}</span>` : ""}</span>
          </button>
        </div>`;
  const entries = [
    ...sessions.map((s) => ({ date: s.date, at: s.created_at, session: s, pain: null as PainReport | null })),
    ...pains.filter((r) => r.date >= oldest).map((r) => ({ date: r.date, at: r.reportedAt, session: null, pain: r })),
  ].sort((a, b) => (a.date === b.date ? b.at.localeCompare(a.at) : b.date.localeCompare(a.date)));

  const history = entries.length
    ? entries
        .map(({ session: s, pain }) => {
          if (!s) return painRow(pain!);
          const skipped = s.skipped ? `, ${s.skipped} skipped` : "";
          return `
        <div class="log-row">
          <a class="history-row${s.finished_at ? " complete" : ""}" href="#session-${s.id}">
            <span class="history-date">${formatDate(s.date)}</span>
            <span class="history-name">${escapeHtml(s.sequence_name)}${
              s.finished_at && s.word ? `<span class="history-word">${escapeHtml(s.word)}</span>` : ""
            }${infoLine(s) ? `<span class="history-ratings">${infoLine(s)}</span>` : ""}</span>
            ${s.finished_at && s.word ? "" : `<span class="history-count">${s.done}/${s.total}${skipped}</span>`}
          </a>
          <button class="log-trash" data-delete="${s.id}" aria-label="Delete ${escapeHtml(s.sequence_name)} on ${formatDate(s.date)}">${TRASH_ICON}</button>
        </div>`;
        })
        .join("")
    : `<p class="empty">Nothing yet. Your first workout will land here.</p>`;

  app.innerHTML = `
    <header class="home-header">
      <div>
        <h1>Workouts</h1>
        <p class="greeting">${greeting()}</p>
      </div>
      ${heroCard()}
    </header>
    ${
      sequences.length
        ? ""
        : `<p class="setup-note sticker">Your workouts aren't set up yet. Once they are, your week fills in here.</p>`
    }
    <section>
      <h2 id="week-heading">${weekOpen ? "This week" : "Today"}</h2>
      <div class="week-list sticker${weekOpen ? "" : " collapsed"}">${rows}</div>
    </section>
    <a class="crew-link sticker" href="#crew">
      <span><strong>Everyone</strong><span class="crew-link-sub">See when everybody worked out</span></span>
      <span class="crew-link-arrow" aria-hidden="true">›</span>
    </a>
    <section>
      <h2>Log</h2>
      ${sessions.length ? `<div class="history sticker">${history}</div>` : history}
    </section>
    <footer class="account-footer">
      <p id="sync-note" class="sync-note" hidden></p>
      Logged in as <strong>${escapeHtml(me?.username ?? "")}</strong> · <button id="log-out" class="link-button">Log out</button>
    </footer>
  `;
  paintSyncStatus();
  document.getElementById("log-out")!.addEventListener("click", () => void logOut());
  if (keepScroll) window.scrollTo(0, scrollY);

  app.querySelectorAll<HTMLButtonElement>(".pain-entry").forEach((btn) => btn.addEventListener("click", openPainSheet));

  // Two taps to delete, like inside a session
  app.querySelectorAll<HTMLButtonElement>(".log-trash").forEach((btn) => {
    let timer = 0;
    btn.addEventListener("click", async () => {
      if (!btn.classList.contains("armed")) {
        btn.classList.add("armed");
        btn.textContent = "Delete?";
        timer = window.setTimeout(() => {
          btn.classList.remove("armed");
          btn.innerHTML = TRASH_ICON;
        }, 3000);
        return;
      }
      clearTimeout(timer);
      btn.disabled = true;
      try {
        await api(`/sessions/${btn.dataset.delete}`, { method: "DELETE" });
        renderHome();
      } catch {
        btn.disabled = false;
        alert("Couldn't delete it. Check your connection.");
      }
    });
  });


  // Tapping a day's blank space opens or folds the rest of the week;
  // sessions still open and the pencil still edits
  const weekList = app.querySelector<HTMLElement>(".week-list")!;
  weekList.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (!target.closest(".week-row") || target.closest(".session-pill, .week-edit")) return;
    weekOpen = !weekOpen;
    weekList.classList.toggle("collapsed", !weekOpen);
    document.getElementById("week-heading")!.textContent = weekOpen ? "This week" : "Today";
  });

  app.querySelectorAll<HTMLButtonElement>(".week-edit").forEach((btn) => {
    btn.addEventListener("click", () => {
      const day = allDays.find((d) => d.date === btn.dataset.date)!;
      openDaySheet(day, sequences);
    });
  });

  app.querySelectorAll<HTMLElement>("[data-drag-from]").forEach(bindDrag);
}

// --- Dragging sessions between days ---
// Press and hold a session to pick it up, then drop it on another day. A quick tap
// still opens it, and a swipe still scrolls, since only a held press starts a drag.

const HOLD_MS = 350;
const MOVE_TOLERANCE = 8;

let press: { pill: HTMLElement; x: number; y: number; timer: number } | null = null;
let drag: {
  pill: HTMLElement;
  ghost: HTMLElement;
  dx: number;
  dy: number;
  x: number;
  y: number;
  target: HTMLElement | null;
  frame: number;
} | null = null;
let suppressClick = false;

function bindDrag(pill: HTMLElement): void {
  pill.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || drag) return;
    const x = e.clientX;
    const y = e.clientY;
    press = { pill, x, y, timer: window.setTimeout(() => startDrag(pill, x, y), HOLD_MS) };
  });
  // No long-press menu, link preview or the browser's own link dragging
  pill.addEventListener("contextmenu", (e) => e.preventDefault());
  pill.addEventListener("dragstart", (e) => e.preventDefault());
  pill.addEventListener("click", (e) => {
    if (suppressClick) {
      e.preventDefault();
      suppressClick = false;
    }
  });
}

function cancelPress(): void {
  if (press) clearTimeout(press.timer);
  press = null;
}

function startDrag(pill: HTMLElement, x: number, y: number): void {
  press = null;
  const rect = pill.getBoundingClientRect();
  const ghost = pill.cloneNode(true) as HTMLElement;
  ghost.classList.add("drag-ghost");
  ghost.style.width = `${rect.width}px`;
  ghost.style.left = `${rect.left}px`;
  ghost.style.top = `${rect.top}px`;
  document.body.appendChild(ghost);
  pill.classList.add("drag-source");
  document.body.classList.add("dragging");
  navigator.vibrate?.(12);
  drag = { pill, ghost, dx: x - rect.left, dy: y - rect.top, x, y, target: null, frame: 0 };
  updateDrag();
  drag.frame = requestAnimationFrame(autoScroll);
}

function dropTargetAt(x: number, y: number): HTMLElement | null {
  const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop]") ?? null;
  return row && row.dataset.drop !== drag?.pill.dataset.dragFrom ? row : null;
}

function updateDrag(): void {
  if (!drag) return;
  drag.ghost.style.left = `${drag.x - drag.dx}px`;
  drag.ghost.style.top = `${drag.y - drag.dy}px`;
  const target = dropTargetAt(drag.x, drag.y);
  if (target !== drag.target) {
    drag.target?.classList.remove("drop-target");
    target?.classList.add("drop-target");
    drag.target = target;
  }
}

// Scroll the page when dragging near the top or bottom edge
function autoScroll(): void {
  if (!drag) return;
  const edge = 70;
  const speed = drag.y < edge ? -(edge - drag.y) / 5 : drag.y > innerHeight - edge ? (drag.y - (innerHeight - edge)) / 5 : 0;
  if (speed) {
    scrollBy(0, speed);
    updateDrag();
  }
  drag.frame = requestAnimationFrame(autoScroll);
}

async function endDrag(drop: boolean): Promise<void> {
  if (!drag) return;
  const { pill, ghost, target, frame } = drag;
  drag = null;
  cancelAnimationFrame(frame);
  ghost.remove();
  pill.classList.remove("drag-source");
  target?.classList.remove("drop-target");
  document.body.classList.remove("dragging");
  // The pointerup that ends a drag would otherwise also count as a tap
  suppressClick = true;
  setTimeout(() => (suppressClick = false), 400);
  if (!drop || !target) return;
  try {
    await api("/days/move", {
      method: "POST",
      body: JSON.stringify({ from: pill.dataset.dragFrom, to: target.dataset.drop, sequenceId: pill.dataset.sequence }),
    });
  } catch {
    alert("Couldn't move it. Check your connection.");
  }
  renderHome();
}

document.addEventListener("pointermove", (e) => {
  if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > MOVE_TOLERANCE) cancelPress();
  if (drag) {
    drag.x = e.clientX;
    drag.y = e.clientY;
    updateDrag();
  }
});
document.addEventListener("pointerup", () => {
  cancelPress();
  endDrag(true);
});
document.addEventListener("pointercancel", () => {
  cancelPress();
  endDrag(false);
});
// While dragging, a finger moving shouldn't scroll the page
document.addEventListener(
  "touchmove",
  (e) => {
    if (drag) e.preventDefault();
  },
  { passive: false }
);

/**
 * Remove or add sessions on one day (moving is done by dragging). The sheet stays
 * open and updates in place, with the week refreshing behind it.
 */
function openDaySheet(day: WeekDay, sequences: Sequence[]): void {
  // The day's plan, kept here so several changes in a row build on each other
  const items = day.items.map((i) => ({
    sequenceId: i.sequenceId,
    optional: i.optional,
    name: i.name,
    started: !!i.session,
  }));
  const options = sequences
    .map((s) => `<button class="sheet-option" data-add="${escapeHtml(s.id)}">${escapeHtml(s.name)}</button>`)
    .join("");

  openSheet(
    dayTitle(day),
    `<div class="edit-items"></div>
     <p class="sheet-label">To move a session, hold it in the week and drag it to another day.</p>
     <p class="sheet-label add-label">Add a session</p>
     <div class="sheet-options">${options}</div>`,
    (sheet) => {
      const list = sheet.querySelector<HTMLElement>(".edit-items")!;
      let busy = false;

      const save = async (next: typeof items, failure: string): Promise<boolean> => {
        if (busy) return false;
        busy = true;
        try {
          const plan: PlanItem[] = next.map(({ sequenceId, optional }) => ({ sequenceId, optional }));
          await api(`/days/${day.date}`, { method: "PUT", body: JSON.stringify({ items: plan }) });
          items.splice(0, items.length, ...next);
          renderList();
          renderHome();
          return true;
        } catch {
          alert(failure);
          return false;
        } finally {
          busy = false;
        }
      };

      const renderList = () => {
        // Sessions already begun stay put
        const editable = items.map((item, index) => ({ item, index })).filter(({ item }) => !item.started);
        list.innerHTML = editable.length
          ? editable
              .map(
                ({ item, index }) => `
            <div class="edit-item">
              <span class="edit-name">${escapeHtml(item.name)}</span>
              <button class="remove-session" data-remove="${index}">Remove</button>
            </div>`
              )
              .join("")
          : `<p class="sheet-label">Nothing planned to remove.</p>`;
        list.querySelectorAll<HTMLButtonElement>("[data-remove]").forEach((btn) => {
          btn.addEventListener("click", () => {
            btn.disabled = true;
            save(
              items.filter((_, i) => i !== Number(btn.dataset.remove)),
              "Couldn't remove it. Check your connection."
            ).then((ok) => {
              if (!ok) btn.disabled = false;
            });
          });
        });
      };
      renderList();

      sheet.querySelectorAll<HTMLButtonElement>("[data-add]").forEach((opt) => {
        opt.addEventListener("click", () => {
          const seq = sequences.find((s) => s.id === opt.dataset.add)!;
          save(
            [...items, { sequenceId: seq.id, optional: false, name: seq.name, started: false }],
            "Couldn't add it. Check your connection."
          );
        });
      });
    }
  );
}

// --- Sequence preview ---

/** On the preview, the rung chip opens the ladder so you can pick today's rung */
/**
 * Runs of consecutive superset exercises (A1, A2, ...) grouped by their letter; everything
 * else stands alone. A lone A1 isn't a superset.
 */
function groupSupersets<T extends { label?: string | null }>(items: T[]): { letter: string | null; items: T[] }[] {
  const groups: { letter: string | null; items: T[] }[] = [];
  for (const item of items) {
    const letter = (item.label ?? "").match(/^([A-Z])\d$/)?.[1] ?? null;
    const last = groups[groups.length - 1];
    if (letter && last?.letter === letter) last.items.push(item);
    else groups.push({ letter, items: [item] });
  }
  return groups.flatMap((g) => (g.letter && g.items.length < 2 ? g.items.map((i) => ({ letter: null, items: [i] })) : [g]));
}

/** "Superset A · A1 → A2, then rest" */
function supersetHead(letter: string, items: { label?: string | null }[]): string {
  return `
    <div class="superset-head">
      <span class="superset-tag">Superset ${letter}</span>
      <span class="superset-how">${items.map((i) => escapeHtml(i.label ?? "")).join(" → ")}, then rest. Repeat.</span>
    </div>`;
}

function rungChip(item: SequenceItem): string {
  if (item.rungCount < 2) return "";
  return `<button class="rung-chip ladder-open" data-ladder="${escapeHtml(item.ladderId)}">Rung ${item.rung}/${item.rungCount} ▸</button>`;
}

/**
 * The rungs of a ladder to pick from. By default picking sets the ladder's rung; during a
 * workout, `choose` swaps the exercise in place instead and `current` is the one being done.
 */
function openLadderSheet(
  ladder: Ladder,
  exercises: Exercise[],
  onChange: () => void,
  during?: { current: number; choose: (rung: number) => Promise<unknown> }
): void {
  const nameOf = (id: string) => exercises.find((e) => e.id === id)?.name ?? id;
  const current = during?.current ?? ladder.currentRung;
  const rows = ladder.rungs
    .map((r, i) => {
      const n = i + 1;
      return `
      <button class="rung-option${n === current ? " current" : ""}" data-rung="${n}">
        <span class="rung-number">${n}</span>
        <span class="rung-body">
          <span class="rung-name">${escapeHtml(nameOf(r.exerciseId))}</span>
          <span class="rung-target">${rungTarget(r, { extraSide: ladder.extraSide })}</span>
          ${n === current ? `<span class="rung-note">${during ? "doing now" : "current"}</span>` : ""}
        </span>
      </button>`;
    })
    .join("");
  openSheet(
    `${ladder.name} ladder`,
    `<p class="sheet-label">${
      during
        ? "Switch what you're doing right now. Sets you've ticked stay ticked, and it becomes your rung for next time."
        : "Move up when you hit the top of the range two sessions in a row with good position."
    }</p>
     <div class="rungs">${rows}</div>`,
    (sheet, close) => {
      sheet.querySelectorAll<HTMLButtonElement>("[data-rung]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const rung = Number(btn.dataset.rung);
          if (rung === current) return close();
          btn.disabled = true;
          try {
            if (during) await during.choose(rung);
            else await api(`/ladders/${ladder.id}/rung`, { method: "PUT", body: JSON.stringify({ rung }) });
            close();
            onChange();
          } catch {
            btn.disabled = false;
            alert("Couldn't change the rung. Check your connection.");
          }
        });
      });
    }
  );
}

async function renderPreview(sequenceId: string): Promise<void> {
  const drawn = await loadScreen<[{ sequences: Sequence[] }]>(
    ["/sequences"],
    ([{ sequences }], redraw) => paintPreview(sequenceId, sequences, redraw),
    { stillHere: () => location.hash === `#sequence-${encodeURIComponent(sequenceId)}` || location.hash === `#sequence-${sequenceId}` }
  );
  if (!drawn) app.innerHTML = `<p class="loading">Couldn't load this workout. <a href="#">Back</a></p>`;
}

function paintPreview(sequenceId: string, sequences: Sequence[], keepScroll: boolean): void {
  const scrollY = window.scrollY;
  const sequence = sequences.find((s) => s.id === sequenceId);
  if (!sequence) {
    app.innerHTML = `<p class="loading">That workout isn't around anymore. <a href="#">Back</a></p>`;
    return;
  }

  const row = (item: SequenceItem) => {
    const target = rungTarget(item, item);
    return `
      <li class="preview-item">
        ${item.label ? `<span class="label-tag">${escapeHtml(item.label)}</span>` : ""}
        <span class="preview-name">${escapeHtml(item.name)}</span>
        ${target ? `<span class="target">${target}</span>` : ""}
        ${rungChip(item)}
      </li>`;
  };
  // Supersets sit together under one bracket
  const rows = groupSupersets(sequence.items)
    .map((g) =>
      g.letter
        ? `<li class="preview-superset">${supersetHead(g.letter, g.items)}<ol>${g.items.map(row).join("")}</ol></li>`
        : g.items.map(row).join("")
    )
    .join("");

  app.innerHTML = `
    <header class="session-header">
      <a class="back" href="#" aria-label="Back">‹</a>
      <div class="session-title">
        <h1>${escapeHtml(sequence.name)}</h1>
        <p>${exerciseCount(sequence.items.length)}${
          sequence.typicalMinutes ? ` · usually about ${minutesText(sequence.typicalMinutes)}` : ""
        }</p>
      </div>
    </header>
    <ol class="preview sticker">${rows}</ol>
    <button id="start" class="start sticker">Start</button>
  `;

  // Picking a rung updates the preview, so Start gives exactly what's shown
  app.querySelectorAll<HTMLButtonElement>(".ladder-open").forEach((chip) => {
    chip.addEventListener("click", async () => {
      chip.disabled = true;
      try {
        const [{ ladders }, { exercises }] = await Promise.all([
          apiOrCache<{ ladders: Ladder[] }>("/ladders"),
          apiOrCache<{ exercises: Exercise[] }>("/exercises"),
        ]);
        const ladder = ladders.find((l) => l.id === chip.dataset.ladder);
        if (ladder) {
          openLadderSheet(ladder, exercises, async () => {
            const y = scrollY;
            await renderPreview(sequenceId);
            scrollTo(0, y);
          });
        }
      } catch {
        alert("Couldn't load the ladder. Check your connection.");
      }
      chip.disabled = false;
    });
  });

  if (keepScroll) window.scrollTo(0, scrollY);

  const startBtn = document.getElementById("start") as HTMLButtonElement;
  startBtn.addEventListener("click", async () => {
    startBtn.disabled = true;
    startBtn.textContent = "Starting…";
    try {
      // Safe to retry: the server reopens today's session for this workout rather than making two
      const { session } = await api<{ session: Session }>("/sessions", {
        method: "POST",
        body: JSON.stringify({ sequenceId: sequence.id, date: localToday() }),
        timeoutMs: 30000,
      });
      // Saved on the phone, so the workout opens at once and works from here on without signal
      writeCache(`/sessions/${session.id}`, { session });
      // Replace so Back from the session goes home, not to the preview
      location.replace(`#session-${session.id}`);
    } catch {
      startBtn.disabled = false;
      startBtn.textContent = "Start";
      alert("Starting a workout needs a bit of signal. Once it's started, everything saves without it.");
    }
  });
}

// --- Session ---

function renderSetButtons(item: SessionItem): string {
  const sets = totalSets(item);
  const extraLabel = item.extra_side === "left" ? "+L" : "+R";
  const labelFor = (i: number) => (item.extra_side && i === sets - 1 ? extraLabel : `${i + 1}`);
  if (item.to_failure) {
    return item.set_reps
      .map(
        (reps, i) =>
          `<label class="field rep-set${reps !== null ? " on" : ""}"><span>Set ${labelFor(i)}</span>
             <input type="text" inputmode="numeric" data-set-reps="${i + 1}" value="${reps ?? ""}"
               placeholder="${item.last_set_reps[i] ?? ""}" aria-label="Reps in set ${labelFor(i)}" /><span>reps</span></label>`
      )
      .join("");
  }
  if (sets === 1 && !item.target_sets) {
    return `<button class="set single${item.sets_done ? " on" : ""}" data-set="1" aria-label="Mark done">✓</button>`;
  }
  return Array.from(
    { length: sets },
    (_, i) =>
      `<button class="set${i < item.sets_done ? " on" : ""}${item.extra_side && i === sets - 1 ? " extra" : ""}"
         data-set="${i + 1}" aria-label="Set ${labelFor(i)}">${labelFor(i)}</button>`
  ).join("");
}

function pastNoteEntry(note: PastNote, label?: string): string {
  return `
    <span class="past-note-label">${label ? `${escapeHtml(label)} · ` : ""}${formatDate(note.date)}</span>
    <p class="past-note-text">${escapeHtml(note.text)}</p>`;
}

/**
 * The latest note from an earlier session, shown above where today's goes. When there
 * are more, tapping it lists them all (item = the exercise's id in this session, or
 * omitted for session notes).
 */
function pastNote(label: string, note: LatestNote | null, item?: number): string {
  if (!note) return "";
  if (note.count < 2) return `<div class="past-note">${pastNoteEntry(note, label)}</div>`;
  return `
    <button class="past-note expandable" data-label="${escapeHtml(label)}" ${item === undefined ? "" : `data-item="${item}"`}
      aria-expanded="false">
      <span class="past-note-more">${note.count} notes ▾</span>
      <span class="past-note-body">${pastNoteEntry(note, label)}</span>
    </button>`;
}

function bindPastNotes(session: Session): void {
  app.querySelectorAll<HTMLButtonElement>(".past-note.expandable").forEach((panel) => {
    const latest = panel.querySelector(".past-note-body")!.innerHTML;
    const more = panel.querySelector(".past-note-more")!;
    const count = more.textContent!.split(" ")[0];
    let all: PastNote[] | null = null;
    panel.addEventListener("click", async () => {
      const body = panel.querySelector(".past-note-body")!;
      if (panel.getAttribute("aria-expanded") === "true") {
        panel.setAttribute("aria-expanded", "false");
        body.innerHTML = latest;
        more.textContent = `${count} notes ▾`;
        return;
      }
      if (!all) {
        more.textContent = "Loading…";
        try {
          const query = panel.dataset.item ? `?item=${panel.dataset.item}` : "";
          ({ notes: all } = await apiOrCache<{ notes: PastNote[] }>(`/sessions/${session.id}/past-notes${query}`));
        } catch {
          more.textContent = `${count} notes ▾`;
          alert("Couldn't load the older notes. Check your connection.");
          return;
        }
      }
      panel.setAttribute("aria-expanded", "true");
      body.innerHTML = all.map((n, i) => `<div class="past-note-entry">${pastNoteEntry(n, i === 0 ? panel.dataset.label : undefined)}</div>`).join("");
      more.textContent = "Show less ▴";
    });
  });
}

/** Long or open-ended times (a dance session, a 10 min warm-up) are entered in minutes */
function inMinutes(item: SessionItem): boolean {
  return item.target_seconds === null || item.target_seconds >= 60;
}

/** A cue that starts with a short label ("Setup:", "Lift-off (hold 2–3s):") gets the label in bold */
function cueHtml(cue: string): string {
  const match = cue.match(/^([^:.;]{1,32}):\s+(.+)$/);
  return match
    ? `<strong>${escapeHtml(match[1])}:</strong> ${escapeHtml(match[2])}`
    : escapeHtml(cue);
}

/**
 * Timed holds get a ▶ that opens the timer panel (countdown from the top of the range,
 * or a stopwatch)
 */
function renderHoldButton(item: SessionItem): string {
  if (item.target_seconds === null || item.to_failure) return "";
  return `<button class="hold-start" aria-label="Open the timer">▶ ${formatDuration(holdSeconds(item), null)}${
    item.per_side ? "/side" : ""
  }</button>`;
}

/**
 * Everything about how to do it, folded away until wanted: the rung's own note
 * (e.g. "Knee on bench"), then the exercise's description and cues
 */
function renderGuide(item: SessionItem): string {
  if (!item.cue && !item.description && !item.cues.length) return "";
  return `
    <details class="guide">
      <summary><span>Cues</span></summary>
      ${item.cue ? `<p class="guide-rung">${escapeHtml(item.cue)}</p>` : ""}
      ${item.description ? `<p class="guide-description">${escapeHtml(item.description)}</p>` : ""}
      ${item.cues.length ? `<ul class="guide-cues">${item.cues.map((c) => `<li>${cueHtml(c)}</li>`).join("")}</ul>` : ""}
    </details>`;
}

/**
 * Ranged exercises with a rung above them can be marked "hit the top". Two sessions in
 * a row moves the ladder up a rung when the workout is finished.
 */
function canHitTop(item: SessionItem, ladders: Map<string, Ladder>): boolean {
  const ladder = item.ladder_id ? ladders.get(item.ladder_id) : undefined;
  const ranged = item.target_reps_max !== null || item.target_seconds_max !== null;
  return !!ladder && ranged && item.rung !== null && item.rung < ladder.rungs.length;
}

function renderHitTop(item: SessionItem, ladders: Map<string, Ladder>): string {
  if (!canHitTop(item, ladders)) return "";
  return `<button class="hit-top${item.hit_top ? " on" : ""}" aria-pressed="${!!item.hit_top}">
      ${item.hit_top ? "Hit the top ✓" : "Hit the top?"}</button>`;
}

/** Which rung this workout uses; rungs are picked on the preview before starting */
function ladderChip(item: SessionItem, ladders: Map<string, Ladder>): string {
  const ladder = item.ladder_id ? ladders.get(item.ladder_id) : undefined;
  if (!ladder || ladder.rungs.length < 2 || item.rung === null) return "";
  return `<button class="rung-chip item-rung" data-item="${item.id}" aria-label="Change rung (now ${item.rung} of ${
    ladder.rungs.length
  })">Rung ${item.rung}/${ladder.rungs.length} ▸</button>`;
}

function renderItem(item: SessionItem, ladders: Map<string, Ladder>): string {
  const target = sessionTarget(item);
  const state = item.skipped ? "skipped" : isDone(item) ? "done" : "";

  return `
    <article class="exercise sticker ${state}" data-item="${item.id}">
      <div class="exercise-head">
        <div>
          ${item.label ? `<span class="label-tag">${escapeHtml(item.label)}</span>` : ""}
          <h3>${escapeHtml(item.name)}</h3>
          <div class="target-row">
            ${target ? `<p class="target">${target}</p>` : ""}
            <span class="stamp">${stampText(item)}</span>
          </div>
          ${ladderChip(item, ladders)}
        </div>
        <button class="skip">${item.skipped ? "Unskip" : "Skip"}</button>
      </div>
      ${renderGuide(item)}
      ${renderHitTop(item, ladders)}
      <div class="sets">${renderSetButtons(item)}${renderHoldButton(item)}</div>
      <div class="inputs">
        ${
          item.weighted
            ? `<label class="field"><input type="text" inputmode="decimal" id="weight-${item.id}" data-field="weight"
                 value="${item.weight ?? ""}" placeholder="${item.target_weight ?? ""}" /><span>lb</span></label>`
            : ""
        }
        ${
          item.timed
            ? inMinutes(item)
              ? `<label class="field"><input type="text" inputmode="decimal" id="seconds-${item.id}" data-field="seconds"
                   data-minutes="1" value="${item.seconds === null ? "" : +(item.seconds / 60).toFixed(1)}"
                   placeholder="${item.target_seconds === null ? "" : item.target_seconds / 60}" /><span>min</span></label>`
              : `<label class="field"><input type="text" inputmode="numeric" id="seconds-${item.id}" data-field="seconds"
                   value="${item.seconds ?? ""}" placeholder="${item.target_seconds ?? ""}" /><span>sec</span></label>`
            : ""
        }
      </div>
      ${pastNote("Last time", item.last_note, item.id)}
      <textarea id="notes-${item.id}" data-field="notes" rows="1" placeholder="Notes">${escapeHtml(item.notes)}</textarea>
    </article>`;
}

function isWrapped(session: Session): boolean {
  return session.items.length > 0 && session.items.every((i) => isDone(i) || i.skipped);
}

function updateProgress(session: Session): void {
  const done = session.items.filter(isDone).length;
  const skipped = session.items.filter((i) => i.skipped).length;
  const total = session.items.length;
  const bar = document.getElementById("progress-fill");
  const label = document.getElementById("progress-label");
  const banner = document.getElementById("wrap-banner");
  if (bar) bar.style.width = `${total ? ((done + skipped) / total) * 100 : 0}%`;
  if (label) label.textContent = `${done}/${total} done${skipped ? ` · ${skipped} skipped` : ""}`;
  if (banner) banner.hidden = !isWrapped(session) || !!session.finished_at;
}

interface Promotion {
  ladderName: string;
  fromRung: number;
  toRung: number;
  name: string;
}

/** Replaces the finish sheet's contents with the ladders that just moved up */
function showLevelUps(sheet: HTMLElement, promotions: Promotion[]): void {
  sheet.innerHTML = `
    <div class="level-up">
      <span class="level-up-stamp">Level up!</span>
      ${promotions
        .map(
          (p) => `<p class="level-up-row"><strong>${escapeHtml(p.name)}</strong>
            <span>${escapeHtml(p.ladderName)} ladder · rung ${p.toRung}</span></p>`
        )
        .join("")}
    </div>`;
  confetti(sheet, 80);
}

function renderFinish(session: Session): string {
  return session.finished_at
    ? `${ratingsText(session) ? `<p class="finished-ratings">${ratingsText(session)}</p>` : ""}
       <div class="finished-row"><span class="finished-stamp">Finished!</span>
         <button id="reopen" class="link-button">Reopen</button></div>`
    : `<button id="finish" class="start finish sticker">Finish</button>`;
}

function autoGrow(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

async function renderSession(id: number): Promise<void> {
  liveSessionTouched = false;
  const drawn = await loadScreen<[{ session: Session }, { ladders: Ladder[] }]>(
    [`/sessions/${id}`, "/ladders"],
    ([{ session }, { ladders }], redraw) =>
      paintSession(session, new Map(ladders.map((ladder) => [ladder.id, ladder])), redraw),
    {
      stillHere: () => location.hash === `#session-${id}`,
      // What's on the phone wins over the server until it has synced
      canRedraw: () => !sheetOpen() && !liveSessionTouched && !pendingFor(`/sessions/${id}`),
    }
  );
  if (!drawn) app.innerHTML = `<p class="loading">Couldn't load this workout. <a href="#">Back</a></p>`;
}

function paintSession(session: Session, ladders: Map<string, Ladder>, keepScroll: boolean): void {
  const scrollY = window.scrollY;
  liveSession = session;

  app.innerHTML = `
    <header class="session-header">
      <a class="back" href="#" aria-label="Back">‹</a>
      <div class="session-title">
        <h1>${escapeHtml(session.sequence_name)}</h1>
        <p>${formatDate(session.date)} · <span id="progress-label"></span></p>
      </div>
      <span id="save-status" class="save-status"></span>
      <div class="progress"><div id="progress-fill"></div></div>
    </header>
    <div id="wrap-banner" class="wrap-banner sticker" hidden>
      <strong>That's a wrap!</strong>
      Jot down how it went, then hit Finish.
    </div>
    <div class="exercises">${groupSupersets(session.items)
      .map((g) =>
        g.letter
          ? `<section class="superset" aria-label="Superset ${g.letter}">${supersetHead(g.letter, g.items)}${g.items
              .map((i) => renderItem(i, ladders))
              .join("")}</section>`
          : g.items.map((i) => renderItem(i, ladders)).join("")
      )
      .join("")}</div>
    <section class="session-notes">
      <h2>Session notes</h2>
      ${pastNote(`Last ${session.sequence_name}`, session.last_session_note)}
      <textarea id="session-notes" rows="3" placeholder="How it felt, anything else you did">${escapeHtml(session.notes)}</textarea>
    </section>
    <div id="finish-area">${renderFinish(session)}</div>
    <button id="delete-session" class="delete">Delete this workout</button>
  `;
  updateProgress(session);
  bindPastNotes(session);

  // Changing rung mid-workout swaps that exercise in place
  app.querySelectorAll<HTMLButtonElement>(".item-rung").forEach((chip) => {
    chip.addEventListener("click", async () => {
      const item = session.items.find((i) => i.id === Number(chip.dataset.item));
      const ladder = item?.ladder_id ? ladders.get(item.ladder_id) : undefined;
      if (!item || !ladder || item.rung === null) return;
      chip.disabled = true;
      try {
        const { exercises } = await apiOrCache<{ exercises: Exercise[] }>("/exercises");
        openLadderSheet(
          ladder,
          exercises,
          async () => {
            const y = scrollY;
            await renderSession(session.id);
            scrollTo(0, y);
          },
          {
            current: item.rung,
            choose: async (rung) => {
              // Changing rung rebuilds the card on the server, so it needs signal; queued
              // changes go first so they land on the card before it changes
              await flushOutbox();
              const { session: fresh } = await api<{ session: Session }>(`/sessions/${session.id}/items/${item.id}/rung`, {
                method: "PUT",
                body: JSON.stringify({ rung }),
              });
              writeCache(`/sessions/${session.id}`, { session: { ...fresh, rest_seconds: session.rest_seconds } });
            },
          }
        );
      } catch {
        alert("Couldn't load the ladder. Check your connection.");
      }
      chip.disabled = false;
    });
  });

  const bindFinish = () => {
    // Finish asks for a word to sum the session up, then heads home
    document.getElementById("finish")?.addEventListener("click", () => {
      const chips = pickWords()
        .map((w) => `<button class="chip word-chip" data-word="${escapeHtml(w)}">${escapeHtml(w)}</button>`)
        .join("");
      openSheet(
        "How'd it go?",
        `${RATINGS.map(
          ({ field, label }) => `
          <div class="rating" data-rating="${field}">
            <span class="rating-label">${label}</span>
            <span class="rating-stars">${[1, 2, 3, 4, 5]
              .map((n) => `<button class="rating-star" data-value="${n}" aria-label="${label} ${n} of 5">★</button>`)
              .join("")}</span>
          </div>`
        ).join("")}
         <p class="sheet-label">Pick a word for this one.</p>
         <div class="chips word-chips">${chips}</div>
         <button class="link-button skip-word">Skip</button>`,
        (sheet, close) => {
          // Optional: tap a star to rate, tap the same star again to clear
          const ratings: Record<RatingField, number | null> = { effort: null, conscientiousness: null };
          sheet.querySelectorAll<HTMLElement>("[data-rating]").forEach((row) => {
            const field = row.dataset.rating as RatingField;
            const stars = row.querySelectorAll<HTMLButtonElement>(".rating-star");
            stars.forEach((star) =>
              star.addEventListener("click", () => {
                const value = Number(star.dataset.value);
                ratings[field] = ratings[field] === value ? null : value;
                stars.forEach((s) => s.classList.toggle("on", Number(s.dataset.value) <= (ratings[field] ?? 0)));
              })
            );
          });
          const finish = async (word: string | null, from: HTMLElement) => {
            sheet.querySelectorAll<HTMLButtonElement>("button").forEach((b) => (b.disabled = true));
            const body: Record<string, unknown> = { finished: true, ...ratings };
            if (word) body.word = word;
            // Straight to the server when there's signal, to show any level-ups; otherwise it
            // waits in the queue (same id, so it can't count twice) and finishes on the phone
            let promotions: Promotion[] = [];
            const requestId = newRequestId();
            try {
              // Changes still waiting must land first (they decide level-ups), so join the queue
              if (readOutbox().length || !navigator.onLine) throw new Error("queue first");
              ({ promotions } = await api<{ promotions: Promotion[] }>(`/sessions/${session.id}`, {
                method: "PATCH",
                body: JSON.stringify(body),
                requestId,
                timeoutMs: 8000,
              }));
            } catch {
              enqueue("PATCH", `/sessions/${session.id}`, body, requestId);
            }
            {
              session.finished_at = new Date().toISOString();
              session.word = word;
              Object.assign(session, ratings);
              writeCache(`/sessions/${session.id}`, { session });
              confetti(from, 60);
              document.getElementById("finish-area")!.innerHTML = renderFinish(session);
              updateProgress(session);
              bindFinish();
              if (promotions.length) showLevelUps(sheet, promotions);
              // A beat to see the confetti (longer for a level up), then home
              setTimeout(() => {
                close();
                if (location.hash === `#session-${session.id}`) location.hash = "";
              }, promotions.length ? 2600 : 900);
            }
          };
          sheet.querySelectorAll<HTMLButtonElement>("[data-word]").forEach((chip) =>
            chip.addEventListener("click", () => finish(chip.dataset.word!, chip))
          );
          sheet.querySelector<HTMLButtonElement>(".skip-word")!.addEventListener("click", (e) =>
            finish(null, e.currentTarget as HTMLElement)
          );
        }
      );
    });
    document.getElementById("reopen")?.addEventListener("click", async () => {
      if (await save(`/sessions/${session.id}`, { finished: false })) {
        session.finished_at = null;
        document.getElementById("finish-area")!.innerHTML = renderFinish(session);
        updateProgress(session);
        bindFinish();
      }
    });
  };
  bindFinish();

  // For the big confetti burst when the last exercise gets ticked off
  let wrapped = isWrapped(session);

  app.querySelectorAll<HTMLElement>(".exercise").forEach((card) => {
    const item = session.items.find((i) => i.id === Number(card.dataset.item))!;
    const path = `/sessions/${session.id}/items/${item.id}`;

    const refreshCard = () => {
      const wasDone = card.classList.contains("done");
      card.classList.toggle("done", isDone(item));
      card.classList.toggle("skipped", !!item.skipped);
      card.querySelector(".skip")!.textContent = item.skipped ? "Unskip" : "Skip";
      card.querySelector(".stamp")!.textContent = stampText(item);
      card.querySelectorAll<HTMLButtonElement>(".set").forEach((btn) => {
        btn.classList.toggle("on", Number(btn.dataset.set) <= item.sets_done);
      });
      card.querySelectorAll<HTMLInputElement>("[data-set-reps]").forEach((input) => {
        const reps = item.set_reps[Number(input.dataset.setReps) - 1];
        input.closest(".rep-set")!.classList.toggle("on", reps !== null);
      });
      updateProgress(session);
      const nowWrapped = isWrapped(session);
      if (!wrapped && nowWrapped && !session.finished_at) confetti(card, 48);
      else if (!wasDone && isDone(item)) confetti(card);
      wrapped = nowWrapped;
    };

    card.querySelector<HTMLButtonElement>(".hit-top")?.addEventListener("click", (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      item.hit_top = item.hit_top ? 0 : 1;
      btn.classList.toggle("on", !!item.hit_top);
      btn.setAttribute("aria-pressed", String(!!item.hit_top));
      btn.textContent = item.hit_top ? "Hit the top ✓" : "Hit the top?";
      save(path, { hit_top: !!item.hit_top });
    });

    // Ticking a set starts the rest timer, except going from A1 into A2 or when it's all done
    const maybeRest = () => {
      const rest = restFor(item, session);
      if (rest > 0 && !leadsSuperset(item, session.items) && !isWrapped(session)) startRest(rest);
    };

    // The timer panel ticks sets through the same path as tapping a circle (minus the rest pill)
    card.querySelector<HTMLButtonElement>(".hold-start")?.addEventListener("click", () =>
      openHoldPanel(item, session, (n) => {
        item.sets_done = n;
        const body: Record<string, unknown> = { sets_done: n };
        if (item.skipped) {
          item.skipped = 0;
          body.skipped = false;
        }
        refreshCard();
        save(path, body);
      })
    );

    // Tapping the last finished set undoes it; tapping any other set fills up to it
    card.querySelectorAll<HTMLButtonElement>(".set").forEach((btn) => {
      btn.addEventListener("click", () => {
        const n = Number(btn.dataset.set);
        const before = item.sets_done;
        item.sets_done = item.sets_done === n ? n - 1 : n;
        if (item.sets_done > before) maybeRest();
        const body: Record<string, unknown> = { sets_done: item.sets_done };
        if (item.skipped) {
          item.skipped = 0;
          body.skipped = false;
        }
        refreshCard();
        save(path, body);
      });
    });

    // To-failure sets: typing the reps reached logs the set, clearing it un-logs it
    card.querySelectorAll<HTMLInputElement>("[data-set-reps]").forEach((input) => {
      const n = Number(input.dataset.setReps);
      input.addEventListener("input", () => {
        const value = parseNumber(input.value);
        const reps = value === null ? null : Math.round(value);
        if (item.set_reps[n - 1] === null && reps !== null) maybeRest();
        item.set_reps[n - 1] = reps;
        item.sets_done = item.set_reps.filter((r) => r !== null).length;
        if (item.skipped && reps !== null) {
          item.skipped = 0;
          save(path, { skipped: false });
        }
        refreshCard();
        saveLater(`${item.id}-set-${n}`, `${path}/sets/${n}`, { reps }, "PUT");
      });
    });

    card.querySelector(".skip")!.addEventListener("click", () => {
      item.skipped = item.skipped ? 0 : 1;
      refreshCard();
      save(path, { skipped: !!item.skipped });
    });

    card.querySelectorAll<HTMLInputElement>("input[data-field]").forEach((input) => {
      const field = input.dataset.field as "weight" | "seconds";
      input.addEventListener("input", () => {
        const entered = parseNumber(input.value);
        // Minutes boxes still store seconds
        const value = entered !== null && input.dataset.minutes ? Math.round(entered * 60) : entered;
        item[field] = value;
        saveLater(`${item.id}-${field}`, path, { [field]: value });
      });
    });

    const notes = card.querySelector<HTMLTextAreaElement>("textarea")!;
    autoGrow(notes);
    notes.addEventListener("input", () => {
      autoGrow(notes);
      item.notes = notes.value;
      saveLater(`${item.id}-notes`, path, { notes: notes.value });
    });
  });

  const sessionNotes = document.getElementById("session-notes") as HTMLTextAreaElement;
  autoGrow(sessionNotes);
  sessionNotes.addEventListener("input", () => {
    autoGrow(sessionNotes);
    session.notes = sessionNotes.value;
    saveLater("session-notes", `/sessions/${session.id}`, { notes: sessionNotes.value });
  });

  // Two taps to delete, since confirm() dialogs are awkward in a home screen app
  const deleteBtn = document.getElementById("delete-session") as HTMLButtonElement;
  let armed = false;
  deleteBtn.addEventListener("click", async () => {
    if (!armed) {
      armed = true;
      deleteBtn.textContent = "Tap again to delete";
      deleteBtn.classList.add("armed");
      setTimeout(() => {
        armed = false;
        deleteBtn.textContent = "Delete this workout";
        deleteBtn.classList.remove("armed");
      }, 3000);
      return;
    }
    try {
      await api(`/sessions/${session.id}`, { method: "DELETE" });
    } catch {
      deleteBtn.textContent = "Delete this workout";
      deleteBtn.classList.remove("armed");
      alert("Deleting needs a bit of signal. Try again in a moment.");
      return;
    }
    writeOutbox(readOutbox().filter((w) => !w.path.startsWith(`/sessions/${session.id}`)));
    location.hash = "";
  });

  paintSyncStatus();
  if (keepScroll) window.scrollTo(0, scrollY);
}

// --- Report pain ---
// A button at the bottom right of home and workouts; tap a body part to log it for today

interface PainArea {
  id: string;
  name: string;
}

interface PainReport {
  id: number;
  area: string;
  date: string;
  intensity: number | null;
  note: string;
  reportedAt: string;
}

const painButton = document.createElement("button");
painButton.className = "pain-button";
painButton.setAttribute("aria-label", "Report pain");
painButton.title = "Report pain";
painButton.innerHTML = `<span class="pain-icon" aria-hidden="true"></span>`;
painButton.addEventListener("click", openPainSheet);
document.body.appendChild(painButton);

function painRecent(reports: PainReport[]): string {
  if (!reports.length) return `<p class="sheet-label">Nothing reported yet.</p>`;
  return reports
    .slice(0, 6)
    .map(
      (r) => `
      <div class="pain-report">
        <span>${formatDate(r.date)} · <strong>${escapeHtml(r.area)}</strong>${r.intensity ? ` <span class="pain-stars">${"★".repeat(r.intensity)}</span>` : ""}${
          r.note ? `<span class="pain-note">${escapeHtml(r.note)}</span>` : ""
        }</span>
        <button class="pain-undo" data-report="${r.id}" aria-label="Remove ${escapeHtml(r.area)} on ${formatDate(r.date)}">×</button>
      </div>`
    )
    .join("");
}

/** Pick a body part, rate the intensity out of 5, add a note if you like, then Log */
async function openPainSheet(): Promise<void> {
  let areas: PainArea[];
  let reports: PainReport[];
  try {
    // Same address as home uses, so the copy saved there opens this without signal
    ({ areas, reports } = await apiOrCache<{ areas: PainArea[]; reports: PainReport[] }>("/pain?limit=100"));
  } catch {
    alert("Couldn't load. Check your connection.");
    return;
  }
  // The Log shows pain too, so it catches up once the sheet closes
  let changed = false;
  openSheet(
    "Report pain",
    `<p class="sheet-label">Where?</p>
     <div class="chips pain-areas"></div>
     <form class="pain-add">
       <input type="text" maxlength="40" placeholder="Somewhere else…" aria-label="New body part" />
       <button type="submit" class="chip">Add</button>
     </form>
     <div class="rating pain-intensity">
       <span class="rating-label">Intensity</span>
       <span class="rating-stars">${[1, 2, 3, 4, 5]
         .map((n) => `<button class="rating-star" data-value="${n}" aria-label="Intensity ${n} of 5">★</button>`)
         .join("")}</span>
     </div>
     <textarea class="pain-note-input" rows="2" maxlength="500" placeholder="Note (optional)"></textarea>
     <button class="start pain-log sticker" disabled>Log it</button>
     <p class="pain-logged" hidden></p>
     <p class="sheet-label add-label">Recent</p>
     <div class="pain-recent"></div>`,
    (sheet) => {
      const chips = sheet.querySelector<HTMLElement>(".pain-areas")!;
      const recent = sheet.querySelector<HTMLElement>(".pain-recent")!;
      const logged = sheet.querySelector<HTMLElement>(".pain-logged")!;
      const logBtn = sheet.querySelector<HTMLButtonElement>(".pain-log")!;
      const note = sheet.querySelector<HTMLTextAreaElement>(".pain-note-input")!;
      const stars = sheet.querySelectorAll<HTMLButtonElement>(".pain-intensity .rating-star");
      let areaId: string | null = null;
      let intensity: number | null = null;

      const paintStars = () =>
        stars.forEach((st) => st.classList.toggle("on", Number(st.dataset.value) <= (intensity ?? 0)));
      stars.forEach((st) =>
        st.addEventListener("click", () => {
          const value = Number(st.dataset.value);
          intensity = intensity === value ? null : value;
          paintStars();
        })
      );

      const renderRecent = () => {
        recent.innerHTML = painRecent(reports);
        recent.querySelectorAll<HTMLButtonElement>("[data-report]").forEach((btn) =>
          btn.addEventListener("click", async () => {
            btn.disabled = true;
            try {
              ({ reports } = await api<{ reports: PainReport[] }>(`/pain/${btn.dataset.report}`, { method: "DELETE" }));
              changed = true;
              renderRecent();
            } catch {
              btn.disabled = false;
            }
          })
        );
      };

      const renderAreas = () => {
        chips.innerHTML = areas
          .map(
            (a) =>
              `<button class="chip pain-area${a.id === areaId ? " on" : ""}" data-area="${escapeHtml(a.id)}"
                 aria-pressed="${a.id === areaId}">${escapeHtml(a.name)}</button>`
          )
          .join("");
        chips.querySelectorAll<HTMLButtonElement>("[data-area]").forEach((chip) =>
          chip.addEventListener("click", () => {
            areaId = areaId === chip.dataset.area ? null : chip.dataset.area!;
            logBtn.disabled = !areaId;
            logged.hidden = true;
            renderAreas();
          })
        );
      };

      sheet.querySelector<HTMLFormElement>(".pain-add")!.addEventListener("submit", async (e) => {
        e.preventDefault();
        const input = sheet.querySelector<HTMLInputElement>(".pain-add input")!;
        const name = input.value.trim();
        if (!name) return;
        try {
          const { area } = await api<{ area: PainArea }>("/pain/areas", {
            method: "POST",
            body: JSON.stringify({ name }),
          });
          if (!areas.some((a) => a.id === area.id)) areas.push(area);
          areaId = area.id;
          logBtn.disabled = false;
          input.value = "";
          renderAreas();
        } catch {
          alert("Couldn't add it. Check your connection.");
        }
      });

      logBtn.addEventListener("click", async () => {
        if (!areaId) return;
        logBtn.disabled = true;
        const body = { areaId, date: localToday(), intensity, note: note.value.trim() };
        const requestId = newRequestId();
        let queued = false;
        try {
          try {
            ({ reports } = await api<{ reports: PainReport[] }>("/pain", {
              method: "POST",
              body: JSON.stringify(body),
              requestId,
              timeoutMs: 8000,
            }));
          } catch (e) {
            if (e instanceof HttpError && e.status < 500) throw e;
            // No signal: it waits on the phone (same id, so it can't be logged twice)
            enqueue("POST", "/pain", body, requestId);
            queued = true;
          }
          changed = true;
          logged.hidden = false;
          logged.textContent = queued
            ? `Logged ${areas.find((a) => a.id === areaId)?.name ?? ""} on your phone. It syncs when there's signal.`
            : `Logged ${areas.find((a) => a.id === areaId)?.name ?? ""} for today.`;
          areaId = null;
          intensity = null;
          note.value = "";
          paintStars();
          renderAreas();
          renderRecent();
        } catch {
          logBtn.disabled = false;
          alert("Couldn't log it. Check your connection.");
        }
      });

      renderAreas();
      renderRecent();
    },
    () => {
      if (changed && !location.hash.replace("#", "")) renderHome(true);
    }
  );
}

// --- Rest timer ---
// Ticking a set starts a countdown pill at the bottom left; tap it to dismiss. It runs
// off an end time, so it's still right after the screen locks.

const restTimer = document.createElement("button");
restTimer.className = "rest-timer";
restTimer.hidden = true;
document.body.appendChild(restTimer);
let restEnd = 0;
let restTotal = 0;
let restTick = 0;
let restHide = 0;
let audio: AudioContext | null = null;

function stopRest(): void {
  clearInterval(restTick);
  clearTimeout(restHide);
  restTimer.hidden = true;
  restTimer.classList.remove("go");
}

/** Phones can suspend audio between sounds; wake it before each one */
function wakeAudio(): void {
  if (audio && audio.state !== "running") void audio.resume().catch(() => {});
}

function beep(times = 2): void {
  if (!audio) return;
  wakeAudio();
  const now = audio.currentTime;
  Array.from({ length: times }, (_, i) => i * 0.25).forEach((offset) => {
    const osc = audio!.createOscillator();
    const gain = audio!.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, now + offset);
    gain.gain.exponentialRampToValueAtTime(0.25, now + offset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.18);
    osc.connect(gain).connect(audio!.destination);
    osc.start(now + offset);
    osc.stop(now + offset + 0.2);
  });
}

function paintRest(): void {
  const left = Math.max(0, Math.ceil((restEnd - Date.now()) / 1000));
  if (left === 0) {
    clearInterval(restTick);
    restTimer.classList.add("go");
    restTimer.textContent = "Go!";
    restTimer.style.setProperty("--left", "0");
    beep();
    navigator.vibrate?.(200);
    restHide = window.setTimeout(stopRest, 4000);
    return;
  }
  restTimer.textContent = `Rest ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  restTimer.style.setProperty("--left", String(left / restTotal));
}

/** Created during a tap, so the browser lets it play beeps later */
function unlockAudio(): void {
  try {
    audio ??= new AudioContext();
    void audio.resume();
  } catch {
    audio = null;
  }
}

function startRest(seconds: number): void {
  stopRest();
  unlockAudio();
  restTotal = seconds;
  restEnd = Date.now() + seconds * 1000;
  restTimer.hidden = false;
  paintRest();
  restTick = window.setInterval(paintRest, 250);
}

restTimer.addEventListener("click", stopRest);
document.addEventListener("visibilitychange", () => {
  if (!restTimer.hidden && !restTimer.classList.contains("go")) paintRest();
});

/** In a superset, the first exercise (A1) goes straight into its partner (A2) without rest */
function leadsSuperset(item: SessionItem, items: SessionItem[]): boolean {
  const match = item.label.match(/^([A-Z])1$/);
  return !!match && items.some((i) => i.label === `${match[1]}2`);
}

// --- Timer panel for timed holds ---
// Opens from a timed exercise's ▶ button. Countdown runs each set from the top of the
// range (get set, hold, switch sides, hold) and ticks it; hands-free carries on through
// every set with rest between. Stopwatch is a free-running clock for doing holds in your
// own time and ticking them yourself.

type HoldStep = { kind: "prep" | "hold" | "rest"; seconds: number; label: string };

/** Optional interval sounds while holding: every 5s, with its own sound at 10s, 30s and each minute */
type Mark = "five" | "ten" | "thirty" | "minute";

function tone(freq: number, at: number, length: number, volume = 0.22): void {
  if (!audio) return;
  wakeAudio();
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = "sine";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(gain).connect(audio.destination);
  osc.start(at);
  osc.stop(at + length + 0.02);
}

function markSound(mark: Mark): void {
  if (!audio) return;
  const t = audio.currentTime;
  if (mark === "five") tone(1320, t, 0.05, 0.15);
  if (mark === "ten") [0, 0.12].forEach((o) => tone(1320, t + o, 0.05, 0.18));
  if (mark === "thirty") [660, 990].forEach((f, i) => tone(f, t + i * 0.14, 0.12));
  if (mark === "minute") [523, 659, 784].forEach((f, i) => tone(f, t + i * 0.16, 0.22));
}

/** The last hold of the last set: a rising four-note chime, unlike any other timer sound */
function doneChime(): void {
  if (!audio) return;
  const t = audio.currentTime;
  [784, 988, 1175, 1568].forEach((f, i) => tone(f, t + i * 0.11, i === 3 ? 0.45 : 0.14, 0.3));
  navigator.vibrate?.([120, 60, 120]);
}

function markFor(second: number): Mark {
  return second % 60 === 0 ? "minute" : second % 30 === 0 ? "thirty" : second % 10 === 0 ? "ten" : "five";
}

const SOUND_KEY = "workout-hold-sound";
const SOUND_ON_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none"
  stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/><path d="M19 6a8.5 8.5 0 0 1 0 12"/></svg>`;
const SOUND_OFF_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none"
  stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M17 9l5 5M22 9l-5 5"/></svg>`;

/** Hands-free: fast-forward, i.e. run straight through every set */
const FAST_FORWARD_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"
  fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
  <path d="M3 6l9 6-9 6z"/><path d="M12 6l9 6-9 6z"/></svg>`;

const HOLD_PREP_SECONDS = 5;
// Time to get from one side to the other on per-side holds
const HOLD_SWITCH_SECONDS = 8;

/** Rest after a set: the exercise's own if it has one, else the workout's */
function restFor(item: SessionItem, session: Session): number {
  return item.rest_seconds ?? session.rest_seconds;
}
const HANDS_FREE_KEY = "workout-hold-hands-free";
const modeKey = (item: SessionItem) => `workout-hold-mode:${item.exercise_id ?? item.name}`;

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Remembering is a convenience; nothing breaks without it
  }
}

let wakeLock: { release: () => Promise<void> } | null = null;

async function keepAwake(on: boolean): Promise<void> {
  try {
    if (on && !wakeLock) {
      wakeLock = await (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<typeof wakeLock> } }).wakeLock?.request("screen") ?? null;
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    wakeLock = null;
  }
}

function holdSeconds(item: SessionItem): number {
  return item.target_seconds_max ?? item.target_seconds ?? 0;
}

/** One set's steps: get set and the hold, with a switch and second side for per-side holds */
function setSteps(item: SessionItem, setIndex: number): HoldStep[] {
  const seconds = holdSeconds(item);
  const isExtra = !!item.extra_side && setIndex === totalSets(item) - 1;
  if (item.per_side && !isExtra) {
    return [
      { kind: "prep", seconds: HOLD_PREP_SECONDS, label: "Get set" },
      { kind: "hold", seconds, label: "Side 1" },
      { kind: "prep", seconds: HOLD_SWITCH_SECONDS, label: "Switch sides" },
      { kind: "hold", seconds, label: "Side 2" },
    ];
  }
  return [
    { kind: "prep", seconds: HOLD_PREP_SECONDS, label: "Get set" },
    { kind: "hold", seconds, label: isExtra ? `${item.extra_side === "left" ? "Left" : "Right"} side` : "Hold" },
  ];
}

function openHoldPanel(item: SessionItem, session: Session, applySets: (n: number) => void): void {
  stopRest();
  unlockAudio();
  // Superset exercises (A1/A2) alternate with their partner, so no hands-free chaining
  const pair = /^[A-Z][12]$/;
  const partnerItem = pair.test(item.label)
    ? session.items.find((i) => i !== item && pair.test(i.label) && i.label[0] === item.label[0])
    : undefined;
  const superset = !!partnerItem;
  const partner = partnerItem?.label ?? "";
  const itemRest = restFor(item, session);
  const restBetween = itemRest > 0 ? itemRest : 10;
  let mode: "countdown" | "stopwatch" = readStored(modeKey(item)) === "stopwatch" ? "stopwatch" : "countdown";
  // Hidden (and off) for superset exercises
  let handsFree = !superset && readStored(HANDS_FREE_KEY) === "1";

  // Countdown state
  let steps: HoldStep[] = [];
  let stepIndex = 0;
  let stepEnd = 0;
  let pausedLeft: number | null = null;
  // Stopwatch state
  let swStart = 0;
  let swBanked = 0;
  let swRunning = false;
  let tick = 0;

  openSheet(
    item.name,
    `<div class="holdp">
       <p class="holdp-target">${item.label ? `<span class="label-tag">${escapeHtml(item.label)}</span> ` : ""}${sessionTarget(item)}</p>
       <div class="holdp-modes" role="tablist">
         <button class="holdp-mode" data-mode="countdown" role="tab">Countdown</button>
         <button class="holdp-mode" data-mode="stopwatch" role="tab">Stopwatch</button>
       </div>
       <div class="holdp-display">
         <span class="holdp-status"></span>
         <span class="holdp-time"></span>
       </div>
       <div class="sets holdp-sets"></div>
       <div class="holdp-controls">
         <button class="holdp-go start sticker"></button>
         <button class="holdp-auto" aria-pressed="false"${superset ? " disabled" : ""}
           aria-label="${superset ? `Hands-free is off for supersets: you go to ${partner} between sets` : `Hands-free: run every set with ${restBetween}s rest between`}"
           title="${superset ? `Not for supersets: you go to ${partner} between sets` : `Hands-free: run every set, ${restBetween}s rest between`}">${FAST_FORWARD_ICON}</button>
         <button class="holdp-sound" aria-pressed="false"></button>
         <button class="holdp-reset chip">Reset</button>
       </div>
     </div>`,
    (sheet, close) => {
      const statusEl = sheet.querySelector<HTMLElement>(".holdp-status")!;
      const timeEl = sheet.querySelector<HTMLElement>(".holdp-time")!;
      const display = sheet.querySelector<HTMLElement>(".holdp-display")!;
      const setsEl = sheet.querySelector<HTMLElement>(".holdp-sets")!;
      const goBtn = sheet.querySelector<HTMLButtonElement>(".holdp-go")!;
      const resetBtn = sheet.querySelector<HTMLButtonElement>(".holdp-reset")!;
      const autoBtn = sheet.querySelector<HTMLButtonElement>(".holdp-auto")!;
      const soundBtn = sheet.querySelector<HTMLButtonElement>(".holdp-sound")!;
      let soundOn = readStored(SOUND_KEY) === "1";
      // The last second a mark sound played for, so each mark plays once
      let lastMark = -1;
      const paintSound = () => {
        soundBtn.classList.toggle("on", soundOn);
        soundBtn.setAttribute("aria-pressed", String(soundOn));
        soundBtn.setAttribute("aria-label", soundOn ? "Sounds every 5 seconds: on" : "Sounds every 5 seconds: off");
        soundBtn.innerHTML = soundOn ? SOUND_ON_ICON : SOUND_OFF_ICON;
      };
      /** Plays the 5s / 10s / 30s / minute sound when a hold or the stopwatch passes one */
      const maybeMark = (elapsedMs: number, endSeconds: number | null) => {
        const second = Math.floor(elapsedMs / 1000);
        if (!soundOn || second <= 0 || second === lastMark || second % 5 !== 0) return;
        if (endSeconds !== null && second >= endSeconds) return; // the end-of-hold beep covers it
        lastMark = second;
        markSound(markFor(second));
      };
      soundBtn.addEventListener("click", () => {
        unlockAudio();
        soundOn = !soundOn;
        writeStored(SOUND_KEY, soundOn ? "1" : "0");
        paintSound();
      });
      paintSound();

      const allDone = () => item.sets_done >= totalSets(item);
      const running = () => (mode === "countdown" ? steps.length > 0 && pausedLeft === null : swRunning);

      const renderSets = () => {
        setsEl.innerHTML = renderSetButtons(item);
        setsEl.querySelectorAll<HTMLButtonElement>(".set").forEach((btn) =>
          btn.addEventListener("click", () => {
            const n = Number(btn.dataset.set);
            applySets(item.sets_done === n ? n - 1 : n);
            renderSets();
            paint();
          })
        );
      };

      // Countdowns round up (0:01 until it's over); the stopwatch counts whole seconds up
      const clockText = (ms: number, countUp: boolean) => {
        const secs = countUp ? Math.floor(ms / 1000) : Math.ceil(ms / 1000);
        return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
      };

      const paint = () => {
        sheet.querySelectorAll<HTMLButtonElement>(".holdp-mode").forEach((b) =>
          b.classList.toggle("on", b.dataset.mode === mode)
        );
        autoBtn.hidden = mode !== "countdown";
        autoBtn.classList.toggle("on", handsFree);
        autoBtn.setAttribute("aria-pressed", String(handsFree));
        if (mode === "stopwatch") {
          const elapsed = swBanked + (swRunning ? Date.now() - swStart : 0);
          if (swRunning) maybeMark(elapsed, null);
          display.dataset.kind = swRunning ? "hold" : "";
          statusEl.textContent = swRunning ? "Running" : elapsed ? "Paused" : "Ready";
          timeEl.textContent = clockText(elapsed, true);
          goBtn.textContent = swRunning ? "Pause" : elapsed ? "Resume" : "Start";
          goBtn.disabled = false;
          return;
        }
        const step = steps[stepIndex];
        if (!step) {
          display.dataset.kind = "";
          statusEl.textContent = allDone() ? "All done ✓" : `Set ${item.sets_done + 1} of ${totalSets(item)}`;
          timeEl.textContent = clockText(holdSeconds(item) * 1000, false);
          goBtn.textContent = "Start";
          goBtn.disabled = allDone();
          return;
        }
        const left = pausedLeft ?? Math.max(0, stepEnd - Date.now());
        if (step.kind === "hold" && pausedLeft === null) maybeMark(step.seconds * 1000 - left, step.seconds);
        display.dataset.kind = step.kind;
        statusEl.textContent = step.kind === "hold" ? `${step.label} · set ${item.sets_done + 1}` : step.label;
        timeEl.textContent = clockText(left, false);
        goBtn.textContent = step.kind === "rest" ? "Skip rest" : pausedLeft !== null ? "Resume" : "Pause";
        goBtn.disabled = false;
      };

      const stopTicking = () => {
        clearInterval(tick);
        tick = 0;
      };
      const startTicking = () => {
        stopTicking();
        tick = window.setInterval(mode === "stopwatch" ? paint : advance, 200);
        void keepAwake(true);
      };

      // Each step starts when the previous one ended (not when a tick noticed), so a
      // locked screen doesn't stretch the workout
      const beginStep = (from = Date.now()) => {
        stepEnd = from + steps[stepIndex].seconds * 1000;
        pausedLeft = null;
        lastMark = -1;
      };

      const runSet = (from = Date.now()) => {
        steps = setSteps(item, item.sets_done);
        stepIndex = 0;
        beginStep(from);
        startTicking();
        paint();
      };

      const finishCountdown = () => {
        steps = [];
        stopTicking();
        void keepAwake(false);
      };

      // Countdown: move through every step that has ended (more than one if the screen
      // was off); a finished hold sequence ticks the set
      function advance(): void {
        while (steps.length && pausedLeft === null && Date.now() >= stepEnd) {
          const step = steps[stepIndex];
          const endedAt = stepEnd;
          if (stepIndex < steps.length - 1) {
            beep(step.kind === "hold" ? 2 : 1);
            stepIndex++;
            beginStep(endedAt);
            continue;
          }
          if (step.kind === "rest") {
            beep(1);
            if (handsFree && !allDone()) runSet(endedAt);
            else finishCountdown();
            continue;
          }
          // The last hold of the set just ended; the very last one gets the done chime
          applySets(Math.min(item.sets_done + 1, totalSets(item)));
          renderSets();
          if (allDone()) doneChime();
          else beep(2);
          const rest = handsFree ? restBetween : superset ? 0 : itemRest;
          if (allDone() || rest <= 0) {
            finishCountdown();
            continue;
          }
          steps = [{ kind: "rest", seconds: rest, label: "Rest" }];
          stepIndex = 0;
          beginStep(endedAt);
        }
        paint();
      }

      goBtn.addEventListener("click", () => {
        unlockAudio();
        if (mode === "stopwatch") {
          if (swRunning) {
            swBanked += Date.now() - swStart;
            swRunning = false;
            stopTicking();
            void keepAwake(false);
          } else {
            swStart = Date.now();
            swRunning = true;
            startTicking();
          }
          paint();
          return;
        }
        const step = steps[stepIndex];
        if (!step || step.kind === "rest") return runSet();
        if (pausedLeft !== null) {
          stepEnd = Date.now() + pausedLeft;
          pausedLeft = null;
          startTicking();
        } else if (step) {
          pausedLeft = Math.max(0, stepEnd - Date.now());
          stopTicking();
        }
        paint();
      });

      resetBtn.addEventListener("click", () => {
        stopTicking();
        void keepAwake(false);
        steps = [];
        pausedLeft = null;
        swBanked = 0;
        swRunning = false;
        lastMark = -1;
        paint();
      });

      sheet.querySelectorAll<HTMLButtonElement>(".holdp-mode").forEach((btn) =>
        btn.addEventListener("click", () => {
          if (btn.dataset.mode === mode) return;
          resetBtn.click();
          mode = btn.dataset.mode as typeof mode;
          writeStored(modeKey(item), mode);
          paint();
        })
      );

      autoBtn.addEventListener("click", () => {
        handsFree = !handsFree;
        writeStored(HANDS_FREE_KEY, handsFree ? "1" : "0");
        paint();
      });

      // Closing stops the panel's clocks; a rest in progress carries on in the small pill
      const backdrop = sheet.parentElement!;
      const observer = new MutationObserver(() => {
        if (document.body.contains(backdrop)) return;
        observer.disconnect();
        const step = steps[stepIndex];
        const restLeft = step?.kind === "rest" && pausedLeft === null ? Math.ceil((stepEnd - Date.now()) / 1000) : 0;
        stopTicking();
        void keepAwake(false);
        if (restLeft > 0) startRest(restLeft);
      });
      observer.observe(document.body, { childList: true });
      void close;

      renderSets();
      paint();
    }
  );
}

// --- Everyone: a shared calendar of who worked out when ---

interface CrewSession {
  date: string;
  userId: number;
  username: string;
  sequenceName: string;
  minutes: number | null;
}

// One color per person, in sign-up order
const CREW_COLORS = ["#ff6f4f", "#3d7dff", "#1f9d5c", "#9150f0", "#d98a00", "#e0438a", "#0d9b9b", "#7a5a2e"];

async function renderCrew(month?: string): Promise<void> {
  const today = localToday();
  const ym = month ?? today.slice(0, 7);
  const [y, m] = ym.split("-").map(Number);
  const first = `${ym}-01`;
  const daysInMonth = new Date(y, m, 0).getDate();
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7; // Monday first
  const gridStart = shiftDate(first, -lead);
  const cellCount = Math.ceil((lead + daysInMonth) / 7) * 7;
  const gridEnd = shiftDate(gridStart, cellCount - 1);
  const monthOf = (offset: number) => {
    const d = new Date(y, m - 1 + offset, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  };
  const monthName = new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const isThisMonth = ym === today.slice(0, 7);

  type CrewData = { me: number; users: { id: number; username: string }[]; sessions: CrewSession[] };
  const path = `/crew?from=${gridStart}&to=${gridEnd}`;
  const here = location.hash;
  let data = readCache<CrewData>(path);
  if (data) {
    // Shown from the phone; redrawn if the server has something newer
    const shown = JSON.stringify(data);
    void api<CrewData>(path)
      .then((fresh) => {
        if (JSON.stringify(fresh) !== shown && location.hash === here && !sheetOpen()) void renderCrew(month);
      })
      .catch(() => {});
  } else {
    app.innerHTML = `<p class="loading">Loading…</p>`;
    try {
      data = await api<CrewData>(path);
    } catch {
      app.innerHTML = `<p class="loading">Couldn't load the calendar. Check your connection.</p>`;
      return;
    }
  }
  const color = (userId: number) =>
    CREW_COLORS[Math.max(0, data.users.findIndex((u) => u.id === userId)) % CREW_COLORS.length];
  const nameOf = (userId: number, username: string) => (userId === data.me ? "You" : username);
  const byDate = new Map<string, CrewSession[]>();
  for (const s of data.sessions) byDate.set(s.date, [...(byDate.get(s.date) ?? []), s]);
  const dot = (userId: number, username: string) =>
    `<span class="crew-dot" style="--c: ${color(userId)}" title="${escapeHtml(nameOf(userId, username))}">${escapeHtml(
      username.slice(0, 1).toUpperCase()
    )}</span>`;

  const cells = Array.from({ length: cellCount }, (_, i) => {
    const date = shiftDate(gridStart, i);
    const people = [...new Map((byDate.get(date) ?? []).map((s) => [s.userId, s])).values()];
    const shown = people.slice(0, 4);
    const label = `${formatDate(date)}: ${
      people.length ? people.map((p) => nameOf(p.userId, p.username)).join(", ") : "nobody"
    }`;
    return `
      <button class="crew-day${date.slice(0, 7) === ym ? "" : " out"}${date === today ? " today" : ""}${
        people.length ? " has" : ""
      }" data-date="${date}" aria-label="${escapeHtml(label)}"${people.length ? "" : " disabled"}>
        <span class="crew-num">${dayNumber(date)}</span>
        <span class="crew-dots">${shown.map((p) => dot(p.userId, p.username)).join("")}${
      people.length > shown.length ? `<span class="crew-more">+${people.length - shown.length}</span>` : ""
    }</span>
      </button>`;
  }).join("");

  // Workouts this month per person, busiest first
  const inMonth = data.sessions.filter((s) => s.date.slice(0, 7) === ym);
  const counts = data.users
    .map((u) => ({ ...u, count: inMonth.filter((s) => s.userId === u.id).length }))
    .filter((u) => u.count > 0 || u.id === data.me)
    .sort((a, b) => b.count - a.count);

  app.innerHTML = `
    <header class="session-header">
      <a class="back" href="#" aria-label="Back">‹</a>
      <div class="session-title">
        <h1>Everyone</h1>
        <p>Who worked out when</p>
      </div>
    </header>
    <div class="crew-month sticker">
      <div class="crew-nav">
        <a class="crew-step" href="#crew-${monthOf(-1)}" aria-label="Previous month">‹</a>
        <span class="crew-title">${monthName}</span>
        ${
          isThisMonth
            ? `<span class="crew-step" aria-hidden="true"></span>`
            : `<a class="crew-step" href="#crew-${monthOf(1)}" aria-label="Next month">›</a>`
        }
      </div>
      <div class="crew-grid">
        ${SHORT_DAYS.map((d) => `<span class="crew-dow">${d.slice(0, 1)}</span>`).join("")}
        ${cells}
      </div>
    </div>
    <ul class="crew-legend">
      ${counts
        .map(
          (u) =>
            `<li>${dot(u.id, u.username)}<span>${escapeHtml(nameOf(u.id, u.username))}</span><span class="crew-count">${
              u.count
            } workout${u.count === 1 ? "" : "s"}</span></li>`
        )
        .join("")}
    </ul>`;

  app.querySelectorAll<HTMLButtonElement>(".crew-day.has").forEach((cell) =>
    cell.addEventListener("click", () => {
      const date = cell.dataset.date!;
      const list = (byDate.get(date) ?? [])
        .map(
          (s) => `
          <li>
            ${dot(s.userId, s.username)}
            <span><strong>${escapeHtml(nameOf(s.userId, s.username))}</strong> · ${escapeHtml(s.sequenceName)}${
            s.minutes && s.minutes >= 1 ? `<span class="crew-min"> · ${minutesText(s.minutes)}</span>` : ""
          }</span>
          </li>`
        )
        .join("");
      const [yy, mm, dd] = date.split("-").map(Number);
      const title = new Date(yy, mm - 1, dd).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
      openSheet(title, `<ul class="crew-list">${list}</ul>`, () => {});
    })
  );
}

// --- Routing ---

async function route(): Promise<void> {
  window.scrollTo(0, 0);
  // A rest timer belongs to the workout it was started in
  stopRest();
  const setup = location.hash.match(/^#setup-([0-9a-f]+)$/);
  if (setup) {
    painButton.hidden = true;
    void renderSetup(setup[1]);
    return;
  }
  if (me === undefined) {
    me = savedMe();
    if (me) {
      // Opens straight away as the remembered user; the server confirms in the background
      void checkLogin();
    } else {
      app.innerHTML = `<p class="loading">Loading…</p>`;
      try {
        me = (await api<{ user: Me | null }>("/me")).user;
        if (me) rememberMe(me);
      } catch {
        app.innerHTML = `<p class="loading">Couldn't load workouts. Check your connection and reopen.</p>`;
        return;
      }
    }
    // Anything saved on the phone last time goes out now
    void flushOutbox();
  }
  if (!me) {
    painButton.hidden = true;
    renderLogin();
    return;
  }
  const session = location.hash.match(/^#session-(\d+)$/);
  const preview = location.hash.match(/^#sequence-(.+)$/);
  const crew = location.hash.match(/^#crew(?:-(\d{4}-\d{2}))?$/);
  painButton.hidden = !!preview || !!crew;
  if (!session) liveSession = null;
  if (session) renderSession(Number(session[1]));
  else if (preview) renderPreview(decodeURIComponent(preview[1]));
  else if (crew) void renderCrew(crew[1]);
  else renderHome();
}

/** Checks the remembered login with the server; logs out here if it has ended */
async function checkLogin(): Promise<void> {
  try {
    const { user } = await api<{ user: Me | null }>("/me");
    if (!user) {
      me = null;
      forgetMe();
      void route();
    } else if (user.id !== me?.id || user.username !== me?.username) {
      me = user;
      rememberMe(user);
      void route();
    }
  } catch {
    /* no signal: carry on as the remembered user */
  }
}

// The app's own files are kept on the phone by a service worker, so it opens without
// signal. A new version takes over in the background and is loaded from the home
// screen (never in the middle of a workout).
if ("serviceWorker" in navigator) {
  const hadVersion = !!navigator.serviceWorker.controller;
  // Missing in development (vite dev server), which is fine
  void navigator.serviceWorker.register("/workout/sw.js", { scope: "/workout/" }).catch(() => {});
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadVersion) return;
    const reloadOnHome = () => {
      if (!location.hash.replace("#", "") && !sheetOpen() && !readOutbox().length) location.reload();
    };
    reloadOnHome();
    window.addEventListener("hashchange", () => setTimeout(reloadOnHome, 0));
  });
}

window.addEventListener("hashchange", () => void route());
void route();
