import { describe, expect, it } from "vitest";
import { START_FEN } from "../src/chess";
import { puzzleFromLichess, puzzleMove, solutionSans } from "../src/puzzles";

const scholars = { game: { pgn: "e4 e5 Bc4 Nc6 Qh5 Nf6" }, puzzle: { id: "abc12", rating: 900, solution: ["h5f7"], initialPly: 5, themes: ["mateIn1"] } };

describe("puzzleFromLichess", () => {
  it("sets up the position from the game's moves", () => {
    const p = puzzleFromLichess(scholars, 1)!;
    expect(p.fen).toBe("r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4");
    expect(p).toMatchObject({ id: "abc12", rating: 900, solution: "h5f7", themes: "mateIn1", last_move: "g8f6" });
  });

  it("copes with move numbers and an initialPly counted the other way", () => {
    const p = puzzleFromLichess({ ...scholars, game: { pgn: "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6" }, puzzle: { ...scholars.puzzle, initialPly: 6 } }, 1)!;
    expect(p.solution).toBe("h5f7");
    expect(p.fen.split(" ")[1]).toBe("w");
  });

  it("gives up on a puzzle that doesn't make sense", () => {
    expect(puzzleFromLichess({ ...scholars, puzzle: { ...scholars.puzzle, solution: ["a1a8"] } }, 1)).toBeNull();
    expect(puzzleFromLichess({}, 1)).toBeNull();
  });
});

describe("puzzleMove", () => {
  const solution = ["e2e4", "e7e5", "g1f3"];

  it("plays the reply after a right move, and finishes on the last one", () => {
    const first = puzzleMove(START_FEN, solution, 0, "e4");
    expect(first).toMatchObject({ kind: "correct", solved: false, step: 2 });
    if (first.kind !== "correct") return;
    expect(first.reply?.san).toBe("e5");
    expect(puzzleMove(first.fen, solution, 2, "Nf3")).toMatchObject({ kind: "correct", solved: true, step: 3 });
  });

  it("says when a move is wrong or not legal", () => {
    expect(puzzleMove(START_FEN, solution, 0, "d4").kind).toBe("wrong");
    expect(puzzleMove(START_FEN, solution, 0, "Ke2").kind).toBe("illegal");
  });

  it("accepts any checkmate, not just the listed one", () => {
    // Two ways to mate; the listed one is Ra8, Rb8 works too.
    const fen = "6k1/5ppp/8/8/8/8/8/RR4K1 w - - 0 1";
    expect(puzzleMove(fen, ["a1a8"], 0, "Rb8")).toMatchObject({ kind: "correct", solved: true });
  });

  it("writes out the solution", () => {
    expect(solutionSans(START_FEN, solution, 0)).toEqual(["e4", "e5", "Nf3"]);
  });
});
