import { expect, it } from "vitest";
import { lostPieces } from "../activity/graveyard";
import { START_FEN } from "../src/chess";

it("works out lost pieces from the position, counting promotions against pawns", () => {
  expect(lostPieces(START_FEN)).toEqual({ w: [], b: [] });
  // White lost a knight and a pawn; Black lost the queen.
  expect(lostPieces("rnb1kbnr/pppppppp/8/8/8/8/PPPP1PPP/R1BQKBNR w KQkq - 0 1")).toEqual({ w: ["n", "p"], b: ["q"] });
  // White promoted the e-pawn to a second queen and lost the h1 rook: the pawn became the queen, so only the rook is lost.
  expect(lostPieces("rnbqkbnr/pppppppp/8/8/8/8/PPPP1PPP/RNBQKBNQ w - - 0 1").w).toEqual(["r"]);
});
