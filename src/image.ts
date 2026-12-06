// Draws the chess board as a PNG picture.
//
// Pieces and coordinate labels come from pre-rendered masks (src/pieces.ts),
// and every square is drawn once per Worker and then copied, so a whole board
// costs only a few milliseconds of CPU.

import { LABELS, LABEL_SIZE, PIECES, PIECE_SIZE, SHADES } from "./pieces";
import { Palette, blend, encodePng, hex, type RGB } from "./png";

export const SQUARE = PIECE_SIZE;
const SIZE = SQUARE * 8;

const COLORS = {
  light: hex("#f0d9b5"),
  dark: hex("#b58863"),
  lightMoved: hex("#cdd26a"),
  darkMoved: hex("#aaa23a"),
  check: hex("#e8574f"),
  white: hex("#fafafa"),
  black: hex("#1c1c1c"),
};

type Shade = "light" | "dark" | "lightMoved" | "darkMoved" | "check";
const SHADE_LIST: Shade[] = ["light", "dark", "lightMoved", "darkMoved", "check"];

const palette = new Palette();
palette.add(COLORS.light);
// Every piece colour mix, on every square colour.
const inkColor = (ink: number): RGB => blend(COLORS.white, COLORS.black, ink / (SHADES - 1));
const pieceShades = new Map<Shade, Uint8Array>(); // index alpha*SHADES+ink -> palette index
for (const s of SHADE_LIST) {
  const table = new Uint8Array(SHADES * SHADES);
  for (let a = 0; a < SHADES; a++) for (let ink = 0; ink < SHADES; ink++) table[a * SHADES + ink] = palette.add(blend(inkColor(ink), COLORS[s], a / (SHADES - 1)));
  pieceShades.set(s, table);
}
// Labels use the other square colour.
const labelColor = (s: Shade): RGB => (s === "light" || s === "lightMoved" ? COLORS.dark : COLORS.light);
const labelShades = new Map<Shade, Uint8Array>();
for (const s of SHADE_LIST) {
  const table = new Uint8Array(SHADES);
  for (let l = 0; l < SHADES; l++) table[l] = palette.add(blend(labelColor(s), COLORS[s], l / (SHADES - 1)));
  labelShades.set(s, table);
}

const decode = (b64: string) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
const pieceMasks = new Map<string, Uint8Array>();
const labelMasks = new Map<string, Uint8Array>();
const pieceMask = (p: string) => pieceMasks.get(p) ?? pieceMasks.set(p, decode(PIECES[p])).get(p)!;
const labelMask = (l: string) => labelMasks.get(l) ?? labelMasks.set(l, decode(LABELS[l])).get(l)!;

// Squares (background + piece) are drawn once per Worker, then copied.
const squareCache = new Map<string, Uint8Array>();
function squareTile(shade: Shade, piece: string | null): Uint8Array {
  const key = `${shade}${piece ?? ""}`;
  let tile = squareCache.get(key);
  if (tile) return tile;
  tile = new Uint8Array(SQUARE * SQUARE).fill(palette.add(COLORS[shade]));
  if (piece) {
    const mask = pieceMask(piece);
    const table = pieceShades.get(shade)!;
    for (let i = 0; i < mask.length; i++) if (mask[i] >= SHADES) tile[i] = table[mask[i]];
  }
  squareCache.set(key, tile);
  return tile;
}

export interface BoardPictureOptions {
  /** Board from FEN: 8 ranks top (rank 8) to bottom, each 8 cells of "wk" style or null. */
  board: Array<Array<string | null>>;
  /** Draw from Black's side (a1 at top-right). */
  flipped?: boolean;
  /** Last move's from/to squares, like "e2" and "e4", to highlight. */
  lastMove?: [string, string] | null;
  /** Square of a king in check, like "e1". */
  check?: string | null;
}

const FILES = "abcdefgh";

export function boardPicture(opts: BoardPictureOptions): Uint8Array {
  const { board, flipped = false, lastMove = null, check = null } = opts;
  const pixels = new Uint8Array(SIZE * SIZE);
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      // Board array is rank 8 first, file a first.
      const r = flipped ? 7 - row : row;
      const f = flipped ? 7 - col : col;
      const name = FILES[f] + String(8 - r);
      const isLight = (r + f) % 2 === 0;
      const moved = lastMove != null && (lastMove[0] === name || lastMove[1] === name);
      const shade: Shade = check === name ? "check" : moved ? (isLight ? "lightMoved" : "darkMoved") : isLight ? "light" : "dark";
      const tile = squareTile(shade, board[r][f]);
      const x0 = col * SQUARE;
      const y0 = row * SQUARE;
      for (let dy = 0; dy < SQUARE; dy++) pixels.set(tile.subarray(dy * SQUARE, (dy + 1) * SQUARE), (y0 + dy) * SIZE + x0);
      // Coordinates: ranks down the left edge, files along the bottom.
      const table = labelShades.get(shade)!;
      if (col === 0) drawLabel(pixels, labelMask(String(8 - r)), x0 + 1, y0 + 1, table);
      if (row === 7) drawLabel(pixels, labelMask(FILES[f]), x0 + SQUARE - LABEL_SIZE - 1, y0 + SQUARE - LABEL_SIZE - 1, table);
    }
  }
  return encodePng(SIZE, SIZE, pixels, palette);
}

function drawLabel(pixels: Uint8Array, mask: Uint8Array, x: number, y: number, table: Uint8Array): void {
  for (let dy = 0; dy < LABEL_SIZE; dy++) {
    for (let dx = 0; dx < LABEL_SIZE; dx++) {
      const l = mask[dy * LABEL_SIZE + dx];
      if (l) pixels[(y + dy) * SIZE + x + dx] = table[l];
    }
  }
}

// Warm up when the Worker starts (start-up has its own, larger CPU budget).
function warmUp(): void {
  const pieces = Object.keys(PIECES);
  const board: Array<Array<string | null>> = [];
  for (let r = 0; r < 8; r++) board.push(Array.from({ length: 8 }, (_, f) => pieces[(r * 8 + f) % 12]));
  boardPicture({ board, lastMove: ["a1", "b1"], check: "c1" });
  board.push(...board.splice(0, 1)); // shift so every piece lands on both colours
  boardPicture({ board, flipped: true, lastMove: ["a2", "b2"] });
}
warmUp();
