import { describe, expect, it } from "vitest";
import { handleAutocomplete, handleCommand, handleComponent, sweep } from "../src/handlers";
import { command, isPrivate, press, text, world, type TestWorld } from "./helpers";

const run = (w: TestWorld, i: ReturnType<typeof command>) => (i.type === 3 ? handleComponent(w.ctx(i)) : handleCommand(w.ctx(i)));
const challengeId = (r: Awaited<ReturnType<typeof handleCommand>>) =>
  ((r.data?.components?.[0] as { components: Array<{ custom_id: string }> }).components[0].custom_id).split(":")[1];

/** Alice challenges Bob as White and Bob accepts. */
async function startGame(w: TestWorld, values: Record<string, unknown> = {}) {
  const c = await run(w, command("alice", "gambit", "play", { opponent: "bob", color: "w", ...values }));
  expect(text(c)).toContain("challenges <@bob>");
  expect(c.data?.allowed_mentions?.users).toEqual(["bob"]);
  const accepted = await run(w, press("bob", `accept:${challengeId(c)}`));
  expect(text(accepted)).toContain("Player bob accepted");
  expect(accepted.files?.[0].name).toBe("board.png");
  return accepted;
}

describe("player vs player", () => {
  it("plays a rated game to checkmate and updates ratings", async () => {
    const w = world();
    await startGame(w);
    expect(isPrivate(await run(w, command("bob", "move", undefined, { move: "e5" })))).toBe(true); // not Bob's turn
    for (const [who, m] of [["alice", "f3"], ["bob", "e5"], ["alice", "g4"]] as const) {
      const r = await run(w, command(who, "move", undefined, { move: m }));
      expect(text(r)).toContain(`played **${m}**`);
    }
    const end = await run(w, command("bob", "move", undefined, { move: "d8h4" }));
    expect(text(end)).toContain("Black wins by checkmate");
    expect(text(end)).toContain("Player alice −16 · Player bob +16");
    expect(end.files?.map((f) => f.name)).toEqual(["board.png", expect.stringMatching(/\.pgn$/)]);
    const pgn = new TextDecoder().decode(end.files![1].data);
    expect(pgn).toContain('[Result "0-1"]');
    expect(pgn).toContain("1. f3 e5 2. g4 Qh4# 0-1");

    const board = await run(w, command("bob", "leaderboard", undefined, {}));
    expect(text(board)).toMatch(/🥇 \*\*Player bob\*\* · 1216[\s\S]*🥈 \*\*Player alice\*\* · 1184/);
    const stats = await run(w, command("alice", "stats", undefined, {}));
    expect(text(stats)).toContain("rating **1184** · 1 played · 0 W / 1 L / 0 D");
  });

  it("pings the opponent in correspondence games but not live ones", async () => {
    const w = world();
    await startGame(w, { time: "corr3" });
    const r = await run(w, command("alice", "move", undefined, { move: "e4" }));
    expect(r.data?.allowed_mentions?.users).toEqual(["bob"]);
    expect(text(r)).toContain("Move due <t:");

    const live = world();
    await startGame(live, { time: "5+0" });
    live.now += 7_000;
    const r2 = await run(live, command("alice", "move", undefined, { move: "e4" }));
    expect(r2.data?.allowed_mentions?.users).toBeUndefined();
    expect(text(r2)).toContain("White 4:53 · Black 5:00");
  });

  it("handles draw offers", async () => {
    const w = world();
    await startGame(w);
    await run(w, command("alice", "move", undefined, { move: "e4" }));
    const offer = await run(w, command("bob", "gambit", "draw"));
    expect(text(offer)).toContain("offers a draw");
    // Bob moving keeps his own offer open; Alice moving turns it down.
    await run(w, command("bob", "move", undefined, { move: "e5" }));
    const r = await run(w, command("alice", "move", undefined, { move: "Nf3" }));
    expect(text(r)).not.toContain("offers a draw");
    await run(w, command("bob", "gambit", "draw"));
    const agreed = await run(w, command("alice", "gambit", "draw"));
    expect(text(agreed)).toContain("Draw by agreement");
  });

  it("aborts instead of scoring if someone resigns before both have moved", async () => {
    const w = world();
    await startGame(w);
    const r = await run(w, command("bob", "gambit", "resign"));
    expect(text(r)).toContain("Game aborted");
    expect(text(r)).not.toContain("Rating");
  });

  it("ends a live game when the clock runs out, on the next look or the timer", async () => {
    const w = world();
    await startGame(w, { time: "5+0" });
    await run(w, command("alice", "move", undefined, { move: "e4" }));
    await run(w, command("bob", "move", undefined, { move: "e5" }));
    w.now += 6 * 60_000; // Alice thinks too long
    const look = await run(w, command("bob", "gambit", "board"));
    expect(text(look)).toContain("Black wins on time");

    const w2 = world();
    await startGame(w2, { time: "corr1" });
    await run(w2, command("alice", "move", undefined, { move: "e4" }));
    await run(w2, command("bob", "move", undefined, { move: "e5" }));
    expect(await sweep(w2.store, w2.now + 3_600_000)).toBe(0);
    expect(await sweep(w2.store, w2.now + 86_400_001)).toBe(1);
    expect(isPrivate(await run(w2, command("alice", "gambit", "board")))).toBe(true); // no game anymore
  });

  it("guards challenges", async () => {
    const w = world();
    const c = await run(w, command("alice", "gambit", "play", { opponent: "bob" }));
    const id = challengeId(c);
    expect(text(await run(w, press("carol", `accept:${id}`)))).toContain("for someone else");
    expect(text(await run(w, press("alice", `accept:${id}`)))).toContain("can't accept your own");
    expect(isPrivate(await run(w, command("alice", "gambit", "play", {})))).toBe(true); // one open challenge at a time
    expect(text(await run(w, press("bob", `decline:${id}`)))).toContain("declined");
    expect(text(await run(w, press("bob", `accept:${id}`)))).toContain("isn't open");

    // Open challenges: anyone can take them, but they expire.
    const open = await run(w, command("alice", "gambit", "play", {}));
    w.now += 25 * 3_600_000;
    expect(text(await run(w, press("carol", `accept:${challengeId(open)}`)))).toContain("expired");
  });

  it("suggests legal moves as you type", async () => {
    const w = world();
    await startGame(w);
    const i = command("alice", "move", undefined, { move: "n" }, "move");
    const choices = await handleAutocomplete(w.store, i);
    expect(choices.map((c) => c.value).sort()).toEqual(["b1a3", "b1c3", "g1f3", "g1h3"]);
    expect(choices[0].name).toMatch(/^N[a-h]3 {2}\(/);
    expect(await handleAutocomplete(w.store, command("bob", "move", undefined, { move: "" }, "move"))).toEqual([]); // not Bob's turn
  });
});

describe("vs the bot", () => {
  it("plays Stockfish's replies, and falls back when the site is down", async () => {
    let answer = "e7e5";
    const w = world(async () => Response.json({ type: "bestmove", move: answer }));
    const start = await run(w, command("alice", "gambit", "bot", { level: 5, color: "w" }));
    expect(text(start)).toContain("**Player alice** (White) vs **Gambit Bot (Master)** (Black)");
    const r = await run(w, command("alice", "move", undefined, { move: "e4" }));
    expect(text(r)).toContain("You played **e4**. I replied **e5**.");
    expect(r.data?.allowed_mentions?.users).toBeUndefined();

    w.fetcher = async () => new Response("down", { status: 503 });
    answer = "";
    const r2 = await run(w, command("alice", "move", undefined, { move: "Nf3" }));
    expect(text(r2)).toMatch(/I replied \*\*\S+\*\*/);

    const stats = await run(w, command("alice", "gambit", "resign"));
    expect(text(stats)).toContain("Black wins by resignation");
    expect(text(await run(w, command("alice", "stats")))).toContain("Master: 0 W / 1 L / 0 D");
  });

  it("moves first when the bot is White", async () => {
    const w = world(async () => Response.json({ type: "bestmove", move: "d2d4" }));
    const r = await run(w, command("alice", "gambit", "bot", { level: 4, color: "b" }));
    expect(text(r)).toContain("I'm White, so I'll start: **d4**");
  });
});
