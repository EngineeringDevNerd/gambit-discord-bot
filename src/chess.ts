// Chess rules on top of chess.js, plus the bits chess.js can't know on its own
// because we store only the current position (not the whole game) between moves:
// threefold repetition and the move list for the PGN.

import { Chess, type Move } from "chess.js";

export type Color = "w" | "b";
export const other = (c: Color): Color => (c === "w" ? "b" : "w");
export const colorName = (c: Color) => (c === "w" ? "White" : "Black");

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** The part of a FEN that decides whether two positions are "the same" for repetition. */
export function positionKey(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}

export type EndReason =
  | "checkmate" | "stalemate" | "repetition" | "fifty-move" | "insufficient"
  | "resign" | "timeout" | "agreement" | "aborted";

export interface Ending {
  /** Winner, or null for a draw (and for an aborted game). */
  winner: Color | null;
  reason: EndReason;
}

export interface PlayedMove {
  san: string;
  uci: string;
  from: string;
  to: string;
  fen: string;
}

/** Find a legal move from what a player typed: "e4", "Nf3", "exd5", "O-O", "e2e4", "e7e8q". */
export function findMove(chess: Chess, input: string): Move | null {
  const text = input.trim().replace(/[!?]+$/, "").replace(/0/g, "O");
  const moves = chess.moves({ verbose: true });
  const uci = text.toLowerCase().replace(/[-\s]/g, "");
  const norm = (s: string) => s.replace(/[+#]/g, "").replace("=", "");
  for (const m of moves) {
    if (m.from + m.to + (m.promotion ?? "") === uci) return m;
    // A bare promotion like e7e8 means a queen.
    if (!m.promotion || m.promotion === "q") if (m.from + m.to === uci) return m;
  }
  const want = norm(text);
  for (const m of moves) if (norm(m.san) === want) return m;
  // Forgiving: lower-case piece letters ("nf3"), and a promotion without a piece ("e8" means "e8=Q").
  const lower = want.toLowerCase();
  const loose = moves.filter((m) => norm(m.san).toLowerCase() === lower);
  if (loose.length === 1) return loose[0];
  // "bxc3" could be a pawn or a bishop. A lower-case b means the pawn.
  if (loose.length > 1) return loose.find((m) => m.piece === "p") ?? null;
  const promo = moves.find((m) => m.promotion === "q" && norm(m.san).toLowerCase() === lower + "q");
  if (promo) return promo;
  return null;
}

export function toPlayed(m: Move, fenAfter: string): PlayedMove {
  return { san: m.san, uci: m.from + m.to + (m.promotion ?? ""), from: m.from, to: m.to, fen: fenAfter };
}

/**
 * Has the game ended on the board after the last move?
 * `history` holds the position keys of every earlier position, for repetition.
 */
export function boardEnding(chess: Chess, history: string[]): Ending | null {
  if (chess.isCheckmate()) return { winner: other(chess.turn()), reason: "checkmate" };
  if (chess.isStalemate()) return { winner: null, reason: "stalemate" };
  if (chess.isInsufficientMaterial()) return { winner: null, reason: "insufficient" };
  const key = positionKey(chess.fen());
  if (history.filter((k) => k === key).length + 1 >= 3) return { winner: null, reason: "repetition" };
  if (Number(chess.fen().split(" ")[4]) >= 100) return { winner: null, reason: "fifty-move" };
  return null;
}

/** Board for the picture: rank 8 first, cells like "wk" or null. */
export function boardCells(chess: Chess): Array<Array<string | null>> {
  return chess.board().map((rank) => rank.map((p) => (p ? p.color + p.type : null)));
}

/** Square of the side-to-move's king if it is in check. */
export function checkSquare(chess: Chess): string | null {
  if (!chess.inCheck()) return null;
  for (const rank of chess.board()) for (const p of rank) if (p && p.type === "k" && p.color === chess.turn()) return p.square;
  return null;
}

/** Legal moves, in SAN, for autocomplete. */
export function legalSans(fen: string): string[] {
  return new Chess(fen).moves();
}

export function endingText(e: Ending): string {
  const who = e.winner ? `${colorName(e.winner)} wins` : "Draw";
  const why: Record<EndReason, string> = {
    checkmate: "by checkmate",
    stalemate: "by stalemate",
    repetition: "by threefold repetition",
    "fifty-move": "by the 50-move rule",
    insufficient: "(not enough pieces left to checkmate)",
    resign: "by resignation",
    timeout: "on time",
    agreement: "by agreement",
    aborted: "",
  };
  return e.reason === "aborted" ? "Game aborted" : `${who} ${why[e.reason]}`;
}

/** Turn a list of SAN moves into "1. e4 e5 2. Nf3 ..." */
export function moveText(sans: string[], startMoveNumber = 1, blackFirst = false): string {
  const parts: string[] = [];
  let n = startMoveNumber;
  let i = 0;
  if (blackFirst && sans.length) {
    parts.push(`${n}... ${sans[0]}`);
    n++;
    i = 1;
  }
  for (; i < sans.length; i += 2) parts.push(`${n++}. ${sans[i]}${sans[i + 1] ? " " + sans[i + 1] : ""}`);
  return parts.join(" ");
}

export { Chess };
