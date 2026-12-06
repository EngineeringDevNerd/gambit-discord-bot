// Time controls, ratings, and the daily-puzzle day.

import type { Color } from "./chess";

export interface TimeControl {
  id: string;
  label: string;
  /** Live clock: starting time and increment per move. */
  baseMs?: number;
  incMs?: number;
  /** Correspondence: days allowed for each move. */
  days?: number;
}

export const TIME_CONTROLS: TimeControl[] = [
  { id: "none", label: "No time limit" },
  { id: "corr1", label: "1 day per move", days: 1 },
  { id: "corr3", label: "3 days per move", days: 3 },
  { id: "corr7", label: "7 days per move", days: 7 },
  { id: "5+0", label: "Blitz 5+0", baseMs: 5 * 60_000, incMs: 0 },
  { id: "10+5", label: "Rapid 10+5", baseMs: 10 * 60_000, incMs: 5_000 },
  { id: "15+10", label: "Rapid 15+10", baseMs: 15 * 60_000, incMs: 10_000 },
];

export const timeControl = (id: string) => TIME_CONTROLS.find((t) => t.id === id) ?? TIME_CONTROLS[0];
export const isLive = (id: string) => timeControl(id).baseMs !== undefined;

const DAY_MS = 86_400_000;

export interface ClockState {
  tc: string;
  turn: Color;
  white_ms: number | null;
  black_ms: number | null;
  turn_started_at: number | null;
}

/** When the side to move runs out of time, or null if there's no limit. */
export function deadline(g: ClockState): number | null {
  const tc = timeControl(g.tc);
  if (g.turn_started_at == null) return null;
  if (tc.days) return g.turn_started_at + tc.days * DAY_MS;
  if (tc.baseMs !== undefined) return g.turn_started_at + ((g.turn === "w" ? g.white_ms : g.black_ms) ?? 0);
  return null;
}

/** Clock times after the side to move makes a move at `now`. */
export function clocksAfterMove(g: ClockState, now: number): { white_ms: number | null; black_ms: number | null } {
  const tc = timeControl(g.tc);
  if (tc.baseMs === undefined || g.turn_started_at == null) return { white_ms: g.white_ms, black_ms: g.black_ms };
  const used = now - g.turn_started_at;
  const left = Math.max(0, ((g.turn === "w" ? g.white_ms : g.black_ms) ?? 0) - used) + (tc.incMs ?? 0);
  return g.turn === "w" ? { white_ms: left, black_ms: g.black_ms } : { white_ms: g.white_ms, black_ms: left };
}

/** Time left right now for each side (only the side to move is ticking). */
export function clocksNow(g: ClockState, now: number): { w: number; b: number } | null {
  if (!isLive(g.tc)) return null;
  let w = g.white_ms ?? 0;
  let b = g.black_ms ?? 0;
  if (g.turn_started_at != null) {
    const used = now - g.turn_started_at;
    if (g.turn === "w") w = Math.max(0, w - used);
    else b = Math.max(0, b - used);
  }
  return { w, b };
}

export function formatClock(ms: number): string {
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

// ---------- Ratings (Elo) ----------

export const START_RATING = 1200;
export const START_PUZZLE_RATING = 1500;
const K = 32;

export function expectedScore(rating: number, opponent: number): number {
  return 1 / (1 + 10 ** ((opponent - rating) / 400));
}

/** Rating change for a player who scored `score` (1 win, 0.5 draw, 0 loss). */
export function eloDelta(rating: number, opponent: number, score: number): number {
  return Math.round(K * (score - expectedScore(rating, opponent)));
}

// ---------- Daily day ----------

export const DEFAULT_TIME_ZONE = "America/Chicago";
const dayFormatters = new Map<string, Intl.DateTimeFormat>();

export function checkTimeZone(timeZone: string | undefined): string {
  const tz = timeZone?.trim() || DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    console.error(`"${tz}" isn't a time zone name, using UTC. Use a name like America/Chicago.`);
    return "UTC";
  }
}

/** The calendar day as YYYY-MM-DD in the bot's time zone. The daily puzzle changes at its midnight. */
export function dayKey(now: Date = new Date(), timeZone = "UTC"): string {
  let fmt = dayFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormatters.set(timeZone, fmt);
  }
  return fmt.format(now);
}
