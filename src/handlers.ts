// Slash commands, buttons and autocomplete.

import {
  Chess, START_FEN, boardCells, boardEnding, checkSquare, colorName, endingText, findMove, moveText, other, positionKey, toPlayed,
  type Color, type Ending,
} from "./chess";
import { TIME_CONTROLS, clocksAfterMove, clocksNow, dayKey, deadline, eloDelta, formatClock, isLive, timeControl } from "./clock";
import { BOT_ID, Store, type Game, type Player, type PuzzleRun } from "./db";
import {
  ResponseType, autocompleteResult, button, displayName, followUp, getChannelId, getUser, readOptions, reply, resolvedName, row, updateMessage,
  type FileUpload, type Interaction, type Reply,
} from "./discord";
import { BOT_LEVELS, botAcceptsDraw, botLevel, botMove, botName } from "./engine";
import { boardPicture } from "./image";
import { fetchDailyPuzzle, fetchRandomPuzzle, puzzleMove, solutionSans } from "./puzzles";

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface Ctx {
  store: Store;
  interaction: Interaction;
  /** Time zone whose midnight starts a new daily puzzle. */
  timeZone: string;
  /** Run a job after the reply is sent (e.g. a public "solved it" note). */
  later: (task: () => Promise<unknown>) => void;
  /** Post a public note in the channel. Default: a follow-up to the interaction. The board app posts with the bot token instead. */
  announce?: (content: string) => Promise<void>;
  now: number;
  fetcher?: Fetcher;
  rand?: () => number;
}

/** A challenge nobody accepts goes away after this long. */
export const CHALLENGE_TTL_MS = 24 * 3600_000;

const private_ = (text: string) => reply(text, { ephemeral: true });

// ---------- Game helpers ----------

export const turnOf = (g: Pick<Game, "fen">): Color => (g.fen.split(" ")[1] === "b" ? "b" : "w");
const idOf = (g: Game, c: Color) => (c === "w" ? g.white_id : g.black_id);
const nameOf = (g: Game, c: Color) => (c === "w" ? g.white_name : g.black_name) ?? colorName(c);
export const colorOf = (g: Game, userId: string): Color | null => (g.white_id === userId ? "w" : g.black_id === userId ? "b" : null);
const isBot = (g: Game, c: Color) => idOf(g, c) === BOT_ID;
const moveList = (g: Game) => (g.moves ? g.moves.split(" ") : []);
const historyList = (g: Game) => (g.history ? g.history.split("|") : []);
const clockState = (g: Game) => ({ tc: g.tc, turn: turnOf(g), white_ms: g.white_ms, black_ms: g.black_ms, turn_started_at: g.turn_started_at });

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function newGame(ctx: Ctx, fields: Partial<Game>): Game {
  const i = ctx.interaction;
  return {
    id: newId(), guild_id: i.guild_id ?? "", channel_id: getChannelId(i), status: "challenge", challenger_id: getUser(i).id,
    invited_id: null, challenger_color: "random", white_id: null, black_id: null, white_name: null, black_name: null, bot_level: null,
    rated: 0, tc: "none", white_ms: null, black_ms: null, turn_started_at: null, fen: START_FEN, moves: "", history: "",
    last_move: null, draw_offer: null, result: null, reason: null, white_delta: null, black_delta: null, created_at: ctx.now,
    started_at: null, ended_at: null, version: 0, ...fields,
  };
}

function gameLabel(g: Game): string {
  const kind = g.bot_level ? "vs bot" : g.rated ? "Rated" : "Casual";
  return `${timeControl(g.tc).label} · ${kind}`;
}

/** Can the winner still checkmate? If not, running out of time is a draw. */
function canMate(fen: string, c: Color): boolean {
  const board = fen.split(" ")[0];
  const mine = [...board].filter((ch) => /[a-z]/i.test(ch) && (c === "w" ? ch === ch.toUpperCase() : ch === ch.toLowerCase()));
  const pieces = mine.map((ch) => ch.toLowerCase()).filter((p) => p !== "k");
  return !(pieces.length === 0 || (pieces.length === 1 && (pieces[0] === "n" || pieces[0] === "b")));
}

/** Has the player to move run out of time? Then the game is over. */
export function timeoutEnding(g: Game, now: number): Ending | null {
  if (g.status !== "active") return null;
  const d = deadline(clockState(g));
  if (d == null || now < d) return null;
  // Lichess style: if either player hasn't moved yet, the game just doesn't count.
  if (moveList(g).length < 2) return { winner: null, reason: "aborted" };
  const winner = other(turnOf(g));
  return canMate(g.fen, winner) ? { winner, reason: "timeout" } : { winner: null, reason: "timeout" };
}

/**
 * End a game: set the result, update ratings for a rated game.
 * Returns false if someone else changed the game first.
 */
export async function finishGame(store: Store, g: Game, ending: Ending, now: number): Promise<boolean> {
  g.status = "finished";
  g.result = ending.reason === "aborted" ? "aborted" : ending.winner ?? "draw";
  g.reason = ending.reason;
  g.ended_at = now;
  g.draw_offer = null;
  let players: Player[] = [];
  if (g.rated && g.result !== "aborted" && g.white_id && g.black_id && !g.bot_level) {
    const w = await store.player(g.guild_id, g.white_id, g.white_name ?? "White");
    const b = await store.player(g.guild_id, g.black_id, g.black_name ?? "Black");
    w.name = g.white_name ?? w.name;
    b.name = g.black_name ?? b.name;
    const score = g.result === "w" ? 1 : g.result === "b" ? 0 : 0.5;
    g.white_delta = eloDelta(w.rating, b.rating, score);
    g.black_delta = eloDelta(b.rating, w.rating, 1 - score);
    w.rating += g.white_delta;
    b.rating += g.black_delta;
    for (const [p, s] of [[w, score], [b, 1 - score]] as const) {
      p.games++;
      if (s === 1) p.wins++;
      else if (s === 0) p.losses++;
      else p.draws++;
    }
    players = [w, b];
  }
  if (!(await store.saveGame(g))) return false;
  if (players.length) await store.savePlayers(...players);
  return true;
}

/** Play a move on a game record (no saving). Returns the ending if the move ended the game. */
function applyMove(g: Game, chess: Chess, uciOrSan: string, now: number): { san: string; ending: Ending | null } {
  const mover = turnOf(g);
  const before = positionKey(chess.fen());
  const move = findMove(chess, uciOrSan);
  if (!move) throw new Error(`Illegal move ${uciOrSan} in ${chess.fen()}`);
  chess.move(move);
  const played = toPlayed(move, chess.fen());
  const clocks = clocksAfterMove(clockState(g), now);
  const history = [...historyList(g), before];
  g.white_ms = clocks.white_ms;
  g.black_ms = clocks.black_ms;
  g.turn_started_at = now;
  g.fen = played.fen;
  g.moves = [...moveList(g), played.san].join(" ");
  g.history = history.join("|");
  g.last_move = played.uci;
  // Moving turns down the other player's draw offer; your own offer stands.
  if (g.draw_offer !== mover) g.draw_offer = null;
  return { san: played.san, ending: boardEnding(chess, history) };
}

export function pgn(g: Game): string {
  const date = new Date(g.started_at ?? g.created_at).toISOString().slice(0, 10).replace(/-/g, ".");
  const result = g.result === "w" ? "1-0" : g.result === "b" ? "0-1" : g.result === "draw" ? "1/2-1/2" : "*";
  const tc = timeControl(g.tc);
  const tags = [
    ["Event", g.bot_level ? "Gambit bot game" : g.rated ? "Gambit rated game" : "Gambit casual game"],
    ["Site", "Discord"],
    ["Date", date],
    ["White", g.white_name ?? "?"],
    ["Black", g.black_name ?? "?"],
    ["Result", result],
    ["TimeControl", tc.baseMs !== undefined ? `${tc.baseMs / 1000}+${(tc.incMs ?? 0) / 1000}` : tc.days ? `1/${tc.days * 86400}` : "-"],
    ["Termination", g.reason ?? "unterminated"],
  ];
  return `${tags.map(([k, v]) => `[${k} "${v.replace(/"/g, "'")}"]`).join("\n")}\n\n${moveText(moveList(g))} ${result}\n`;
}

/** The message showing a game: header, what just happened, the board, whose turn. */
export function renderGame(g: Game, now: number, event = "", opts: { viewer?: Color } = {}): { content: string; files: FileUpload[]; ping: string[] } {
  const chess = new Chess(g.fen);
  const turn = turnOf(g);
  const lines = [`♟️ **${nameOf(g, "w")}** (White) vs **${nameOf(g, "b")}** (Black) · ${gameLabel(g)}`];
  if (event) lines.push(event);
  const ping: string[] = [];
  if (g.status === "finished") {
    const ending: Ending = { winner: g.result === "w" || g.result === "b" ? g.result : null, reason: (g.reason ?? "aborted") as Ending["reason"] };
    lines.push(`🏁 **${endingText(ending)}**${g.result === "aborted" ? " (it doesn't count)" : ""}.`);
    if (g.white_delta != null && g.black_delta != null) {
      const sign = (d: number) => (d >= 0 ? `+${d}` : `−${-d}`);
      lines.push(`Rating: ${nameOf(g, "w")} ${sign(g.white_delta)} · ${nameOf(g, "b")} ${sign(g.black_delta)}`);
    }
  } else {
    const who = idOf(g, turn);
    const mention = who && who !== BOT_ID ? `<@${who}>` : `**${nameOf(g, turn)}**`;
    lines.push(`${chess.inCheck() ? "**Check!** " : ""}${mention} to move (${colorName(turn)}).`);
    const clocks = clocksNow(clockState(g), now);
    const d = deadline(clockState(g));
    if (clocks) lines.push(`⏱️ White ${formatClock(clocks.w)} · Black ${formatClock(clocks.b)}`);
    if (d != null) lines.push(`${clocks ? "Flag falls" : "Move due"} <t:${Math.floor(d / 1000)}:R>.`);
    if (g.draw_offer) lines.push(`🤝 ${nameOf(g, g.draw_offer)} offers a draw. ${nameOf(g, other(g.draw_offer))} can accept with \`/gambit draw\`, or just move.`);
    // Correspondence players may not be watching, so let them know it's their turn.
    if (who && who !== BOT_ID && !isLive(g.tc) && !g.bot_level) ping.push(who);
  }
  // Face the board toward the human in a bot game, else toward whoever is to move.
  const humanColor = g.bot_level ? (isBot(g, "w") ? "b" : "w") : null;
  const flipped = (opts.viewer ?? humanColor ?? turn) === "b";
  const last = g.last_move ? ([g.last_move.slice(0, 2), g.last_move.slice(2, 4)] as [string, string]) : null;
  const files: FileUpload[] = [{ name: "board.png", data: boardPicture({ board: boardCells(chess), flipped, lastMove: last, check: checkSquare(chess) }) }];
  if (g.status === "finished" && moveList(g).length) {
    files.push({ name: `gambit-${g.id}.pgn`, data: new TextEncoder().encode(pgn(g)), type: "application/x-chess-pgn" });
  }
  return { content: lines.join("\n"), files, ping };
}

/** The button under every board that opens the drag-and-drop board app. */
export const openBoardRow = () => row(button("open", "Open board", 2));

function gameReply(g: Game, now: number, event = ""): Reply {
  const r = renderGame(g, now, event);
  return reply(r.content, { files: r.files, ping: r.ping, components: g.status === "active" ? [openBoardRow()] : [] });
}

/** Load your game in this channel, ending it first if the clock ran out. */
async function myGame(ctx: Ctx): Promise<{ game: Game | null; timedOut: Reply | null }> {
  const user = getUser(ctx.interaction);
  const game = await ctx.store.activeGameIn(getChannelId(ctx.interaction), user.id);
  if (!game) return { game: null, timedOut: null };
  const ending = timeoutEnding(game, ctx.now);
  if (!ending) return { game, timedOut: null };
  await finishGame(ctx.store, game, ending, ctx.now);
  const who = nameOf(game, turnOf(game));
  return { game: null, timedOut: gameReply(game, ctx.now, ending.reason === "aborted" ? `⏱️ ${who} didn't make a first move in time.` : `⏱️ ${who} ran out of time.`) };
}

// ---------- Commands ----------

export async function handleCommand(ctx: Ctx): Promise<Reply> {
  const i = ctx.interaction;
  if (!i.guild_id) return private_("Gambit works in servers, not DMs.");
  const { sub, values } = readOptions(i.data?.options);
  switch (i.data?.name) {
    case "gambit":
      switch (sub) {
        case "play": return startChallenge(ctx, values);
        case "bot": return startBotGame(ctx, values);
        case "board": return showBoard(ctx);
        case "resign": return resign(ctx);
        case "draw": return draw(ctx);
        case "cancel": return cancelChallenge(ctx);
        case "games": return listGames(ctx);
        case "open": return { type: ResponseType.LAUNCH_ACTIVITY };
        default: return private_(HELP);
      }
    case "move": return move(ctx, values.move ?? "");
    case "puzzle":
      switch (sub) {
        case "random": return startPuzzle(ctx, "random");
        case "giveup": return giveUpPuzzle(ctx);
        case "board": return showPuzzle(ctx);
        default: return startPuzzle(ctx, "daily");
      }
    case "solve": return solve(ctx, values.move ?? "");
    case "stats": return stats(ctx, values.player);
    case "leaderboard": return leaderboard(ctx, (values.by as "rating" | "wins" | "puzzle") ?? "rating");
    default: return private_("I don't know that command.");
  }
}

async function startChallenge(ctx: Ctx, values: Record<string, string>): Promise<Reply> {
  const i = ctx.interaction;
  const user = getUser(i);
  const opponent = values.opponent;
  if (opponent === user.id) return private_("You can't challenge yourself. Try `/gambit bot` to play me instead.");
  if (opponent && i.data?.resolved?.users?.[opponent] && (i.data.resolved.users[opponent] as { bot?: boolean }).bot) {
    return private_("Bots can't accept challenges. Use `/gambit bot` to play against me.");
  }
  const channel = getChannelId(i);
  if (await ctx.store.activeGameIn(channel, user.id)) return private_("You already have a game going in this channel. Finish it (or `/gambit resign`) first, or play in another channel.");
  if (await ctx.store.challengeBy(channel, user.id)) return private_("You already have an open challenge here. Use `/gambit cancel` to take it back first.");
  const color = (values.color as Game["challenger_color"]) || "random";
  const tc = timeControl(values.time ?? "none");
  const rated = values.rated !== "false";
  const g = newGame(ctx, {
    invited_id: opponent || null,
    challenger_color: color,
    rated: rated ? 1 : 0,
    tc: tc.id,
    // Remember the challenger's name; the other side's is filled in on accept.
    white_name: displayName(user, i),
  });
  await ctx.store.insertGame(g);
  const sideText = color === "random" ? "Colors are random" : `${displayName(user, i)} plays ${colorName(color)}`;
  const who = opponent ? `<@${opponent}>` : "anyone here";
  const text = `♟️ **${displayName(user, i)}** challenges ${who} to a game of chess!\n${tc.label} · ${rated ? "Rated" : "Casual"} · ${sideText}`;
  return reply(text, { components: [row(button(`accept:${g.id}`, "Accept", 3), button(`decline:${g.id}`, opponent ? "Decline" : "Cancel", 4))], ping: opponent ? [opponent] : [] });
}

async function startBotGame(ctx: Ctx, values: Record<string, string>): Promise<Reply> {
  const i = ctx.interaction;
  const user = getUser(i);
  const channel = getChannelId(i);
  if (await ctx.store.activeGameIn(channel, user.id)) return private_("You already have a game going in this channel. Finish it (or `/gambit resign`) first.");
  const level = botLevel(Number(values.level ?? 3)).level;
  const rand = ctx.rand ?? Math.random;
  const pick = values.color === "w" || values.color === "b" ? values.color : rand() < 0.5 ? "w" : "b";
  const me = displayName(user, i);
  const g = newGame(ctx, {
    status: "active",
    challenger_color: pick,
    bot_level: level,
    white_id: pick === "w" ? user.id : BOT_ID,
    black_id: pick === "b" ? user.id : BOT_ID,
    white_name: pick === "w" ? me : botName(level),
    black_name: pick === "b" ? me : botName(level),
    started_at: ctx.now,
    turn_started_at: ctx.now,
  });
  let event = `Good luck! Make your moves with \`/move\`.`;
  if (pick === "b") {
    const chess = new Chess(g.fen);
    const { san } = applyMove(g, chess, await botMove(g.fen, level, ctx.fetcher, rand), ctx.now);
    event = `I'm White, so I'll start: **${san}**. Your move, with \`/move\`.`;
  }
  await ctx.store.insertGame(g);
  return gameReply(g, ctx.now, event);
}

async function showBoard(ctx: Ctx): Promise<Reply> {
  const { game, timedOut } = await myGame(ctx);
  if (timedOut) return timedOut;
  if (!game) return private_("You don't have a game in this channel. Start one with `/gambit play` or `/gambit bot`.");
  const moves = moveList(game);
  const recent = moves.length ? `Moves: ${moveText(moves).slice(-300)}` : "No moves yet.";
  return gameReply(game, ctx.now, recent);
}

async function resign(ctx: Ctx): Promise<Reply> {
  const { game, timedOut } = await myGame(ctx);
  if (timedOut) return timedOut;
  if (!game) return private_("You don't have a game in this channel.");
  const me = colorOf(game, getUser(ctx.interaction).id)!;
  const aborted = moveList(game).length < 2;
  const ending: Ending = aborted ? { winner: null, reason: "aborted" } : { winner: other(me), reason: "resign" };
  if (!(await finishGame(ctx.store, game, ending, ctx.now))) return private_("The game just changed. Try again.");
  return gameReply(game, ctx.now, aborted ? `${nameOf(game, me)} called off the game before it really started.` : `🏳️ ${nameOf(game, me)} resigned.`);
}

async function draw(ctx: Ctx): Promise<Reply> {
  const { game, timedOut } = await myGame(ctx);
  if (timedOut) return timedOut;
  if (!game) return private_("You don't have a game in this channel.");
  const me = colorOf(game, getUser(ctx.interaction).id)!;
  if (game.draw_offer === other(me)) {
    if (!(await finishGame(ctx.store, game, { winner: null, reason: "agreement" }, ctx.now))) return private_("The game just changed. Try again.");
    return gameReply(game, ctx.now, `🤝 ${nameOf(game, me)} accepted the draw.`);
  }
  if (game.draw_offer === me) return private_("You've already offered a draw. It stands until your opponent moves.");
  if (game.bot_level) {
    if (await botAcceptsDraw(game.fen, game.bot_level, other(me), ctx.fetcher)) {
      if (!(await finishGame(ctx.store, game, { winner: null, reason: "agreement" }, ctx.now))) return private_("The game just changed. Try again.");
      return gameReply(game, ctx.now, `🤝 I accept your draw offer.`);
    }
    return private_("🤖 No thanks, I'd like to play on.");
  }
  game.draw_offer = me;
  if (!(await ctx.store.saveGame(game))) return private_("The game just changed. Try again.");
  const opp = idOf(game, other(me));
  return reply(`🤝 **${nameOf(game, me)}** offers a draw. <@${opp}>, use \`/gambit draw\` to accept, or just make a move to play on.`, { ping: opp ? [opp] : [] });
}

async function cancelChallenge(ctx: Ctx): Promise<Reply> {
  const g = await ctx.store.challengeBy(getChannelId(ctx.interaction), getUser(ctx.interaction).id);
  if (!g) return private_("You don't have an open challenge in this channel.");
  g.status = "finished";
  g.result = "aborted";
  g.reason = "cancelled";
  g.ended_at = ctx.now;
  if (!(await ctx.store.saveGame(g))) return private_("Someone just accepted it! Check the channel.");
  return reply(`${g.white_name ?? "The challenger"} took back their challenge.`);
}

async function listGames(ctx: Ctx): Promise<Reply> {
  const user = getUser(ctx.interaction);
  const games = await ctx.store.activeGamesFor(ctx.interaction.guild_id!, user.id);
  if (!games.length) return private_("You have no games going. Start one with `/gambit play` or `/gambit bot`.");
  const lines = games.map((g) => {
    const me = colorOf(g, user.id)!;
    const mine = turnOf(g) === me;
    const d = deadline(clockState(g));
    const due = d != null && mine ? `, due <t:${Math.floor(d / 1000)}:R>` : "";
    return `• <#${g.channel_id}>: vs **${nameOf(g, other(me))}** (you're ${colorName(me)}), ${mine ? "**your move**" : "their move"}${due}`;
  });
  return private_(`Your games:\n${lines.join("\n")}`);
}

async function move(ctx: Ctx, input: string): Promise<Reply> {
  const user = getUser(ctx.interaction);
  const { game: g, timedOut } = await myGame(ctx);
  if (timedOut) return timedOut;
  if (!g) return private_("You don't have a game in this channel. Start one with `/gambit play` or `/gambit bot`. For puzzles, use `/solve`.");
  const me = colorOf(g, user.id)!;
  if (turnOf(g) !== me) return private_(`It's ${nameOf(g, turnOf(g))}'s turn.`);
  const chess = new Chess(g.fen);
  const found = findMove(chess, input);
  if (!found) {
    return private_(`**${input}** isn't a legal move here. Pick one from the list as you type, or write it like \`e4\`, \`Nf3\`, \`O-O\` or \`e2e4\`.`);
  }
  let { san, ending } = applyMove(g, chess, found.from + found.to + (found.promotion ?? ""), ctx.now);
  let event = `**${nameOf(g, me)}** played **${san}**.`;
  if (!ending && g.bot_level) {
    const reply_ = await botMove(g.fen, g.bot_level, ctx.fetcher, ctx.rand);
    const botResult = applyMove(g, chess, reply_, ctx.now);
    ending = botResult.ending;
    event = `You played **${san}**. I replied **${botResult.san}**.`;
  }
  if (ending) {
    if (!(await finishGame(ctx.store, g, ending, ctx.now))) return private_("The game just changed. Try again.");
  } else if (!(await ctx.store.saveGame(g))) {
    return private_("The game just changed (maybe a double tap?). Check the board with `/gambit board`.");
  }
  return gameReply(g, ctx.now, event);
}

// ---------- Buttons ----------

export async function handleComponent(ctx: Ctx): Promise<Reply> {
  const [action, id] = (ctx.interaction.data?.custom_id ?? "").split(":");
  if (action === "open") return { type: ResponseType.LAUNCH_ACTIVITY };
  if (action !== "accept" && action !== "decline") return private_("That button doesn't do anything anymore.");
  const g = await ctx.store.getGame(id);
  if (!g || g.status !== "challenge") return private_("This challenge isn't open anymore.");
  const i = ctx.interaction;
  const user = getUser(i);
  const challengerName = g.white_name ?? "The challenger";

  if (action === "decline") {
    if (user.id !== g.challenger_id && user.id !== g.invited_id) return private_("This challenge isn't for you.");
    g.status = "finished";
    g.result = "aborted";
    g.reason = user.id === g.challenger_id ? "cancelled" : "declined";
    g.ended_at = ctx.now;
    if (!(await ctx.store.saveGame(g))) return private_("Too late, the challenge just changed.");
    return updateMessage(user.id === g.challenger_id ? `${challengerName} took back their challenge.` : `${displayName(user, i)} declined ${challengerName}'s challenge.`);
  }

  if (user.id === g.challenger_id) return private_("You can't accept your own challenge. Wait for someone else, or press Cancel.");
  if (g.invited_id && g.invited_id !== user.id) return private_("This challenge is for someone else.");
  if (ctx.now - g.created_at > CHALLENGE_TTL_MS) {
    await finishGame(ctx.store, g, { winner: null, reason: "aborted" }, ctx.now);
    return updateMessage(`This challenge from ${challengerName} expired.`);
  }
  const channel = getChannelId(i);
  if (await ctx.store.activeGameIn(channel, user.id)) return private_("You already have a game going in this channel. Finish it first.");
  if (await ctx.store.activeGameIn(channel, g.challenger_id)) return private_(`${challengerName} is in another game here right now. Try again when it's done.`);

  const rand = ctx.rand ?? Math.random;
  const challengerColor = g.challenger_color === "random" ? (rand() < 0.5 ? "w" : "b") : g.challenger_color;
  const me = displayName(user, i);
  g.white_id = challengerColor === "w" ? g.challenger_id : user.id;
  g.black_id = challengerColor === "b" ? g.challenger_id : user.id;
  g.white_name = challengerColor === "w" ? challengerName : me;
  g.black_name = challengerColor === "b" ? challengerName : me;
  g.status = "active";
  g.started_at = ctx.now;
  g.turn_started_at = ctx.now;
  const tc = timeControl(g.tc);
  if (tc.baseMs !== undefined) g.white_ms = g.black_ms = tc.baseMs;
  if (!(await ctx.store.saveGame(g))) return private_("Someone else got there first.");
  const r = renderGame(g, ctx.now, `${me} accepted! Make your moves with \`/move\`.`);
  return updateMessage(r.content, { files: r.files, ping: [g.challenger_id], components: [openBoardRow()] });
}

// ---------- Autocomplete ----------

export async function handleAutocomplete(store: Store, i: Interaction): Promise<Array<{ name: string; value: string }>> {
  const { values, focused } = readOptions(i.data?.options);
  if (focused !== "move") return [];
  const user = getUser(i);
  let fen: string | null = null;
  if (i.data?.name === "move") {
    const g = await store.activeGameIn(getChannelId(i), user.id);
    if (g && turnOf(g) === colorOf(g, user.id)) fen = g.fen;
  } else if (i.data?.name === "solve" && i.guild_id) {
    const run = await store.activeRun(i.guild_id, user.id);
    if (run) fen = run.fen;
  }
  if (!fen) return [];
  const typed = (values.move ?? "").trim().toLowerCase().replace(/[-x]/g, "");
  const strip = (s: string) => s.toLowerCase().replace(/[-x+#=]/g, "");
  return new Chess(fen)
    .moves({ verbose: true })
    .filter((m) => !typed || strip(m.san).startsWith(typed) || (m.from + m.to).startsWith(typed))
    .map((m) => ({ name: `${m.san}  (${m.from}→${m.to})`, value: m.from + m.to + (m.promotion ?? "") }));
}

// ---------- Puzzles ----------

const puzzleTurnText = (fen: string) => (fen.split(" ")[1] === "w" ? "White" : "Black");

function puzzleReply(run: PuzzleRun, rating: number, event: string): Reply {
  const chess = new Chess(run.fen);
  // Always face the board from the solver's side.
  const startColor = run.step % 2 === 0 ? chess.turn() : other(chess.turn());
  const last = run.last_move ? ([run.last_move.slice(0, 2), run.last_move.slice(2, 4)] as [string, string]) : null;
  const png = boardPicture({ board: boardCells(chess), flipped: startColor === "b", lastMove: last, check: checkSquare(chess) });
  const title = run.kind === "daily" ? `🧩 **Daily puzzle** (${run.day})` : "🧩 **Puzzle**";
  return reply(`${title} · rated ${rating}\n${event}`, { ephemeral: true, files: [{ name: "puzzle.png", data: png }], components: run.status === "active" ? [openBoardRow()] : [] });
}

async function loadPuzzle(ctx: Ctx, kind: "daily" | "random", player: Player) {
  const { store, now } = ctx;
  if (kind === "daily") {
    const day = dayKey(new Date(now), ctx.timeZone);
    const id = await store.dailyPuzzleId(day);
    if (id) return store.getPuzzle(id);
    const p = await fetchDailyPuzzle(now, ctx.fetcher);
    if (!p) return null;
    await store.savePuzzle(p);
    const chosen = await store.setDailyPuzzle(day, p.id);
    return chosen === p.id ? p : store.getPuzzle(chosen);
  }
  const p = await fetchRandomPuzzle(player.puzzle_rating, now, ctx.fetcher);
  if (p && !(await store.hasTried(player.guild_id, player.user_id, p.id))) {
    await store.savePuzzle(p);
    return p;
  }
  return store.storedPuzzleNear(player.guild_id, player.user_id, player.puzzle_rating);
}

/** Record a finished puzzle run, updating puzzle rating if it counts. */
async function endRun(ctx: Ctx, run: PuzzleRun, fromStep: number, solved: boolean, puzzleRating: number, player: Player): Promise<boolean> {
  run.status = solved ? "solved" : "failed";
  run.ended_at = ctx.now;
  if (run.rated) {
    run.delta = eloDelta(player.puzzle_rating, puzzleRating, solved ? 1 : 0);
    player.puzzle_rating += run.delta;
    if (solved) player.puzzles_solved++;
    else player.puzzles_failed++;
    return ctx.store.saveRun(run, fromStep, player);
  }
  return ctx.store.saveRun(run, fromStep);
}

async function startPuzzle(ctx: Ctx, kind: "daily" | "random"): Promise<Reply> {
  const i = ctx.interaction;
  const user = getUser(i);
  const guild = i.guild_id!;
  const player = await ctx.store.player(guild, user.id, displayName(user, i));
  player.name = displayName(user, i);
  const day = dayKey(new Date(ctx.now), ctx.timeZone);
  let note = "";

  const active = await ctx.store.activeRun(guild, user.id);
  if (active && active.kind === "daily" && kind === "daily" && active.day === day) return showPuzzle(ctx);
  if (kind === "daily") {
    const done = await ctx.store.dailyRun(guild, user.id, day);
    if (done) return private_(`You've already done today's puzzle (${done.status === "solved" ? "solved ✅" : "missed ❌"}). A new one comes at midnight. Try \`/puzzle random\` meanwhile.`);
  }

  const puzzle = await loadPuzzle(ctx, kind, player);
  if (!puzzle) return private_("I couldn't get a puzzle from Lichess just now. Try again in a minute.");

  if (active) {
    const p = await ctx.store.getPuzzle(active.puzzle_id);
    await endRun(ctx, active, active.step, false, p?.rating ?? 1500, player);
    note = active.rated ? "\n(Your unfinished puzzle counted as a miss.)" : "";
  }

  const run = await ctx.store.insertRun({
    guild_id: guild, channel_id: getChannelId(i), user_id: user.id, puzzle_id: puzzle.id, kind, day: kind === "daily" ? day : null,
    fen: puzzle.fen, step: 0, last_move: puzzle.last_move, status: "active",
    rated: (await ctx.store.hasTried(guild, user.id, puzzle.id)) ? 0 : 1, delta: null, started_at: ctx.now, ended_at: null,
  });
  if (!run) return showPuzzle(ctx);
  return puzzleReply(run, puzzle.rating, `You play **${puzzleTurnText(puzzle.fen)}**. Find the best move with \`/solve\`.${run.rated ? "" : " (You've seen this one, so it won't change your puzzle rating.)"}${note}`);
}

async function showPuzzle(ctx: Ctx): Promise<Reply> {
  const run = await ctx.store.activeRun(ctx.interaction.guild_id!, getUser(ctx.interaction).id);
  if (!run) return private_("You don't have a puzzle going. Start one with `/puzzle daily` or `/puzzle random`.");
  const p = await ctx.store.getPuzzle(run.puzzle_id);
  return puzzleReply(run, p?.rating ?? 0, `You play **${puzzleTurnText(run.fen)}**. Find the best move with \`/solve\`.`);
}

async function giveUpPuzzle(ctx: Ctx): Promise<Reply> {
  const i = ctx.interaction;
  const user = getUser(i);
  const run = await ctx.store.activeRun(i.guild_id!, user.id);
  if (!run) return private_("You don't have a puzzle going.");
  const p = await ctx.store.getPuzzle(run.puzzle_id);
  const player = await ctx.store.player(i.guild_id!, user.id, displayName(user, i));
  const solution = solutionSans(run.fen, p?.solution.split(" ") ?? [], run.step);
  await endRun(ctx, run, run.step, false, p?.rating ?? 1500, player);
  if (run.kind === "daily") announceDaily(ctx, player.name, false);
  return puzzleReply(run, p?.rating ?? 0, `The solution was: **${solution.join(" ")}**${ratingNote(run, player)}\nLichess puzzle: https://lichess.org/training/${run.puzzle_id}`);
}

const ratingNote = (run: PuzzleRun, player: Player) =>
  run.rated && run.delta != null ? `\nPuzzle rating: ${player.puzzle_rating} (${run.delta >= 0 ? "+" : "−"}${Math.abs(run.delta)})` : "";

function announceDaily(ctx: Ctx, name: string, solved: boolean): void {
  // A public note with no spoilers, so others know to try it.
  const say = (content: string) => (ctx.announce ? ctx.announce(content) : followUp(ctx.interaction, content));
  ctx.later(() => say(solved ? `🧩 **${name}** solved today's puzzle! ✅ Try it with \`/puzzle daily\`.` : `🧩 **${name}** missed today's puzzle. ❌ Can you do better? \`/puzzle daily\``));
}

async function solve(ctx: Ctx, input: string): Promise<Reply> {
  const i = ctx.interaction;
  const user = getUser(i);
  const run = await ctx.store.activeRun(i.guild_id!, user.id);
  if (!run) return private_("You don't have a puzzle going. Start one with `/puzzle daily` or `/puzzle random`. For games, use `/move`.");
  const p = await ctx.store.getPuzzle(run.puzzle_id);
  if (!p) return private_("I lost that puzzle. Start another with `/puzzle random`.");
  const solution = p.solution.split(" ");
  const result = puzzleMove(run.fen, solution, run.step, input);
  if (result.kind === "illegal") return private_(`**${input}** isn't a legal move here. Pick one from the list as you type.`);
  const player = await ctx.store.player(i.guild_id!, user.id, displayName(user, i));
  player.name = displayName(user, i);
  const fromStep = run.step;

  if (result.kind === "wrong") {
    const answer = solutionSans(run.fen, solution, run.step);
    run.fen = result.played.fen;
    run.last_move = result.played.uci;
    if (!(await endRun(ctx, run, fromStep, false, p.rating, player))) return private_("That puzzle just changed. Try `/puzzle board`.");
    if (run.kind === "daily") announceDaily(ctx, player.name, false);
    return puzzleReply(run, p.rating, `❌ **${result.played.san}** isn't it. The solution was **${answer.join(" ")}**.${ratingNote(run, player)}\nLichess puzzle: https://lichess.org/training/${p.id}`);
  }

  run.fen = result.fen;
  run.step = result.step;
  run.last_move = (result.reply ?? result.played).uci;
  if (result.solved) {
    if (!(await endRun(ctx, run, fromStep, true, p.rating, player))) return private_("That puzzle just changed. Try `/puzzle board`.");
    if (run.kind === "daily") announceDaily(ctx, player.name, true);
    return puzzleReply(run, p.rating, `✅ **${result.played.san}**! Puzzle solved.${ratingNote(run, player)}`);
  }
  if (!(await ctx.store.saveRun(run, fromStep))) return private_("That puzzle just changed. Try `/puzzle board`.");
  return puzzleReply(run, p.rating, `✅ **${result.played.san}** is right. The reply was **${result.reply!.san}**. Keep going with \`/solve\`.`);
}

// ---------- Stats ----------

async function stats(ctx: Ctx, who?: string): Promise<Reply> {
  const i = ctx.interaction;
  const user = getUser(i);
  const id = who ?? user.id;
  const name = who ? resolvedName(i, who) : displayName(user, i);
  const p = await ctx.store.findPlayer(i.guild_id!, id);
  const bots = await ctx.store.botRecord(i.guild_id!, id);
  const lines = [`📊 **${name}**`];
  if (p && p.games) {
    lines.push(`**Rated games:** rating **${p.rating}** · ${p.games} played · ${p.wins} W / ${p.losses} L / ${p.draws} D (${Math.round((100 * (p.wins + p.draws / 2)) / p.games)}% score)`);
  } else lines.push("**Rated games:** none yet");
  if (bots.length) {
    lines.push("**Vs the bot:**");
    for (const b of bots) lines.push(`• ${botLevel(b.bot_level).name}: ${b.wins} W / ${b.losses} L / ${b.draws} D`);
  }
  if (p && p.puzzles_solved + p.puzzles_failed) {
    const n = p.puzzles_solved + p.puzzles_failed;
    lines.push(`**Puzzles:** rating **${p.puzzle_rating}** · ${p.puzzles_solved}/${n} solved (${Math.round((100 * p.puzzles_solved) / n)}%)`);
  } else lines.push("**Puzzles:** none yet");
  return reply(lines.join("\n"));
}

async function leaderboard(ctx: Ctx, by: "rating" | "wins" | "puzzle"): Promise<Reply> {
  const players = await ctx.store.leaderboard(ctx.interaction.guild_id!, by);
  const title = { rating: "Rating", wins: "Most wins", puzzle: "Puzzle rating" }[by];
  if (!players.length) return reply(`🏆 **${title}**\nNobody yet! ${by === "puzzle" ? "Try `/puzzle daily`." : "Play a rated game with `/gambit play`."}`);
  const medal = (n: number) => ["🥇", "🥈", "🥉"][n] ?? `${n + 1}.`;
  const lines = players.map((p, n) => {
    const v = by === "rating" ? `${p.rating} (${p.games} games)` : by === "wins" ? `${p.wins} wins (${p.games} games)` : `${p.puzzle_rating} (${p.puzzles_solved} solved)`;
    return `${medal(n)} **${p.name}** · ${v}`;
  });
  return reply(`🏆 **${title}**\n${lines.join("\n")}`);
}

// ---------- Background sweep ----------

/** Ends games whose clock ran out and clears old challenges. Runs on a timer. */
export async function sweep(store: Store, now: number): Promise<number> {
  let ended = 0;
  for (const g of await store.gamesToSweep(now - CHALLENGE_TTL_MS)) {
    if (g.status === "challenge") {
      g.status = "finished";
      g.result = "aborted";
      g.reason = "expired";
      g.ended_at = now;
      if (await store.saveGame(g)) ended++;
      continue;
    }
    const ending = timeoutEnding(g, now);
    if (ending && (await finishGame(store, g, ending, now))) ended++;
  }
  return ended;
}

const HELP = [
  "♟️ **Gambit** — chess in Discord",
  "**Play**",
  "• `/gambit play` — challenge someone (or anyone, if you leave out `opponent`). Pick `time:` for a clock or days per move, and `rated:` (on by default).",
  "• `/gambit bot` — play me. `level:` 1 Beginner to 5 Master.",
  "• `/move` — make a move. Start typing and pick from the list, or write `e4`, `Nf3`, `O-O`, `e2e4`.",
  "• `/gambit board` · `/gambit draw` (offer or accept) · `/gambit resign` · `/gambit cancel` (your open challenge) · `/gambit games` (all your games)",
  "**Puzzles**",
  "• `/puzzle daily` — today's puzzle (new at midnight Central). `/puzzle random` — one at your level.",
  "• `/solve` — your move in the puzzle. `/puzzle giveup` shows the answer.",
  "**Ratings**",
  "• `/stats` · `/leaderboard` (by rating, wins or puzzle rating). Rated games start at 1200, puzzles at 1500. Bot games don't change your rating.",
  "**Good to know**",
  "• One game per person per channel. Games with no time limit stay open as long as you like.",
  "• Live clocks keep ticking between moves; if yours runs out you lose (a draw if your opponent can't checkmate).",
  "• Each move posts a new board, from the side of whoever is to move.",
].join("\n");

export { BOT_LEVELS, TIME_CONTROLS };
