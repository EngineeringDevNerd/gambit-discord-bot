import { describe, expect, it } from "vitest";
import { handleAutocomplete, handleCommand } from "../src/handlers";
import { command, isPrivate, text, world } from "./helpers";

// A made-up 3-move "puzzle" from the start of a game, so the steps are easy to follow.
const lichess = (id: string, rating: number) =>
  Response.json({ game: { pgn: "e4 e5 Nf3 Nc6 Bc4 Nf6" }, puzzle: { id, rating, solution: ["f3g5", "d7d5", "e4d5"], initialPly: 5, themes: [] } });

describe("puzzles", () => {
  it("runs the daily puzzle: private board, public no-spoiler note, rating change, once a day", async () => {
    const urls: string[] = [];
    const w = world(async (url) => {
      urls.push(url);
      return lichess("daily1", 1500);
    });
    const start = await handleCommand(w.ctx(command("alice", "puzzle", "daily")));
    expect(isPrivate(start)).toBe(true);
    expect(text(start)).toContain("Daily puzzle** (2026-12-06) · rated 1500");
    expect(text(start)).toContain("You play **White**");
    expect(start.files?.[0].name).toBe("puzzle.png");

    const choices = await handleAutocomplete(w.store, command("alice", "solve", undefined, { move: "ng" }, "move"));
    expect(choices.map((c) => c.value).sort()).toEqual(["f3g1", "f3g5"]);

    const step = await handleCommand(w.ctx(command("alice", "solve", undefined, { move: "f3g5" })));
    expect(text(step)).toContain("✅ **Ng5** is right. The reply was **d5**.");
    const done = await handleCommand(w.ctx(command("alice", "solve", undefined, { move: "exd5" })));
    expect(text(done)).toContain("Puzzle solved");
    expect(text(done)).toContain("Puzzle rating: 1516 (+16)");
    expect(w.later.length).toBe(1); // the public "solved today's puzzle" note

    const again = await handleCommand(w.ctx(command("alice", "puzzle", "daily")));
    expect(text(again)).toContain("already done today's puzzle (solved ✅)");

    // Bob gets the same daily puzzle without another trip to Lichess, and misses it.
    const bob = await handleCommand(w.ctx(command("bob", "puzzle", "daily")));
    expect(text(bob)).toContain("rated 1500");
    expect(urls).toEqual(["https://lichess.org/api/puzzle/daily"]);
    const miss = await handleCommand(w.ctx(command("bob", "solve", undefined, { move: "d4" })));
    expect(text(miss)).toContain("❌ **d4** isn't it. The solution was **Ng5 d5 exd5**");
    expect(text(miss)).toContain("Puzzle rating: 1484 (−16)");

    const board = await handleCommand(w.ctx(command("alice", "leaderboard", undefined, { by: "puzzle" })));
    expect(text(board)).toMatch(/🥇 \*\*Player alice\*\* · 1516[\s\S]*🥈 \*\*Player bob\*\* · 1484/);
  });

  it("gives random puzzles near your rating, and doesn't rate a repeat", async () => {
    const w = world(async (url) => {
      expect(url).toContain("difficulty=normal");
      return lichess("rand1", 1600);
    });
    const r = await handleCommand(w.ctx(command("alice", "puzzle", "random")));
    expect(text(r)).toContain("rated 1600");
    const gaveUp = await handleCommand(w.ctx(command("alice", "puzzle", "giveup")));
    expect(text(gaveUp)).toContain("The solution was: **Ng5 d5 exd5**");
    expect(text(gaveUp)).toContain("Puzzle rating: 1488 (−12)");

    // Lichess hands back the same one: it's stored, and there's nothing new to fall back on.
    const again = await handleCommand(w.ctx(command("alice", "puzzle", "random")));
    expect(text(again)).toContain("couldn't get a puzzle");
  });

  it("says so when Lichess can't be reached", async () => {
    const w = world();
    const r = await handleCommand(w.ctx(command("alice", "puzzle", "daily")));
    expect(text(r)).toContain("couldn't get a puzzle from Lichess");
  });
});
