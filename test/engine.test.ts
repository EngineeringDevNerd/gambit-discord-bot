import { describe, expect, it } from "vitest";
import { botMove, simpleMove, stockfish } from "../src/engine";
import { START_FEN } from "../src/chess";

let seed = 1;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

describe("simpleMove", () => {
  it("always takes a mate in one, and grabs a free queen", () => {
    for (let n = 0; n < 20; n++) {
      expect(simpleMove("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", 0, rand)).toBe("a1a8");
      expect(simpleMove("4k3/8/8/3q4/8/8/3R4/4K3 w - - 0 1", 0, rand)).toBe("d2d5");
    }
  });
});

describe("botMove", () => {
  it("uses Stockfish's move when the site answers", async () => {
    const fetcher = async () => Response.json({ type: "bestmove", move: "d2d4", eval: 0.3 });
    expect(await botMove(START_FEN, 5, fetcher, rand)).toBe("d2d4");
    expect(await stockfish(START_FEN, 10, fetcher)).toEqual({ move: "d2d4", eval: 0.3, mate: null });
  });

  it("falls back to its own move if the site is down or answers nonsense", async () => {
    const down = async () => new Response("nope", { status: 500 });
    const junk = async () => Response.json({ move: "e2e5" });
    for (const f of [down, junk]) {
      const m = await botMove(START_FEN, 5, f, rand);
      expect(m).toMatch(/^[a-h][1-8][a-h][1-8]$/);
      expect(m).not.toBe("e2e5");
    }
  });

  it("level 1 never calls the site", async () => {
    let calls = 0;
    const counting = async () => {
      calls++;
      return Response.json({ move: "e2e4" });
    };
    for (let n = 0; n < 10; n++) await botMove(START_FEN, 1, counting, rand);
    expect(calls).toBe(0);
  });
});
