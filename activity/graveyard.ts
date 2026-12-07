// Which pieces each side has lost, for the graveyard next to each player's name.

const START_COUNT: Record<string, number> = { q: 1, r: 2, b: 2, n: 2, p: 8 };
export const VALUE: Record<string, number> = { q: 9, r: 5, b: 3, n: 3, p: 1 };
const ORDER = ["q", "r", "b", "n", "p"];

/** Pieces each side has lost, worked out from what's left on the board. */
export function lostPieces(fen: string): Record<"w" | "b", string[]> {
  const count: Record<string, number> = {};
  for (const ch of fen.split(" ")[0]) if (/[a-z]/i.test(ch)) count[ch] = (count[ch] ?? 0) + 1;
  const lost: Record<"w" | "b", string[]> = { w: [], b: [] };
  for (const color of ["w", "b"] as const) {
    const has = (t: string) => count[color === "w" ? t.toUpperCase() : t] ?? 0;
    // A promoted pawn shows up as an extra queen (or other piece), so it counts against the pawns.
    let promoted = 0;
    for (const t of ["q", "r", "b", "n"]) promoted += Math.max(0, has(t) - START_COUNT[t]);
    for (const t of ORDER) {
      const missing = t === "p" ? START_COUNT.p - has("p") - promoted : START_COUNT[t] - has(t);
      for (let i = 0; i < missing; i++) lost[color].push(t);
    }
  }
  return lost;
}

