// The bot opponent.
//
// Cloudflare's free plan only allows about 10ms of CPU per request, far too
// little to search chess positions. So stronger levels ask a free hosted
// Stockfish (https://chess-api.com) for the move. Waiting on the network costs
// no CPU. Level 1 and the fallback (if that site is down) use a tiny built-in
// "look one move ahead" player.

import { Chess, type Move } from "chess.js";

export interface BotLevel {
  level: number;
  name: string;
  /** Stockfish search depth, or 0 to use only the built-in player. */
  depth: number;
  /** Chance of playing the built-in player's move instead of Stockfish's. */
  weakChance: number;
}

export const BOT_LEVELS: BotLevel[] = [
  { level: 1, name: "Beginner", depth: 0, weakChance: 1 },
  { level: 2, name: "Casual", depth: 2, weakChance: 0.4 },
  { level: 3, name: "Club", depth: 5, weakChance: 0.15 },
  { level: 4, name: "Expert", depth: 10, weakChance: 0.04 },
  { level: 5, name: "Master", depth: 18, weakChance: 0 },
];

export const botLevel = (n: number) => BOT_LEVELS.find((l) => l.level === n) ?? BOT_LEVELS[2];
export const botName = (n: number) => `Gambit Bot (${botLevel(n).name})`;

const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

/**
 * The built-in player: grabs material, avoids hanging the piece it moves, and
 * always takes a mate in one. `randomness` 0..1 mixes in random moves.
 */
export function simpleMove(fen: string, randomness: number, rand: () => number = Math.random): string {
  const chess = new Chess(fen);
  const moves = chess.moves({ verbose: true });
  if (rand() < randomness * 0.5) return uci(moves[Math.floor(rand() * moves.length)]);
  let best: Move[] = [];
  let bestScore = -Infinity;
  for (const m of moves) {
    let score = (m.captured ? VALUE[m.captured] : 0) + (m.promotion ? VALUE[m.promotion] - 1 : 0);
    chess.move(m);
    if (chess.isCheckmate()) score += 1000;
    else if (chess.isDraw()) score -= 2;
    else {
      if (chess.inCheck()) score += 0.3;
      // Would the moved piece just be taken?
      if (chess.isAttacked(m.to, chess.turn())) score -= VALUE[m.promotion ?? m.piece] * (chess.isAttacked(m.to, m.color) ? 0.5 : 1);
    }
    chess.undo();
    score += rand() * (0.4 + randomness * 2);
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = [m];
    } else if (Math.abs(score - bestScore) < 1e-9) best.push(m);
  }
  return uci(best[Math.floor(rand() * best.length)]);
}

const uci = (m: Move) => m.from + m.to + (m.promotion ?? "");

export interface EngineResult {
  move: string;
  /** Evaluation in pawns from White's side, when Stockfish answered. */
  eval?: number;
  mate?: number | null;
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** Ask the hosted Stockfish for its best move. Returns null if it can't be reached in time. */
export async function stockfish(fen: string, depth: number, fetcher: Fetcher = fetch, timeoutMs = 4000): Promise<EngineResult | null> {
  try {
    const res = await fetcher("https://chess-api.com/v1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fen, depth, maxThinkingTime: 100 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      console.warn("chess-api.com answered", res.status);
      return null;
    }
    const data = (await res.json()) as unknown;
    const list = Array.isArray(data) ? data : [data];
    const pick = (list.find((d) => d?.type === "bestmove") ?? list[0]) as { move?: string; eval?: number; mate?: number | null } | undefined;
    if (!pick?.move || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(pick.move)) return null;
    return { move: pick.move, eval: typeof pick.eval === "number" ? pick.eval : undefined, mate: pick.mate ?? null };
  } catch (err) {
    console.warn("chess-api.com failed", err);
    return null;
  }
}

/** Pick the bot's move at a level. Always returns a legal move. */
export async function botMove(fen: string, level: number, fetcher: Fetcher = fetch, rand: () => number = Math.random): Promise<string> {
  const l = botLevel(level);
  if (l.depth === 0 || rand() < l.weakChance) return simpleMove(fen, l.level === 1 ? 0.6 : 0.15, rand);
  const sf = await stockfish(fen, l.depth, fetcher);
  if (sf && new Chess(fen).moves({ verbose: true }).some((m) => uci(m) === sf.move)) return sf.move;
  return simpleMove(fen, 0, rand);
}

/**
 * Should the bot accept a draw offer? Only if Stockfish says the bot is
 * clearly worse (or it's a dead-level position). Beginner always accepts.
 */
export async function botAcceptsDraw(fen: string, level: number, botColor: "w" | "b", fetcher: Fetcher = fetch): Promise<boolean> {
  if (level === 1) return true;
  const sf = await stockfish(fen, 12, fetcher);
  if (!sf || sf.eval === undefined) return false;
  const forBot = botColor === "w" ? sf.eval : -sf.eval;
  if (sf.mate != null) return (botColor === "w" ? sf.mate : -sf.mate) < 0;
  return forBot < -1.5;
}
