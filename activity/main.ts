// The drag-and-drop board app (a Discord Activity). Built into public/app.js
// by `npm run build`. It signs the player in through Discord, then shows the
// games in this channel and lets you drag pieces to move. Every move goes to
// the same server code as /move, so the rules are identical.

import { DiscordSDK } from "@discord/embedded-app-sdk";
import { Chess, type Square } from "chess.js";
import { VALUE, lostPieces } from "./graveyard";

type Color = "w" | "b";

interface GameView {
  id: string;
  white: { id: string | null; name: string };
  black: { id: string | null; name: string };
  botLevel: string | null;
  fen: string;
  moves: string[];
  lastMove: string | null;
  status: "challenge" | "active" | "finished";
  result: "w" | "b" | "draw" | "aborted" | null;
  reason: string | null;
  timeControl: string;
  rated: boolean;
  clocks: { w: number; b: number } | null;
  deadline: number | null;
  drawOffer: Color | null;
  you: Color | null;
  whiteDelta: number | null;
  blackDelta: number | null;
}

interface PuzzleView {
  id: string;
  kind: "daily" | "random";
  day: string | null;
  fen: string;
  rating: number;
  lastMove: string | null;
  you: Color;
  status: "active" | "solved" | "failed";
}

interface State {
  me: { id: string; name: string };
  now: number;
  games: GameView[];
  puzzle: PuzzleView | null;
}

// ---------- Talking to the server ----------

const params = new URLSearchParams(location.search);
const inDiscord = params.has("frame_id");
// Inside Discord, requests to our own server go through Discord's proxy.
const API = inDiscord ? "/.proxy/api" : "/api";
let session = "";
let guildId = "";
let channelId = "";

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-session": session },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

async function signIn(): Promise<void> {
  const config = await api<{ clientId: string; dev: boolean }>("/config");
  if (!inDiscord) {
    // Local testing only (the server refuses this unless DEV_LOGIN is on).
    if (!config.dev) throw new Error("Open Gambit's board from Discord: press “Open board” under a game, or use /gambit open.");
    const id = params.get("user") ?? "dev";
    const res = await api<{ session: string }>("/dev-session", { id, name: params.get("name") ?? id });
    session = res.session;
    guildId = params.get("guild") ?? "guild";
    channelId = params.get("channel") ?? "chan";
    return;
  }
  const sdk = new DiscordSDK(config.clientId);
  await sdk.ready();
  if (!sdk.guildId || !sdk.channelId) throw new Error("Open the board from a channel in a server.");
  guildId = sdk.guildId;
  channelId = sdk.channelId;
  const { code } = await sdk.commands.authorize({ client_id: config.clientId, response_type: "code", state: "", prompt: "none", scope: ["identify"] });
  const res = await api<{ access_token: string; session: string }>("/token", { code });
  session = res.session;
  await sdk.commands.authenticate({ access_token: res.access_token });
}

// ---------- Screen state ----------

let state: State | null = null;
let fetchedAt = 0;
/** Which tab is showing: a game id, "puzzle", or "start". */
let view = "";
let flipped = false;
let selected: Square | null = null;
let busy = false;
/** A move we've shown but the server hasn't confirmed yet. */
let pending: { key: string; fen: string; lastMove: string } | null = null;

const $ = (sel: string) => document.querySelector(sel) as HTMLElement;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function toast(text: string, ms = 4000): void {
  const el = $("#toast");
  // Discord formatting doesn't mean anything here.
  el.textContent = text
    .replace(/\*\*/g, "")
    .replace(/<@!?(\d+)>/g, "@player")
    .replace(/<#\d+>/g, "#channel")
    .replace(/<t:(\d+):R>/g, (_, t) => new Date(Number(t) * 1000).toLocaleString())
    .replace(/`/g, "");
  el.classList.add("show");
  clearTimeout((toast as unknown as { t?: number }).t);
  (toast as unknown as { t?: number }).t = window.setTimeout(() => el.classList.remove("show"), ms);
}

function current(): { kind: "game"; game: GameView } | { kind: "puzzle"; puzzle: PuzzleView } | null {
  if (!state) return null;
  if (view === "puzzle" && state.puzzle) return { kind: "puzzle", puzzle: state.puzzle };
  const g = state.games.find((x) => x.id === view);
  return g ? { kind: "game", game: g } : null;
}

/** Pick a sensible tab: your game that needs a move, else your game, else your puzzle, else something to watch. */
function defaultView(s: State): string {
  const mine = s.games.filter((g) => g.you && g.status === "active");
  const yourMove = mine.find((g) => new Chess(g.fen).turn() === g.you);
  if (yourMove) return yourMove.id;
  if (mine[0]) return mine[0].id;
  if (s.puzzle?.status === "active") return "puzzle";
  const recentMine = s.games.find((g) => g.you);
  if (recentMine) return recentMine.id;
  if (s.puzzle) return "puzzle";
  return s.games[0]?.id ?? "start";
}

async function refresh(): Promise<void> {
  try {
    const s = await api<State>(`/state?guild=${guildId}&channel=${channelId}`);
    state = s;
    fetchedAt = Date.now();
    const exists = view === "start" || (view === "puzzle" ? !!s.puzzle : s.games.some((g) => g.id === view));
    if (!view || !exists) view = defaultView(s);
    if (pending && pending.key !== positionKey()) pending = null;
    render();
  } catch (err) {
    toast((err as Error).message);
  }
}

function positionKey(): string {
  const c = current();
  return c ? (c.kind === "game" ? c.game.id + c.game.fen : "p" + c.puzzle.fen) : "";
}

// ---------- Rendering ----------

function layout(): void {
  const app = $("#app");
  app.innerHTML = `
    <div id="tabs"></div>
    <div id="main">
      <div id="boardWrap"><div id="board"></div><div id="promo"></div></div>
      <div id="side"></div>
      <div id="start"></div>
    </div>`;
  window.addEventListener("resize", sizeBoard);
}

function sizeBoard(): void {
  const main = $("#main");
  if (!main) return;
  const portrait = window.innerWidth <= window.innerHeight;
  const w = main.clientWidth - (portrait ? 20 : 340);
  const h = main.clientHeight - (portrait ? 190 : 20);
  const size = Math.max(200, Math.floor(Math.min(w, h, 720) / 8) * 8);
  const board = $("#board");
  board.style.width = board.style.height = `${size}px`;
}

function render(): void {
  if (!state) return;
  renderTabs();
  const c = current();
  const showStart = !c;
  $("#boardWrap").style.display = showStart ? "none" : "";
  $("#side").style.display = showStart ? "none" : "";
  $("#start").style.display = showStart ? "flex" : "none";
  if (showStart) return renderStart();
  sizeBoard();
  renderBoard();
  renderSide();
}

function renderTabs(): void {
  const s = state!;
  const tabs: Array<[string, string]> = [];
  for (const g of s.games) {
    const label = g.you
      ? `${g.status === "active" ? "" : "Ended: "}vs ${g.you === "w" ? g.black.name : g.white.name}`
      : `${g.status === "active" ? "Watch" : "Ended"}: ${g.white.name} vs ${g.black.name}`;
    tabs.push([g.id, label]);
  }
  if (s.puzzle) tabs.push(["puzzle", s.puzzle.kind === "daily" ? "Daily puzzle" : "Puzzle"]);
  tabs.push(["start", "+ New"]);
  $("#tabs").innerHTML = tabs.map(([id, label]) => `<button class="tab${id === view ? " on" : ""}" data-id="${esc(id)}">${esc(label)}</button>`).join("");
  $("#tabs").querySelectorAll("button").forEach((b) =>
    b.addEventListener("click", () => {
      view = (b as HTMLElement).dataset.id!;
      selected = null;
      flipped = false;
      render();
    }),
  );
}

/** The position on screen (our own move shows right away, before the server confirms it). */
function shown(): { fen: string; lastMove: string | null; you: Color | null; canMove: boolean } {
  const c = current()!;
  const base = c.kind === "game"
    ? { fen: c.game.fen, lastMove: c.game.lastMove, you: c.game.you, active: c.game.status === "active" }
    : { fen: c.puzzle.fen, lastMove: c.puzzle.lastMove, you: c.puzzle.you, active: c.puzzle.status === "active" };
  const fen = pending && pending.key === positionKey() ? pending.fen : base.fen;
  const lastMove = pending && pending.key === positionKey() ? pending.lastMove : base.lastMove;
  const turn = new Chess(fen).turn();
  return { fen, lastMove, you: base.you, canMove: base.active && !busy && !!base.you && turn === base.you && !pending };
}

const FILES = "abcdefgh";

function squareAt(row: number, col: number, flip: boolean): Square {
  const f = flip ? 7 - col : col;
  const r = flip ? row : 7 - row;
  return `${FILES[f]}${r + 1}` as Square;
}

function boardFlipped(): boolean {
  const s = shown();
  const base = s.you === "b";
  return flipped ? !base : base;
}

function renderBoard(): void {
  const s = shown();
  const chess = new Chess(s.fen);
  const flip = boardFlipped();
  const board = $("#board");
  const last = s.lastMove ? [s.lastMove.slice(0, 2), s.lastMove.slice(2, 4)] : [];
  const checkSq = chess.inCheck() ? findKing(chess, chess.turn()) : null;
  const targets = selected ? chess.moves({ square: selected, verbose: true }) : [];
  let html = "";
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const sq = squareAt(row, col, flip);
      const light = (FILES.indexOf(sq[0]) + Number(sq[1])) % 2 === 0;
      const cls = ["sq", light ? "l" : "d"];
      if (last.includes(sq)) cls.push("hl");
      if (sq === checkSq) cls.push("check");
      if (sq === selected) cls.push("sel");
      const t = targets.find((m) => m.to === sq);
      const marker = t ? (t.captured ? '<div class="ring"></div>' : '<div class="dot"></div>') : "";
      const rank = col === 0 ? `<span class="coord rank">${sq[1]}</span>` : "";
      const file = row === 7 ? `<span class="coord file">${sq[0]}</span>` : "";
      html += `<div class="${cls.join(" ")}" data-sq="${sq}">${marker}${rank}${file}</div>`;
    }
  }
  for (const rankArr of chess.board()) {
    for (const p of rankArr) {
      if (!p) continue;
      const col = FILES.indexOf(p.square[0]);
      const r = Number(p.square[1]) - 1;
      const x = flip ? 7 - col : col;
      const y = flip ? r : 7 - r;
      html += `<div class="pc" data-sq="${p.square}" style="transform:translate(${x * 100}%,${y * 100}%)"><img src="pieces/${p.color}${p.type}.png" alt="" draggable="false"></div>`;
    }
  }
  board.innerHTML = html;
}

function findKing(chess: Chess, color: Color): Square | null {
  for (const r of chess.board()) for (const p of r) if (p && p.type === "k" && p.color === color) return p.square;
  return null;
}

function fmtClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

function fmtDue(at: number): string {
  const ms = at - (state!.now + (Date.now() - fetchedAt));
  if (ms <= 0) return "now";
  const h = ms / 3600_000;
  return h >= 24 ? `in ${Math.round(h / 24)} day${Math.round(h / 24) === 1 ? "" : "s"}` : h >= 1 ? `in ${Math.round(h)} h` : `in ${Math.ceil(ms / 60_000)} min`;
}

// ---------- Graveyard ----------

/** The graveyard next to a player: their lost pieces, and "+N" if they're ahead on material. */
function graveyard(fen: string, col: Color): string {
  const lost = lostPieces(fen);
  const score = (c: Color) => lost[c].reduce((n, t) => n + VALUE[t], 0);
  const lead = score(col === "w" ? "b" : "w") - score(col);
  const icons = lost[col].map((t) => `<img src="pieces/${col}${t}.png" alt="${t}">`).join("");
  if (!icons && lead <= 0) return "";
  return `<div class="grave">${icons}${lead > 0 ? `<span class="lead">+${lead}</span>` : ""}</div>`;
}

const REASONS: Record<string, string> = {
  checkmate: "by checkmate", stalemate: "by stalemate", repetition: "by repetition", "fifty-move": "by the 50-move rule",
  insufficient: "(not enough pieces to mate)", resign: "by resignation", timeout: "on time", agreement: "by agreement",
};

function renderSide(): void {
  const c = current()!;
  const side = $("#side");
  if (c.kind === "puzzle") {
    const p = c.puzzle;
    const title = p.kind === "daily" ? `Daily puzzle${p.day ? ` · ${p.day}` : ""}` : "Puzzle";
    const status = p.status === "active" ? `You play ${p.you === "w" ? "White" : "Black"}. Find the best move.` : p.status === "solved" ? "✅ Solved!" : "❌ Missed. The answer is in the message above.";
    side.innerHTML = `
      <div class="card"><div style="font-weight:600">${esc(title)}</div><div style="color:var(--muted)">Puzzle rating ${p.rating}</div></div>
      <div class="card"><div id="status">${esc(status)}</div></div>
      <div class="btns">
        ${p.status === "active" ? '<button class="b" data-act="giveup">Show answer</button>' : '<button class="b primary" data-act="random">Next puzzle</button>'}
        <button class="b" data-act="flip">Flip board</button>
      </div>`;
    bindButtons();
    return;
  }
  const g = c.game;
  const chess = new Chess(shown().fen);
  const turn = chess.turn();
  const active = g.status === "active";
  const elapsed = active ? Date.now() - fetchedAt : 0;
  const clockFor = (col: Color) => {
    if (!g.clocks) return "";
    const ms = g.clocks[col] - (active && turn === col ? elapsed : 0);
    const cls = ["clock", active && turn === col ? "run" : "", ms < 20_000 && active ? "low" : ""].join(" ");
    return `<div class="${cls}" data-c="${col}">${fmtClock(ms)}</div>`;
  };
  const playerRow = (col: Color) => {
    const pl = col === "w" ? g.white : g.black;
    const tag = g.you === col ? " <small>(you)</small>" : "";
    const delta = col === "w" ? g.whiteDelta : g.blackDelta;
    const d = delta != null ? ` <small>${delta >= 0 ? "+" : "−"}${Math.abs(delta)}</small>` : "";
    const dot = `<span class="turn" style="background:${col === "w" ? "#fafafa" : "#1c1c1c"};border:1px solid #777"></span>`;
    return `<div class="player"><div class="row" style="min-width:0">${dot}<span class="name">${esc(pl.name)}${tag}${d}</span></div>${clockFor(col)}</div>${graveyard(shown().fen, col)}`;
  };
  const top: Color = boardFlipped() ? "w" : "b";
  let status: string;
  if (!active) {
    status = g.result === "draw" ? `Draw ${REASONS[g.reason ?? ""] ?? ""}` : g.result === "w" || g.result === "b" ? `${g.result === "w" ? "White" : "Black"} wins ${REASONS[g.reason ?? ""] ?? ""}` : "Game over";
  } else if (g.you && turn === g.you) {
    status = `${chess.inCheck() ? "Check! " : ""}Your move`;
  } else {
    status = `${chess.inCheck() ? "Check! " : ""}${turn === "w" ? g.white.name : g.black.name} to move`;
  }
  const due = active && g.deadline && !g.clocks ? `<div style="color:var(--muted);font-size:13px">Move due ${fmtDue(g.deadline)}</div>` : "";
  const offer = active && g.drawOffer ? `<div style="color:var(--accent);font-size:13px">🤝 ${g.drawOffer === g.you ? "You offered a draw." : `${g.drawOffer === "w" ? g.white.name : g.black.name} offers a draw.`}</div>` : "";
  const moves = g.moves.map((m, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${m}` : m)).join(" ");
  const playing = active && !!g.you;
  const drawLabel = g.drawOffer && g.drawOffer !== g.you ? "Accept draw" : "Offer draw";
  side.innerHTML = `
    <div class="card">${playerRow(top)}</div>
    <div class="card">
      <div id="status">${esc(status)}</div>${due}${offer}
      <div style="color:var(--muted);font-size:12px;margin-top:2px">${esc(g.timeControl)} · ${g.botLevel ? `vs bot (${esc(g.botLevel)})` : g.rated ? "Rated" : "Casual"}</div>
      <div id="moves" style="margin-top:6px">${esc(moves) || "No moves yet."}</div>
    </div>
    <div class="card">${playerRow(top === "w" ? "b" : "w")}</div>
    <div class="btns">
      ${playing ? `<button class="b" data-act="draw" ${g.drawOffer === g.you ? "disabled" : ""}>${drawLabel}</button><button class="b danger" data-act="resign">Resign</button>` : ""}
      <button class="b" data-act="flip">Flip board</button>
    </div>`;
  const mv = $("#moves");
  mv.scrollTop = mv.scrollHeight;
  bindButtons();
}

/** Tick the running clock between server updates, without redrawing the buttons. */
function updateClocks(): void {
  const c = current();
  if (c?.kind !== "game" || c.game.status !== "active" || !c.game.clocks) return;
  const turn = new Chess(shown().fen).turn();
  const elapsed = Date.now() - fetchedAt;
  document.querySelectorAll<HTMLElement>(".clock[data-c]").forEach((el) => {
    const col = el.dataset.c as Color;
    const ms = c.game.clocks![col] - (turn === col ? elapsed : 0);
    el.textContent = fmtClock(ms);
    el.classList.toggle("low", ms < 20_000);
  });
}

let resignArmed = 0;

function bindButtons(): void {
  document.querySelectorAll<HTMLButtonElement>("#side button[data-act]").forEach((b) =>
    b.addEventListener("click", async () => {
      const act = b.dataset.act!;
      if (act === "flip") {
        flipped = !flipped;
        return render();
      }
      if (act === "resign" && Date.now() - resignArmed > 3000) {
        resignArmed = Date.now();
        b.textContent = "Tap again to resign";
        return;
      }
      if (act === "random") return send({ action: "puzzle", kind: "random" }, "puzzle");
      await send({ action: act as "draw" | "resign" | "giveup" });
    }),
  );
}

function renderStart(): void {
  const el = $("#start");
  el.innerHTML = `
    <h1>♟️ Gambit</h1>
    <p>Drag the pieces to move. Moves you make here are posted in the channel too.</p>
    <div class="card">
      <div style="font-weight:600;margin-bottom:8px">Play the bot</div>
      <div class="row">
        <select id="lvl">
          <option value="1">1 · Beginner</option><option value="2">2 · Casual</option><option value="3" selected>3 · Club</option>
          <option value="4">4 · Expert</option><option value="5">5 · Master</option>
        </select>
        <select id="col"><option value="random">Random side</option><option value="w">White</option><option value="b">Black</option></select>
        <button class="b primary" id="goBot">Play</button>
      </div>
    </div>
    <div class="card">
      <div style="font-weight:600;margin-bottom:8px">Puzzles</div>
      <div class="btns"><button class="b primary" id="daily">Daily puzzle</button><button class="b" id="rand">Random puzzle</button></div>
    </div>
    <p>To play a friend, use <b>/gambit play</b> in the channel. Once they accept, the game shows up here.</p>`;
  $("#goBot").addEventListener("click", () =>
    send({ action: "bot", level: Number(($("#lvl") as HTMLSelectElement).value), color: ($("#col") as HTMLSelectElement).value as Color }, "mine"),
  );
  $("#daily").addEventListener("click", () => send({ action: "puzzle", kind: "daily" }, "puzzle"));
  $("#rand").addEventListener("click", () => send({ action: "puzzle", kind: "random" }, "puzzle"));
}

// ---------- Actions ----------

async function send(action: Record<string, unknown>, then?: "puzzle" | "mine"): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const res = await api<{ ok: boolean; message: string; posted: boolean }>("/action", { ...action, guild: guildId, channel: channelId });
    // Board updates speak for themselves; show the rest (errors, puzzle results, draw answers).
    const routine = res.ok && (action.action === "move" || action.action === "bot");
    if (!routine && res.message) toast(res.message, res.ok ? 5000 : 4000);
    if (!res.ok) pending = null;
    busy = false;
    view = then === "puzzle" ? "puzzle" : then === "mine" ? "" : view;
    await refresh();
  } catch (err) {
    pending = null;
    toast((err as Error).message);
  } finally {
    busy = false;
    render();
  }
}

function tryMove(from: Square, to: Square): boolean {
  const s = shown();
  if (!s.canMove) return false;
  const chess = new Chess(s.fen);
  const options = chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
  if (!options.length) return false;
  const finish = (promotion?: string) => {
    const m = chess.move({ from, to, promotion });
    pending = { key: positionKey(), fen: chess.fen(), lastMove: from + to };
    selected = null;
    render();
    const uci = from + to + (m.promotion ?? "");
    const c = current()!;
    void send(c.kind === "puzzle" ? { action: "solve", move: uci } : { action: "move", move: uci });
  };
  if (options.some((m) => m.promotion)) {
    askPromotion(s.you!, finish);
    return true;
  }
  finish();
  return true;
}

function askPromotion(color: Color, done: (p: string) => void): void {
  const el = $("#promo");
  el.innerHTML = ["q", "r", "b", "n"].map((p) => `<button data-p="${p}"><img src="pieces/${color}${p}.png" alt="${p}"></button>`).join("");
  el.classList.add("show");
  el.querySelectorAll("button").forEach((b) =>
    b.addEventListener("click", () => {
      el.classList.remove("show");
      done((b as HTMLElement).dataset.p!);
    }),
  );
}

// ---------- Dragging ----------

function setupDragging(): void {
  let drag: { from: Square; el: HTMLElement; startX: number; startY: number; moved: boolean } | null = null;
  let overEl: Element | null = null;

  const squareFromPoint = (x: number, y: number): Square | null => {
    const board = $("#board").getBoundingClientRect();
    if (x < board.left || y < board.top || x >= board.right || y >= board.bottom) return null;
    const col = Math.floor(((x - board.left) / board.width) * 8);
    const row = Math.floor(((y - board.top) / board.height) * 8);
    return squareAt(row, col, boardFlipped());
  };

  document.addEventListener("pointerdown", (e) => {
    if (!(e.target as Element).closest?.("#board") || !current()) return;
    const sq = squareFromPoint(e.clientX, e.clientY);
    if (!sq) return;
    const s = shown();
    const chess = new Chess(s.fen);
    const piece = chess.get(sq);
    // Second tap of tap-tap moving.
    if (selected && selected !== sq && (!piece || piece.color !== s.you)) {
      if (!tryMove(selected, sq)) {
        selected = null;
        renderBoard();
      }
      return;
    }
    if (!piece || !s.canMove || piece.color !== s.you) {
      selected = null;
      renderBoard();
      return;
    }
    selected = sq;
    renderBoard();
    const el = $("#board").querySelector(`.pc[data-sq="${sq}"]`) as HTMLElement;
    if (!el) return;
    el.classList.add("drag");
    drag = { from: sq, el, startX: e.clientX, startY: e.clientY, moved: false };
    e.preventDefault();
  });

  document.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const board = $("#board").getBoundingClientRect();
    const size = board.width / 8;
    if (Math.abs(e.clientX - drag.startX) + Math.abs(e.clientY - drag.startY) > 4) drag.moved = true;
    drag.el.style.transform = `translate(${e.clientX - board.left - size / 2}px, ${e.clientY - board.top - size / 2}px)`;
    const sq = squareFromPoint(e.clientX, e.clientY);
    const target = sq ? $("#board").querySelector(`.sq[data-sq="${sq}"]`) : null;
    if (target !== overEl) {
      overEl?.classList.remove("over");
      target?.classList.add("over");
      overEl = target;
    }
  });

  const end = (e: PointerEvent) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    overEl?.classList.remove("over");
    overEl = null;
    const to = squareFromPoint(e.clientX, e.clientY);
    if (d.moved && to && to !== d.from && tryMove(d.from, to)) return;
    // Not a move: snap back (and keep it selected for tap-tap moving).
    if (d.moved) selected = null;
    renderBoard();
  };
  document.addEventListener("pointerup", end);
  document.addEventListener("pointercancel", end);
}

// ---------- Start ----------

async function main(): Promise<void> {
  try {
    await signIn();
  } catch (err) {
    $("#loading").textContent = (err as Error).message || "Couldn't sign in. Close the board and open it again.";
    return;
  }
  layout();
  setupDragging();
  await refresh();
  // Live updates: check for the other player's move every 2 seconds, and keep clocks ticking.
  setInterval(() => {
    if (!busy && document.visibilityState === "visible") void refresh();
  }, 2000);
  setInterval(updateClocks, 250);
}

void main();
