-- Games: challenges, games in progress, and finished games.
CREATE TABLE games (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  -- 'challenge' (waiting for someone to accept), 'active', 'finished'
  status TEXT NOT NULL,
  challenger_id TEXT NOT NULL,
  -- For a challenge to one person. NULL = anyone can accept.
  invited_id TEXT,
  -- What the challenger asked for: 'w', 'b' or 'random'
  challenger_color TEXT NOT NULL DEFAULT 'random',
  white_id TEXT,
  black_id TEXT,
  white_name TEXT,
  black_name TEXT,
  -- 1-5 for a game against the bot (the bot's id is 'bot'), else NULL
  bot_level INTEGER,
  rated INTEGER NOT NULL DEFAULT 0,
  -- Time control: 'none', 'corr1', 'corr3', 'corr7', '5+0', '10+5', '15+10'
  tc TEXT NOT NULL DEFAULT 'none',
  white_ms INTEGER,
  black_ms INTEGER,
  -- When the side to move started thinking (clocks and per-move deadlines count from here)
  turn_started_at INTEGER,
  fen TEXT NOT NULL,
  -- Moves so far in SAN, space separated
  moves TEXT NOT NULL DEFAULT '',
  -- Earlier positions, for threefold repetition, '|' separated
  history TEXT NOT NULL DEFAULT '',
  last_move TEXT,
  draw_offer TEXT,
  -- 'w', 'b', 'draw' or 'aborted'
  result TEXT,
  reason TEXT,
  white_delta INTEGER,
  black_delta INTEGER,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  -- Bumped on every change, so two requests can't both change the same game at once
  version INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX games_channel ON games (channel_id, status);
CREATE INDEX games_white ON games (guild_id, white_id, status);
CREATE INDEX games_black ON games (guild_id, black_id, status);
CREATE INDEX games_status ON games (status, turn_started_at);

-- Ratings and totals, per server.
CREATE TABLE players (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  rating INTEGER NOT NULL DEFAULT 1200,
  games INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0,
  puzzle_rating INTEGER NOT NULL DEFAULT 1500,
  puzzles_solved INTEGER NOT NULL DEFAULT 0,
  puzzles_failed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (guild_id, user_id)
);

-- Puzzles fetched from Lichess, kept so each is fetched once.
CREATE TABLE puzzles (
  id TEXT PRIMARY KEY,
  fen TEXT NOT NULL,
  -- Moves to find (and the replies), UCI, space separated. The solver moves first.
  solution TEXT NOT NULL,
  rating INTEGER NOT NULL,
  themes TEXT NOT NULL DEFAULT '',
  -- The opponent's move that set up the puzzle (UCI), to highlight on the board
  last_move TEXT,
  fetched_at INTEGER NOT NULL
);
CREATE INDEX puzzles_rating ON puzzles (rating);

-- Which puzzle is the daily one for each day.
CREATE TABLE daily_puzzles (
  day TEXT PRIMARY KEY,
  puzzle_id TEXT NOT NULL
);

-- Someone's go at a puzzle.
CREATE TABLE puzzle_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  puzzle_id TEXT NOT NULL,
  -- 'daily' or 'random'
  kind TEXT NOT NULL,
  day TEXT,
  fen TEXT NOT NULL,
  -- Index into the solution of the next move to find
  step INTEGER NOT NULL DEFAULT 0,
  -- Moves played so far (UCI), for showing the last move
  last_move TEXT,
  -- 'active', 'solved', 'failed'
  status TEXT NOT NULL,
  rated INTEGER NOT NULL DEFAULT 0,
  delta INTEGER,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX puzzle_runs_user ON puzzle_runs (guild_id, user_id, status);
CREATE INDEX puzzle_runs_puzzle ON puzzle_runs (guild_id, user_id, puzzle_id);
-- One daily puzzle per person per day.
CREATE UNIQUE INDEX puzzle_runs_daily ON puzzle_runs (guild_id, user_id, day) WHERE kind = 'daily';
