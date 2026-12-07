// The server side of the drag-and-drop board (a Discord Activity).
//
// The board app is a small web page in public/ that Discord shows inside the
// chat. It talks to these /api/ endpoints. Moves and other actions go through
// the very same code as the slash commands, so the rules can't drift apart:
// each action is turned into the matching command, and whatever the command
// would have posted publicly is posted in the channel by the bot.

import { Chess } from "./chess";
import { clocksNow, deadline, timeControl } from "./clock";
import { BOT_ID, Store, type Game, type PuzzleRun } from "./db";
import { EPHEMERAL, postToChannel, type Interaction, type Reply } from "./discord";
import { botLevel } from "./engine";
import { colorOf, handleCommand, timeoutEnding, finishGame, turnOf, type Ctx } from "./handlers";

export interface ActivityEnv {
  DB: D1Database;
  /** The app's Application ID (also its OAuth2 client ID), from wrangler.toml. */
  DISCORD_APPLICATION_ID?: string;
  /** Secret: OAuth2 client secret, from the Developer Portal's OAuth2 page. */
  DISCORD_CLIENT_SECRET?: string;
  /** Secret: the bot token, so moves made in the app can be posted in the channel. */
  DISCORD_BOT_TOKEN?: string;
  /** Only for local testing: "1" allows signing in without Discord. Never set this on Cloudflare. */
  DEV_LOGIN?: string;
  DAILY_TIME_ZONE?: string;
}

/** Keep finished games on screen for this long, so players see how it ended. */
const RECENT_MS = 30 * 60_000;
const SESSION_MS = 12 * 3600_000;

export interface SessionUser {
  id: string;
  name: string;
}

// ---------- Sessions ----------
// After Discord signs the player in, we hand the page a small signed ticket
// saying who they are, so we don't have to ask Discord on every request.

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))));
}

export async function makeSession(secret: string, user: SessionUser, now: number): Promise<string> {
  const body = b64url(new TextEncoder().encode(JSON.stringify({ ...user, exp: now + SESSION_MS })));
  return `${body}.${await hmac(secret, body)}`;
}

export async function readSession(secret: string, token: string | null, now: number): Promise<SessionUser | null> {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig || (await hmac(secret, body)) !== sig) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(fromB64url(body))) as SessionUser & { exp: number };
    if (typeof data.id !== "string" || data.exp < now) return null;
    return { id: data.id, name: data.name };
  } catch {
    return null;
  }
}

// ---------- What the page shows ----------

export interface GameView {
  id: string;
  white: { id: string | null; name: string };
  black: { id: string | null; name: string };
  botLevel: string | null;
  fen: string;
  moves: string[];
  lastMove: string | null;
  status: Game["status"];
  result: Game["result"];
  reason: string | null;
  timeControl: string;
  rated: boolean;
  /** Time left for each side right now, for live clocks. */
  clocks: { w: number; b: number } | null;
  /** When the side to move runs out of time (clock or move deadline). */
  deadline: number | null;
  drawOffer: "w" | "b" | null;
  /** Your side, if you're playing. */
  you: "w" | "b" | null;
  whiteDelta: number | null;
  blackDelta: number | null;
}

export interface PuzzleView {
  id: string;
  kind: PuzzleRun["kind"];
  day: string | null;
  fen: string;
  rating: number;
  lastMove: string | null;
  /** The side you're solving for. */
  you: "w" | "b";
  status: PuzzleRun["status"];
}

export function gameView(g: Game, userId: string, now: number): GameView {
  const cs = { tc: g.tc, turn: turnOf(g), white_ms: g.white_ms, black_ms: g.black_ms, turn_started_at: g.turn_started_at };
  const active = g.status === "active";
  return {
    id: g.id,
    white: { id: g.white_id, name: g.white_name ?? "White" },
    black: { id: g.black_id, name: g.black_name ?? "Black" },
    botLevel: g.bot_level ? botLevel(g.bot_level).name : null,
    fen: g.fen,
    moves: g.moves ? g.moves.split(" ") : [],
    lastMove: g.last_move,
    status: g.status,
    result: g.result,
    reason: g.reason,
    timeControl: timeControl(g.tc).label,
    rated: !!g.rated && !g.bot_level,
    clocks: active ? clocksNow(cs, now) : g.white_ms != null && g.black_ms != null ? { w: g.white_ms, b: g.black_ms } : null,
    deadline: active ? deadline(cs) : null,
    drawOffer: g.draw_offer,
    you: colorOf(g, userId),
    whiteDelta: g.white_delta,
    blackDelta: g.black_delta,
  };
}

async function puzzleView(store: Store, run: PuzzleRun): Promise<PuzzleView> {
  const p = await store.getPuzzle(run.puzzle_id);
  const turn = new Chess(run.fen).turn();
  return {
    id: run.puzzle_id,
    kind: run.kind,
    day: run.day,
    fen: run.fen,
    rating: p?.rating ?? 0,
    lastMove: run.last_move,
    // The solver moves on even steps.
    you: run.step % 2 === 0 ? turn : turn === "w" ? "b" : "w",
    status: run.status,
  };
}

export async function boardState(store: Store, user: SessionUser, guildId: string, channelId: string, now: number) {
  const games = await store.channelGames(channelId, now - RECENT_MS);
  // Games whose clock ran out end as soon as anyone looks.
  for (const g of games) {
    const ending = timeoutEnding(g, now);
    if (ending) await finishGame(store, g, ending, now);
  }
  const run = await store.latestRun(guildId, user.id);
  const showRun = run && (run.status === "active" || (run.ended_at ?? 0) > now - RECENT_MS);
  return {
    me: user,
    now,
    games: games.filter((g) => g.result !== "aborted").map((g) => gameView(g, user.id, now)),
    puzzle: showRun ? await puzzleView(store, run!) : null,
  };
}

// ---------- Actions ----------

export type Action =
  | { action: "move"; move: string }
  | { action: "resign" | "draw" }
  | { action: "bot"; level: number; color?: "w" | "b" | "random" }
  | { action: "puzzle"; kind: "daily" | "random" }
  | { action: "solve"; move: string }
  | { action: "giveup" };

/** The slash command an action stands for. */
export function commandFor(a: Action): { name: string; sub?: string; values: Record<string, string | number> } | null {
  switch (a.action) {
    case "move": return { name: "move", values: { move: String(a.move ?? "") } };
    case "resign": return { name: "gambit", sub: "resign", values: {} };
    case "draw": return { name: "gambit", sub: "draw", values: {} };
    case "bot": return { name: "gambit", sub: "bot", values: { level: Number(a.level) || 3, color: a.color ?? "random" } };
    case "puzzle": return { name: "puzzle", sub: a.kind === "random" ? "random" : "daily", values: {} };
    case "solve": return { name: "solve", values: { move: String(a.move ?? "") } };
    case "giveup": return { name: "puzzle", sub: "giveup", values: {} };
    default: return null;
  }
}

/** A stand-in for the interaction Discord would send if the player had typed the command. */
export function fakeInteraction(user: SessionUser, guildId: string, channelId: string, appId: string, cmd: NonNullable<ReturnType<typeof commandFor>>): Interaction {
  const opts = Object.entries(cmd.values).map(([name, value]) => ({ name, type: typeof value === "number" ? 4 : 3, value }));
  return {
    id: "activity",
    application_id: appId,
    type: 2,
    token: "",
    guild_id: guildId,
    channel_id: channelId,
    member: { user: { id: user.id, username: user.name, global_name: user.name } },
    data: { name: cmd.name, options: cmd.sub ? [{ name: cmd.sub, type: 1, options: opts }] : opts },
  };
}

export interface ActionResult {
  ok: boolean;
  /** What the command said, for the page to show. */
  message: string;
  /** True if it was also posted in the channel. */
  posted: boolean;
}

/**
 * Run an action from the board app as if it were a slash command. A public
 * reply (like the new board after a move) is posted in the channel by the bot.
 */
export async function runAction(
  ctx: Omit<Ctx, "interaction">,
  user: SessionUser,
  guildId: string,
  channelId: string,
  appId: string,
  action: Action,
  post: (body: { content: string; components?: unknown[]; ping: string[] }, files: Reply["files"]) => Promise<boolean>,
): Promise<ActionResult> {
  const cmd = commandFor(action);
  if (!cmd) return { ok: false, message: "Unknown action.", posted: false };
  const interaction = fakeInteraction(user, guildId, channelId, appId, cmd);
  const res = await handleCommand({ ...ctx, interaction, announce: (content) => post({ content, ping: [] }, []).then(() => undefined) });
  const data = res.data ?? {};
  const isPrivate = ((data.flags ?? 0) & EPHEMERAL) !== 0;
  // Private replies with a board picture are puzzle progress; without one they're "can't do that" messages.
  if (isPrivate) return { ok: !!res.files?.length, message: data.content ?? "", posted: false };
  const posted = await post({ content: data.content ?? "", components: data.components, ping: data.allowed_mentions?.users ?? [] }, res.files);
  return { ok: true, message: data.content ?? "", posted };
}

// ---------- HTTP ----------

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export async function handleApi(request: Request, env: ActivityEnv, path: string, ctx: { waitUntil(p: Promise<unknown>): void }, now = Date.now()): Promise<Response> {
  const store = new Store(env.DB);
  const appId = env.DISCORD_APPLICATION_ID ?? "";
  const secret = env.DISCORD_CLIENT_SECRET ?? "";

  if (path === "/api/config") return jsonRes({ clientId: appId, dev: env.DEV_LOGIN === "1" });

  if (path === "/api/token" && request.method === "POST") {
    if (!appId || !secret) return jsonRes({ error: "The board app isn't set up yet (missing client secret). See the README." }, 500);
    const { code } = (await request.json().catch(() => ({}))) as { code?: string };
    if (!code) return jsonRes({ error: "Missing code" }, 400);
    const tokenRes = await fetch("https://discord.com/api/v10/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: appId, client_secret: secret, grant_type: "authorization_code", code }),
    });
    if (!tokenRes.ok) {
      console.error("OAuth token exchange failed", tokenRes.status, await tokenRes.text());
      return jsonRes({ error: "Discord sign-in failed" }, 401);
    }
    const { access_token } = (await tokenRes.json()) as { access_token: string };
    const meRes = await fetch("https://discord.com/api/v10/users/@me", { headers: { authorization: `Bearer ${access_token}` } });
    if (!meRes.ok) return jsonRes({ error: "Discord sign-in failed" }, 401);
    const me = (await meRes.json()) as { id: string; username: string; global_name?: string | null };
    const user = { id: me.id, name: me.global_name || me.username };
    return jsonRes({ access_token, session: await makeSession(secret, user, now), user });
  }

  if (path === "/api/dev-session" && request.method === "POST") {
    if (env.DEV_LOGIN !== "1") return jsonRes({ error: "Not found" }, 404);
    const { id, name } = (await request.json()) as SessionUser;
    return jsonRes({ session: await makeSession(secret || "dev", { id, name }, now), user: { id, name } });
  }

  const signingKey = secret || (env.DEV_LOGIN === "1" ? "dev" : "");
  if (!signingKey) return jsonRes({ error: "The board app isn't set up yet (missing client secret). See the README." }, 500);
  const user = await readSession(signingKey, request.headers.get("x-session"), now);
  if (!user) return jsonRes({ error: "Please reopen the board." }, 401);

  const url = new URL(request.url);
  if (path === "/api/state" && request.method === "GET") {
    const guild = url.searchParams.get("guild");
    const channel = url.searchParams.get("channel");
    if (!guild || !channel) return jsonRes({ error: "Open the board from a server channel." }, 400);
    return jsonRes(await boardState(store, user, guild, channel, now));
  }

  if (path === "/api/action" && request.method === "POST") {
    const body = (await request.json().catch(() => null)) as (Action & { guild?: string; channel?: string }) | null;
    if (!body?.guild || !body.channel) return jsonRes({ error: "Open the board from a server channel." }, 400);
    const botToken = env.DISCORD_BOT_TOKEN;
    const later: Array<() => Promise<unknown>> = [];
    const result = await runAction(
      { store, timeZone: env.DAILY_TIME_ZONE ?? "America/Chicago", later: (t) => later.push(t), now },
      user,
      body.guild,
      body.channel,
      appId,
      body,
      async (msg, files) => {
        if (!botToken) {
          console.warn("DISCORD_BOT_TOKEN isn't set, so moves from the board app aren't posted in the channel");
          return false;
        }
        // Post in the background so the move feels instant.
        ctx.waitUntil(
          postToChannel(botToken, body.channel!, { content: msg.content, components: msg.components, allowed_mentions: { parse: [], users: msg.ping } }, files ?? []),
        );
        return true;
      },
    );
    ctx.waitUntil((async () => { for (const t of later) await t(); })());
    return jsonRes(result);
  }

  return jsonRes({ error: "Not found" }, 404);
}

export { BOT_ID };
