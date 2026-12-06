import { expect, it } from "vitest";
import { Chess, boardCells } from "../src/chess";
import { boardPicture } from "../src/image";

const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset).getUint32(at);

it("draws a valid 512x512 PNG of the board, quickly", async () => {
  const chess = new Chess();
  chess.move("e4");
  const start = performance.now();
  const png = boardPicture({ board: boardCells(chess), flipped: true, lastMove: ["e2", "e4"], check: null });
  expect(performance.now() - start).toBeLessThan(20);
  expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect([u32(png, 16), u32(png, 20)]).toEqual([512, 512]);
  const idat: Uint8Array[] = [];
  for (let at = 8; at < png.length; ) {
    const len = u32(png, at);
    if (String.fromCharCode(...png.slice(at + 4, at + 8)) === "IDAT") idat.push(png.slice(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = new Uint8Array(await new Response(new Blob(idat).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  expect(raw.length).toBe(512 * 513);
});
