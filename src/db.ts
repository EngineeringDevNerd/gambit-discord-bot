// Database queries (Cloudflare D1, which is SQLite).

export const BOT_ID = "bot";

export interface Game {
  id: string;
  guild_id: string;
  channel_id: string;
  status: "challenge" | "active" | "finished";
  challenger_id: string;
  invited_id: string | null;
  challenger_color: "w" | "b" | "random";
  white_id: string | null;
  black_id: string | null;
  white_name: string | null;
  black_name: string | null;
  bot_level: number | null;
  rated: number;
  tc: string;
  white_ms: number | null;
  black_ms: number | null;
  turn_started_at: number | null;
  fen: string;
  moves: string;
  history: string;
  last_move: string | null;
  draw_offer: "w" | "b" | null;
  result: "w" | "b" | "draw" | "aborted" | null;
  reason: string | null;
  white_delta: number | null;
  black_delta: number | null;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  version: number;
}

export interface Player {
  guild_id: string;
  user_id: string;
  name: string;
  rating: number;
  games: number;
  wins: number;
  losses: number;
  draws: number;
  puzzle_rating: number;
  puzzles_solved: number;
  puzzles_failed: number;
}

export interface Puzzle {
  id: string;
  fen: string;
  solution: string;
  rating: number;
  themes: string;
  last_move: string | null;
  fetched_at: number;
}

export interface PuzzleRun {
  id: number;
  guild_id: string;
  channel_id: string;
  user_id: string;
  puzzle_id: string;
  kind: "daily" | "random";
  day: string | null;
  fen: string;
  step: number;
  last_move: string | null;
  status: "active" | "solved" | "failed";
  rated: number;
  delta: number | null;
  started_at: number;
  ended_at: number | null;
}

export interface BotRecord {
  bot_level: number;
  wins: number;
  losses: number;
  draws: number;
}

const GAME_COLUMNS = [
  "id", "guild_id", "channel_id", "status", "challenger_id", "invited_id", "challenger_color", "white_id", "black_id",
  "white_name", "black_name", "bot_level", "rated", "tc", "white_ms", "black_ms", "turn_started_at", "fen", "moves",
  "history", "last_move", "draw_offer", "result", "reason", "white_delta", "black_delta", "created_at", "started_at",
  "ended_at", "version",
] as const;

export class Store {
  constructor(private db: D1Database) {}

  // ---------- Games ----------

  async insertGame(g: Game): Promise<void> {
    await this.db
      .prepare(`INSERT INTO games (${GAME_COLUMNS.join(", ")}) VALUES (${GAME_COLUMNS.map(() => "?").join(", ")})`)
      .bind(...GAME_COLUMNS.map((c) => g[c]))
      .run();
  }

  /**
   * Save a changed game, but only if nobody else changed it since we read it.
   * Returns false if someone did (then the caller should tell the player to try again).
   */
  async saveGame(g: Game): Promise<boolean> {
    const cols = GAME_COLUMNS.filter((c) => c !== "id" && c !== "version");
    const res = await this.db
      .prepare(`UPDATE games SET ${cols.map((c) => `${c} = ?`).join(", ")}, version = version + 1 WHERE id = ? AND version = ?`)
      .bind(...cols.map((c) => g[c]), g.id, g.version)
      .run();
    if (res.meta.changes !== 1) return false;
    g.version++;
    return true;
  }

  getGame(id: string): Promise<Game | null> {
    return this.db.prepare("SELECT * FROM games WHERE id = ?").bind(id).first<Game>();
  }

  /** Your game in progress in this channel. */
  activeGameIn(channelId: string, userId: string): Promise<Game | null> {
    return this.db
      .prepare("SELECT * FROM games WHERE channel_id = ? AND status = 'active' AND (white_id = ? OR black_id = ?) LIMIT 1")
      .bind(channelId, userId, userId)
      .first<Game>();
  }

  /** Games for the board app: everything in progress in this channel, plus ones that ended since `since` (so the final position stays up). */
  async channelGames(channelId: string, since: number): Promise<Game[]> {
    const res = await this.db
      .prepare(
        `SELECT * FROM games WHERE channel_id = ? AND (status = 'active' OR (status = 'finished' AND result != 'aborted' AND ended_at > ? AND started_at IS NOT NULL))
         ORDER BY status = 'active' DESC, COALESCE(ended_at, started_at) DESC LIMIT 25`,
      )
      .bind(channelId, since)
      .all<Game>();
    return res.results;
  }

  /** Your open challenge in this channel. */
  challengeBy(channelId: string, userId: string): Promise<Game | null> {
    return this.db
      .prepare("SELECT * FROM games WHERE channel_id = ? AND status = 'challenge' AND challenger_id = ? LIMIT 1")
      .bind(channelId, userId)
      .first<Game>();
  }

  /** All your games in progress in this server. */
  async activeGamesFor(guildId: string, userId: string): Promise<Game[]> {
    const res = await this.db
      .prepare("SELECT * FROM games WHERE guild_id = ? AND status = 'active' AND (white_id = ? OR black_id = ?) ORDER BY started_at")
      .bind(guildId, userId, userId)
      .all<Game>();
    return res.results;
  }

  /** Timed games that might have run out, and challenges older than `challengeCutoff`. */
  async gamesToSweep(challengeCutoff: number): Promise<Game[]> {
    const res = await this.db
      .prepare(
        "SELECT * FROM games WHERE (status = 'active' AND tc != 'none' AND bot_level IS NULL) OR (status = 'challenge' AND created_at < ?) LIMIT 200",
      )
      .bind(challengeCutoff)
      .all<Game>();
    return res.results;
  }

  async botRecord(guildId: string, userId: string): Promise<BotRecord[]> {
    const res = await this.db
      .prepare(
        `SELECT bot_level,
           SUM(CASE WHEN (result = 'w' AND white_id = ?1) OR (result = 'b' AND black_id = ?1) THEN 1 ELSE 0 END) AS wins,
           SUM(CASE WHEN (result = 'b' AND white_id = ?1) OR (result = 'w' AND black_id = ?1) THEN 1 ELSE 0 END) AS losses,
           SUM(CASE WHEN result = 'draw' THEN 1 ELSE 0 END) AS draws
         FROM games WHERE guild_id = ?2 AND status = 'finished' AND bot_level IS NOT NULL AND (white_id = ?1 OR black_id = ?1)
         GROUP BY bot_level ORDER BY bot_level`,
      )
      .bind(userId, guildId)
      .all<BotRecord>();
    return res.results;
  }

  // ---------- Players ----------

  async player(guildId: string, userId: string, name: string): Promise<Player> {
    const p = await this.db.prepare("SELECT * FROM players WHERE guild_id = ? AND user_id = ?").bind(guildId, userId).first<Player>();
    return p ?? { guild_id: guildId, user_id: userId, name, rating: 1200, games: 0, wins: 0, losses: 0, draws: 0, puzzle_rating: 1500, puzzles_solved: 0, puzzles_failed: 0 };
  }

  findPlayer(guildId: string, userId: string): Promise<Player | null> {
    return this.db.prepare("SELECT * FROM players WHERE guild_id = ? AND user_id = ?").bind(guildId, userId).first<Player>();
  }

  savePlayerStmt(p: Player): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO players (guild_id, user_id, name, rating, games, wins, losses, draws, puzzle_rating, puzzles_solved, puzzles_failed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (guild_id, user_id) DO UPDATE SET name = excluded.name, rating = excluded.rating, games = excluded.games,
           wins = excluded.wins, losses = excluded.losses, draws = excluded.draws, puzzle_rating = excluded.puzzle_rating,
           puzzles_solved = excluded.puzzles_solved, puzzles_failed = excluded.puzzles_failed`,
      )
      .bind(p.guild_id, p.user_id, p.name, p.rating, p.games, p.wins, p.losses, p.draws, p.puzzle_rating, p.puzzles_solved, p.puzzles_failed);
  }

  async savePlayers(...players: Player[]): Promise<void> {
    await this.db.batch(players.map((p) => this.savePlayerStmt(p)));
  }

  async leaderboard(guildId: string, by: "rating" | "wins" | "puzzle", limit = 10): Promise<Player[]> {
    const sql = {
      rating: "SELECT * FROM players WHERE guild_id = ? AND games > 0 ORDER BY rating DESC, games DESC LIMIT ?",
      wins: "SELECT * FROM players WHERE guild_id = ? AND games > 0 ORDER BY wins DESC, rating DESC LIMIT ?",
      puzzle: "SELECT * FROM players WHERE guild_id = ? AND puzzles_solved + puzzles_failed > 0 ORDER BY puzzle_rating DESC, puzzles_solved DESC LIMIT ?",
    }[by];
    const res = await this.db.prepare(sql).bind(guildId, limit).all<Player>();
    return res.results;
  }

  // ---------- Puzzles ----------

  getPuzzle(id: string): Promise<Puzzle | null> {
    return this.db.prepare("SELECT * FROM puzzles WHERE id = ?").bind(id).first<Puzzle>();
  }

  async savePuzzle(p: Puzzle): Promise<void> {
    await this.db
      .prepare("INSERT OR IGNORE INTO puzzles (id, fen, solution, rating, themes, last_move, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(p.id, p.fen, p.solution, p.rating, p.themes, p.last_move, p.fetched_at)
      .run();
  }

  async dailyPuzzleId(day: string): Promise<string | null> {
    const row = await this.db.prepare("SELECT puzzle_id FROM daily_puzzles WHERE day = ?").bind(day).first<{ puzzle_id: string }>();
    return row?.puzzle_id ?? null;
  }

  /** Set the day's puzzle unless another request already did. Returns the one that stuck. */
  async setDailyPuzzle(day: string, puzzleId: string): Promise<string> {
    await this.db.prepare("INSERT OR IGNORE INTO daily_puzzles (day, puzzle_id) VALUES (?, ?)").bind(day, puzzleId).run();
    return (await this.dailyPuzzleId(day)) ?? puzzleId;
  }

  /** A stored puzzle near a rating that this person hasn't tried, for when Lichess can't be reached. */
  storedPuzzleNear(guildId: string, userId: string, rating: number): Promise<Puzzle | null> {
    return this.db
      .prepare(
        `SELECT * FROM puzzles WHERE id NOT IN (SELECT puzzle_id FROM puzzle_runs WHERE guild_id = ? AND user_id = ?)
         ORDER BY ABS(rating - ?) LIMIT 1`,
      )
      .bind(guildId, userId, rating)
      .first<Puzzle>();
  }

  activeRun(guildId: string, userId: string): Promise<PuzzleRun | null> {
    return this.db
      .prepare("SELECT * FROM puzzle_runs WHERE guild_id = ? AND user_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1")
      .bind(guildId, userId)
      .first<PuzzleRun>();
  }

  /** Your newest puzzle run (in progress or finished), for the board app. */
  latestRun(guildId: string, userId: string): Promise<PuzzleRun | null> {
    return this.db
      .prepare("SELECT * FROM puzzle_runs WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1")
      .bind(guildId, userId)
      .first<PuzzleRun>();
  }

  dailyRun(guildId: string, userId: string, day: string): Promise<PuzzleRun | null> {
    return this.db
      .prepare("SELECT * FROM puzzle_runs WHERE guild_id = ? AND user_id = ? AND kind = 'daily' AND day = ?")
      .bind(guildId, userId, day)
      .first<PuzzleRun>();
  }

  async hasTried(guildId: string, userId: string, puzzleId: string): Promise<boolean> {
    const row = await this.db
      .prepare("SELECT 1 FROM puzzle_runs WHERE guild_id = ? AND user_id = ? AND puzzle_id = ? LIMIT 1")
      .bind(guildId, userId, puzzleId)
      .first();
    return row != null;
  }

  /** Start a run. Returns null if it's a daily this person already has. */
  async insertRun(r: Omit<PuzzleRun, "id">): Promise<PuzzleRun | null> {
    const res = await this.db
      .prepare(
        `INSERT OR IGNORE INTO puzzle_runs (guild_id, channel_id, user_id, puzzle_id, kind, day, fen, step, last_move, status, rated, delta, started_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(r.guild_id, r.channel_id, r.user_id, r.puzzle_id, r.kind, r.day, r.fen, r.step, r.last_move, r.status, r.rated, r.delta, r.started_at, r.ended_at)
      .run();
    if (res.meta.changes !== 1) return null;
    return { ...r, id: Number(res.meta.last_row_id) };
  }

  /** Save a run's progress, only if nobody moved it on since step `fromStep` (stops double-submits). */
  async saveRun(r: PuzzleRun, fromStep: number, player?: Player): Promise<boolean> {
    const res = await this.db
      .prepare("UPDATE puzzle_runs SET fen = ?, step = ?, last_move = ?, status = ?, delta = ?, ended_at = ? WHERE id = ? AND status = 'active' AND step = ?")
      .bind(r.fen, r.step, r.last_move, r.status, r.delta, r.ended_at, r.id, fromStep)
      .run();
    if (res.meta.changes !== 1) return false;
    if (player) await this.savePlayers(player);
    return true;
  }
}
