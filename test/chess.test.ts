import { describe, expect, it } from "vitest";
import { Chess, START_FEN, boardEnding, findMove, moveText, positionKey } from "../src/chess";

const find = (fen: string, input: string) => findMove(new Chess(fen), input)?.san ?? null;

describe("findMove", () => {
  it("understands SAN, UCI, castling with zeros, and lower-case pieces", () => {
    expect(find(START_FEN, "e4")).toBe("e4");
    expect(find(START_FEN, "e2e4")).toBe("e4");
    expect(find(START_FEN, "Nf3")).toBe("Nf3");
    expect(find(START_FEN, "nf3")).toBe("Nf3");
    expect(find(START_FEN, "g1-f3")).toBe("Nf3");
    expect(find(START_FEN, "e5")).toBeNull();
    const castle = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
    expect(find(castle, "O-O")).toBe("O-O");
    expect(find(castle, "0-0-0")).toBe("O-O-O");
    expect(find(castle, "e1g1")).toBe("O-O");
  });

  it("promotes to a queen unless told otherwise", () => {
    const fen = "8/4P3/8/8/8/8/k7/4K3 w - - 0 1";
    expect(find(fen, "e8")).toBe("e8=Q");
    expect(find(fen, "e7e8")).toBe("e8=Q");
    expect(find(fen, "e7e8n")).toBe("e8=N");
    expect(find(fen, "e8=R")).toBe("e8=R");
  });

  it("reads a lower-case b as the pawn when a bishop could take too", () => {
    const fen = "4k3/8/8/B7/8/2n5/1P6/4K3 w - - 0 1";
    expect(find(fen, "bxc3")).toBe("bxc3");
    expect(find(fen, "Bxc3")).toBe("Bxc3");
  });
});

describe("boardEnding", () => {
  it("spots checkmate and stalemate", () => {
    const mate = new Chess();
    for (const m of ["f3", "e5", "g4", "Qh4#"]) mate.move(m);
    expect(boardEnding(mate, [])).toEqual({ winner: "b", reason: "checkmate" });
    expect(boardEnding(new Chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"), [])).toEqual({ winner: null, reason: "stalemate" });
  });

  it("counts repetition from the stored history", () => {
    const chess = new Chess();
    const history: string[] = [];
    for (const m of ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1"]) {
      history.push(positionKey(chess.fen()));
      chess.move(m);
      expect(boardEnding(chess, history)).toBeNull();
    }
    history.push(positionKey(chess.fen()));
    chess.move("Ng8"); // start position for the third time
    expect(boardEnding(chess, history)).toEqual({ winner: null, reason: "repetition" });
  });
});

it("writes a move list", () => {
  expect(moveText(["e4", "e5", "Nf3"])).toBe("1. e4 e5 2. Nf3");
});
