import { describe, expect, it } from "vitest";
import { boardState, makeSession, readSession, runAction, type Action } from "../src/activity";
import { handleCommand, handleComponent } from "../src/handlers";
import { command, press, world, type TestWorld } from "./helpers";

const me = { id: "alice", name: "Alice" };

describe("sessions", () => {
  it("accepts its own tickets and rejects tampered or expired ones", async () => {
    const t = await makeSession("secret", me, 1000);
    expect(await readSession("secret", t, 2000)).toEqual(me);
    expect(await readSession("other", t, 2000)).toBeNull();
    expect(await readSession("secret", t.replace(/^./, "x"), 2000)).toBeNull();
    expect(await readSession("secret", t, 1000 + 13 * 3600_000)).toBeNull();
    expect(await readSession("secret", null, 2000)).toBeNull();
  });
});

function act(w: TestWorld, user: { id: string; name: string }, action: Action) {
  const posts: Array<{ content: string; ping: string[]; files: number }> = [];
  const later: Array<() => Promise<unknown>> = [];
  return runAction(
    { store: w.store, timeZone: "America/Chicago", later: (t) => later.push(t), now: w.now, fetcher: w.fetcher, rand: () => 0.1 },
    user, "guild", "chan", "app", action,
    async (msg, files) => {
      posts.push({ content: msg.content, ping: msg.ping, files: files?.length ?? 0 });
      return true;
    },
  ).then(async (res) => {
    for (const t of later) await t();
    return { res, posts };
  });
}

describe("board app actions", () => {
  it("plays moves through the same rules as /move, and posts the board in the channel", async () => {
    const w = world();
    const c = await handleCommand(w.ctx(command("alice", "gambit", "play", { opponent: "bob", color: "w", time: "corr3" })));
    const id = ((c.data?.components?.[0] as { components: Array<{ custom_id: string }> }).components[0].custom_id).split(":")[1];
    const accepted = await handleComponent(w.ctx(press("bob", `accept:${id}`)));
    expect(JSON.stringify(accepted.data?.components)).toContain('"custom_id":"open"');

    const first = await act(w, me, { action: "move", move: "e2e4" });
    expect(first.res).toMatchObject({ ok: true, posted: true });
    expect(first.posts[0].content).toContain("**Player alice** played **e4**");
    expect(first.posts[0].ping).toEqual(["bob"]); // correspondence: Bob gets pinged
    expect(first.posts[0].files).toBe(1);

    const wrongTurn = await act(w, me, { action: "move", move: "d2d4" });
    expect(wrongTurn.res.ok).toBe(false);
    expect(wrongTurn.posts).toEqual([]);

    const state = await boardState(w.store, { id: "bob", name: "Bob" }, "guild", "chan", w.now);
    expect(state.games).toHaveLength(1);
    expect(state.games[0]).toMatchObject({ you: "b", moves: ["e4"], lastMove: "e2e4", status: "active" });
    expect(state.games[0].deadline).toBe(w.now + 3 * 86_400_000);

    // Someone just watching sees the game too, as a spectator.
    expect((await boardState(w.store, { id: "carol", name: "Carol" }, "guild", "chan", w.now)).games[0].you).toBeNull();
  });

  it("keeps a finished game on screen for a while so players see the result", async () => {
    const w = world();
    await act(w, me, { action: "bot", level: 1, color: "w" });
    const r = await act(w, me, { action: "resign" });
    expect(r.posts[0].content).toContain("Game aborted"); // resigned before both moved
    const later = await boardState(w.store, me, "guild", "chan", w.now + 60_000);
    expect(later.games).toHaveLength(0); // aborted games aren't shown

    await act(w, me, { action: "bot", level: 1, color: "w" });
    await act(w, me, { action: "move", move: "e2e4" });
    await act(w, me, { action: "resign" });
    expect((await boardState(w.store, me, "guild", "chan", w.now + 60_000)).games[0]).toMatchObject({ status: "finished", result: "b" });
    expect((await boardState(w.store, me, "guild", "chan", w.now + 31 * 60_000)).games).toHaveLength(0);
  });

  it("runs puzzles privately, posting only the no-spoiler note for the daily", async () => {
    const w = world(async () =>
      Response.json({ game: { pgn: "e4 e5 Bc4 Nc6 Qh5 Nf6" }, puzzle: { id: "p1", rating: 900, solution: ["h5f7"], initialPly: 5 } }),
    );
    const start = await act(w, me, { action: "puzzle", kind: "daily" });
    expect(start.res).toMatchObject({ ok: true, posted: false });
    expect((await boardState(w.store, me, "guild", "chan", w.now)).puzzle).toMatchObject({ id: "p1", you: "w", status: "active", lastMove: "g8f6" });
    const solved = await act(w, me, { action: "solve", move: "h5f7" });
    expect(solved.res.ok).toBe(true);
    expect(solved.res.message).toContain("Puzzle solved");
    expect(solved.posts.map((p) => p.content)).toEqual(["🧩 **Alice** solved today's puzzle! ✅ Try it with `/puzzle daily`."]);
  });
});
