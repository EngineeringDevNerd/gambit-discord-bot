import { describe, expect, it } from "vitest";
import { clocksAfterMove, clocksNow, dayKey, deadline, eloDelta, formatClock } from "../src/clock";

describe("clocks", () => {
  const live = { tc: "10+5", turn: "w" as const, white_ms: 600_000, black_ms: 600_000, turn_started_at: 1_000 };

  it("counts down the side to move and adds the increment", () => {
    expect(deadline(live)).toBe(601_000);
    expect(clocksAfterMove(live, 31_000)).toEqual({ white_ms: 575_000, black_ms: 600_000 });
    expect(clocksNow({ ...live, turn: "b" }, 61_000)).toEqual({ w: 600_000, b: 540_000 });
  });

  it("gives correspondence games days per move, and none for no limit", () => {
    expect(deadline({ ...live, tc: "corr3" })).toBe(1_000 + 3 * 86_400_000);
    expect(deadline({ ...live, tc: "none" })).toBeNull();
    expect(clocksNow({ ...live, tc: "corr1" }, 5_000)).toBeNull();
  });

  it("formats times", () => {
    expect(formatClock(65_000)).toBe("1:05");
    expect(formatClock(3_725_000)).toBe("1:02:05");
  });
});

it("moves Elo ratings the usual amount", () => {
  expect(eloDelta(1200, 1200, 1)).toBe(16);
  expect(eloDelta(1200, 1200, 0.5)).toBe(0);
  expect(eloDelta(1200, 1600, 1)).toBe(29);
  expect(eloDelta(1600, 1200, 1)).toBe(3);
});

it("rolls the day over at midnight Central", () => {
  expect(dayKey(new Date(Date.UTC(2026, 11, 7, 5, 59)), "America/Chicago")).toBe("2026-12-06");
  expect(dayKey(new Date(Date.UTC(2026, 11, 7, 6, 0)), "America/Chicago")).toBe("2026-12-07");
});
