// Chess puzzles from Lichess (https://lichess.org/api#tag/Puzzles). Free, no
// account needed. Each puzzle is fetched once and kept in the database.

import { Chess, findMove, type PlayedMove, toPlayed } from "./chess";
import type { Puzzle } from "./db";

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

interface LichessPuzzle {
  game?: { pgn?: string };
  puzzle?: { id?: string; rating?: number; solution?: string[]; initialPly?: number; themes?: string[] };
}

/** Turn Lichess's answer into a puzzle: the position to solve, and the moves. */
export function puzzleFromLichess(data: LichessPuzzle, now: number): Puzzle | null {
  const p = data.puzzle;
  const pgn = data.game?.pgn;
  if (!p?.id || !p.solution?.length || !pgn) return null;
  const sans = pgn
    .split(/\s+/)
    .map((t) => t.replace(/^\d+\.+/, ""))
    .filter((t) => t && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t));
  // The game's moves lead up to the puzzle. Lichess sends them up to and
  // including the opponent's last move, but check, in case that ever changes.
  const tries = [...new Set([(p.initialPly ?? -1) + 1, p.initialPly ?? -1, sans.length])].filter((n) => n > 0 && n <= sans.length);
  for (const n of tries) {
    const chess = new Chess();
    let last = null;
    try {
      for (let i = 0; i < n; i++) last = chess.move(sans[i]);
    } catch {
      continue;
    }
    if (chess.moves({ verbose: true }).some((m) => m.from + m.to + (m.promotion ?? "") === p.solution![0])) {
      return { id: p.id, fen: chess.fen(), solution: p.solution.join(" "), rating: p.rating ?? 1500, themes: (p.themes ?? []).join(" "), last_move: last ? last.from + last.to : null, fetched_at: now };
    }
  }
  return null;
}

async function fetchPuzzle(path: string, now: number, fetcher: Fetcher): Promise<Puzzle | null> {
  try {
    const res = await fetcher(`https://lichess.org${path}`, {
      headers: { accept: "application/json", "user-agent": "GambitDiscordBot" },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      console.warn(`Lichess ${path} answered`, res.status);
      return null;
    }
    return puzzleFromLichess((await res.json()) as LichessPuzzle, now);
  } catch (err) {
    console.warn(`Lichess ${path} failed`, err);
    return null;
  }
}

export const fetchDailyPuzzle = (now: number, fetcher: Fetcher = fetch) => fetchPuzzle("/api/puzzle/daily", now, fetcher);

/**
 * A random puzzle, roughly at a rating. Lichess picks it; without an account it
 * aims at 1500, and `difficulty` shifts that by about 300 a step.
 */
export function fetchRandomPuzzle(rating: number, now: number, fetcher: Fetcher = fetch) {
  const diff = rating - 1500;
  const difficulty = diff < -450 ? "easiest" : diff < -150 ? "easier" : diff < 150 ? "normal" : diff < 450 ? "harder" : "hardest";
  return fetchPuzzle(`/api/puzzle/next?difficulty=${difficulty}`, now, fetcher);
}

export type PuzzleStep =
  | { kind: "illegal" }
  | { kind: "wrong"; played: PlayedMove }
  | { kind: "correct"; played: PlayedMove; reply: PlayedMove | null; solved: boolean; fen: string; step: number };

/** Check a move in a puzzle. Any move that checkmates counts, even if it's not the listed one. */
export function puzzleMove(fen: string, solution: string[], step: number, input: string): PuzzleStep {
  const chess = new Chess(fen);
  const move = findMove(chess, input);
  if (!move) return { kind: "illegal" };
  chess.move(move);
  const played = toPlayed(move, chess.fen());
  const expected = solution[step];
  if (played.uci !== expected && !chess.isCheckmate()) return { kind: "wrong", played };
  if (chess.isCheckmate() || step + 1 >= solution.length) return { kind: "correct", played, reply: null, solved: true, fen: chess.fen(), step: step + 1 };
  const replyUci = solution[step + 1];
  const reply = chess.move({ from: replyUci.slice(0, 2), to: replyUci.slice(2, 4), promotion: replyUci[4] });
  const replied = toPlayed(reply, chess.fen());
  const next = step + 2;
  return { kind: "correct", played, reply: replied, solved: next >= solution.length, fen: chess.fen(), step: next };
}

/** The rest of the solution in SAN, from a position, for showing after a miss. */
export function solutionSans(fen: string, solution: string[], step: number): string[] {
  const chess = new Chess(fen);
  const out: string[] = [];
  for (const u of solution.slice(step)) {
    try {
      out.push(chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san);
    } catch {
      break;
    }
  }
  return out;
}
