# Gambit

Chess for your Discord server, played with slash commands.

- **Play each other**: challenge someone, or post an open challenge anyone can accept. Games can be **live** with a chess clock (5+0, 10+5, 15+10), **correspondence** with 1, 3 or 7 days per move, or have **no time limit** at all. Games stay open between moves, so you can play a quick game or one that lasts all week.
- **Play the bot**: five levels, from Beginner to Master.
- **Puzzles**: a **daily puzzle** that's the same for everyone and changes at midnight Central, plus **random puzzles** picked around your puzzle rating. Puzzles come from [Lichess](https://lichess.org/training).
- **Ratings**: rated games use Elo, starting at 1200. Puzzles have their own rating, starting at 1500. `/stats` and `/leaderboard` show how everyone's doing.

- **Drag-and-drop board**: press **Open board** under any game (or use `/gambit open`) and a real chessboard opens right inside Discord. Drag pieces (or tap one, then tap where it goes) to move.

Every move posts a fresh picture of the board, with the last move highlighted and the king shown in red when it's in check.

The bot runs on Cloudflare Workers and stores games in Cloudflare D1. Both are free for a bot this size.

## Commands

| Command | What it does |
| --- | --- |
| `/gambit play` | Challenge someone. Leave out `opponent:` to let anyone in the channel accept. Options: `color:`, `time:`, `rated:` (on by default) |
| `/gambit bot` | Play the bot. `level:` 1 Beginner, 2 Casual, 3 Club (default), 4 Expert, 5 Master. `color:` picks your side |
| `/move` | Make a move. Start typing and pick from the list of legal moves, or type it: `e4`, `Nf3`, `exd5`, `O-O`, `e7e8q`, `e2e4` |
| `/gambit board` | Show your game again, with the moves so far |
| `/gambit draw` | Offer a draw, or accept your opponent's offer |
| `/gambit resign` | Resign |
| `/gambit cancel` | Take back your open challenge |
| `/gambit games` | List all your games in this server, and which ones are waiting on you |
| `/gambit help` | How to play |
| `/puzzle daily` | Today's puzzle |
| `/puzzle random` | A random puzzle around your puzzle rating |
| `/solve` | Make a move in your puzzle (pick from the list as you type) |
| `/puzzle board` | Show your puzzle again |
| `/puzzle giveup` | Show the answer |
| `/stats` | Your rating, record, bot results and puzzle stats. Add `player:` for someone else |
| `/leaderboard` | This server's top players. `by:` rating, wins, or puzzle rating |

### The drag-and-drop board

Press **Open board** under any game the bot posts, or type `/gambit open`. A chessboard opens inside Discord, on desktop, mobile, or in the browser.

- Drag a piece to move it, or tap a piece and then tap a square. Legal moves show as dots. Pawns that reach the end let you pick a piece.
- It shows your games in that channel. If you're not playing, you can watch other people's games there. The **+ New** tab starts a bot game or a puzzle.
- It updates by itself within a couple of seconds when your opponent moves, and live clocks tick down on screen.
- Moves you make on the board are posted in the channel just like `/move`, so everyone can follow along and your opponent still gets pinged. You can switch between the board and slash commands whenever you like.
- **Offer draw**, **Resign** (tap twice, so you can't resign by accident) and **Flip board** sit beside the board.

### How games work

- Each person can have **one game per channel**. Want a second game going (say a week-long correspondence game and a quick blitz game)? Play it in another channel.
- **No time limit** games never time out. **Correspondence** games give you the set number of days for each move. **Live** games use a real chess clock: your time runs while it's your move, and you get the increment back after each move.
- If you run out of time, you lose. It's a draw instead if your opponent couldn't checkmate anyway (just a king, or a king and one bishop or knight).
- Running out of time is noticed the next time either player uses a command, and also by a check that runs every 10 minutes, so ratings stay right even if nobody comes back.
- In correspondence and no-limit games, the bot pings the player whose move it is. Live games don't ping, since you're both watching.
- The board picture faces whoever is to move. Against the bot, it always faces you.
- A draw offer stands until the other player moves. Moving is how you turn it down.
- If someone resigns or runs out of time before both players have made a move, the game is called off and doesn't count.
- Checkmate, stalemate, threefold repetition, the 50-move rule, and not enough pieces to checkmate are all handled.
- When a game ends, the bot attaches a `.pgn` file of the whole game. Upload it to Lichess or Chess.com to go over it.
- Challenges nobody accepts expire after a day.

### The bot

Cloudflare's free plan gives each request only about 10 milliseconds of computing, which is far too little to think through chess moves. So levels 2 to 5 ask the free hosted Stockfish engine at [chess-api.com](https://chess-api.com) for the bot's move. Lower levels search less deeply and sometimes play a weaker move on purpose. Level 1 never uses Stockfish: it plays simple moves of its own and is easy to beat.

If chess-api.com is down, the bot falls back to its own simple moves so your game can keep going. It plays much weaker while that's happening.

The bot accepts a draw offer only when it's clearly losing (level 1 always accepts). Bot games don't change your rating. `/stats` shows your wins, losses and draws against each level.

### Puzzles

- The daily puzzle is Lichess's puzzle of the day. It's the same for everyone and changes at midnight Central. You get one try a day, and when you finish, the bot posts a no-spoiler note ("Sam solved today's puzzle!") in the channel.
- Your puzzle board is private to you, so you can't spoil it for others.
- Any move that checkmates counts as correct, even if it isn't the move Lichess listed.
- A puzzle you've already tried won't change your puzzle rating if you see it again. Starting a new puzzle with one unfinished counts the unfinished one as a miss.

---

## Setup

This takes about 20 minutes. It's the same steps as setting up Wordy, with new names. You'll copy a few values between Discord, Cloudflare and your terminal, so keep a notes file open.

### What you need

- A **Discord** server where you can add apps.
- A free **Cloudflare** account (the same one as Wordy is fine).
- **Node.js** 20 or newer, and **Git**.

### Step 1: Download the code

```sh
git clone https://github.com/EngineeringDevNerd/gambit-discord-bot.git
cd gambit-discord-bot
npm install
```

Run every command from here on inside this `gambit-discord-bot` folder.

### Step 2: Create the Discord app

1. Go to https://discord.com/developers/applications and click **New Application**. Name it "Gambit" and create it.
2. On **General Information**, copy the **Application ID** and the **Public Key** into your notes.
3. In **Bot**, click **Reset Token** and copy the token. Treat it like a password and never commit it.
4. In **Installation**: make sure **Guild Install** is checked, add the scope `applications.commands` under **Default Install Settings → Guild Install**, click **Save Changes**, and copy the **Install Link**.

### Step 3: Log in to Cloudflare

```sh
npx wrangler login
```

### Step 4: Create the database

```sh
npx wrangler d1 create gambit
```

Copy the `database_id` it prints into `wrangler.toml` (replace `PASTE_YOUR_DATABASE_ID`, keep the quotes). If Wrangler offers to add the database to your config for you, say **No**. Then commit it so later pulls don't conflict: `git commit -am "Use my database"`.

Create the tables:

```sh
npm run db:migrate
```

### Step 5: Deploy

```sh
npm run deploy
npx wrangler secret put DISCORD_PUBLIC_KEY
```

Copy the web address `npm run deploy` prints (like `https://gambit-discord-bot.your-name.workers.dev`). Paste the **Public Key** when the second command asks for it.

### Step 6: Connect Discord to the bot

In the Developer Portal's **General Information**, paste the web address into **Interactions Endpoint URL** and click **Save Changes**.

### Step 7: Invite the bot, then add the slash commands

Open the **Install Link** in your browser, pick your server, and click **Authorize**.

Open `package.json`, replace `PASTE_YOUR_APPLICATION_ID` (under `"config"`) with your **Application ID**, save, and commit it.

Then register the commands. On **Windows PowerShell**:

```powershell
$env:DISCORD_TOKEN="your-bot-token"; $env:DISCORD_GUILD_ID="your-server-id"; npm run register
```

On a **Mac or Linux**:

```sh
DISCORD_TOKEN="your-bot-token" DISCORD_GUILD_ID="your-server-id" npm run register
```

You should see `Registered 6 commands to server ...`. (To get your server ID: Discord **User Settings → Advanced → Developer Mode**, then right-click the server icon → **Copy Server ID**.)

Once that's done you can reset the bot token in the Developer Portal. The bot itself never needs it; only the register step does.

### Step 8: Play

Try `/gambit bot level:1`, then `/move e4`. Or `/puzzle daily`.

### Step 9: Turn on the drag-and-drop board

This is a few one-time settings in the Discord Developer Portal, plus two secrets for Cloudflare.

1. **Bot permissions.** In **Installation → Default Install Settings → Guild Install**, add the scope `bot` next to `applications.commands`. Under **Permissions**, pick **View Channels**, **Send Messages** and **Attach Files**. Click **Save Changes**, then open the **Install Link** again and authorize it for your server. (The bot needs these to post moves made on the board.)
2. **Client secret.** On the **OAuth2** page, click **Reset Secret** and copy it. While you're there, under **Redirects**, add `https://127.0.0.1` and save (Discord requires one redirect, even though the board doesn't use it). Then run:
   ```powershell
   npx wrangler secret put DISCORD_CLIENT_SECRET
   ```
   and paste the secret.
3. **Bot token.** On the **Bot** page, click **Reset Token**, copy it, then run:
   ```powershell
   npx wrangler secret put DISCORD_BOT_TOKEN
   ```
   and paste it. This one stays stored in Cloudflare (encrypted, and only the bot can read it). If you reset the token later, run this command again with the new one, or moves made on the board won't show up in the channel.
4. **Activities.** In the left menu click **Activities → URL Mappings**. Set the **Root Mapping** (prefix `/`) target to your bot's address **without** `https://`, like `gambit-discord-bot.your-name.workers.dev`. Save. Then go to **Activities → Settings**, turn on **Enable Activities**, and save.
5. **Commands.** Register the commands again (Step 7's command, with `DISCORD_GUILD_ID`) so `/gambit open` shows up. You can use the same bot token you just stored.

Now press **Open board** under a game, or type `/gambit open`. The first time, Discord asks you to authorize Gambit. Click **Authorize**.

## Updating the bot

```sh
git pull
npm install
npm run db:migrate
npm run deploy
```

`npm install` picks up any new packages (only needed when an update adds some, but it's harmless). `npm run deploy` also rebuilds the board app.

If an update changes the commands, run the Step 7 register command again too (with `DISCORD_GUILD_ID` set, since a server copy of the commands overrides the global one). The pull request will say when.

## Changing the time zone

The daily puzzle changes at midnight in the zone set in `wrangler.toml` (`DAILY_TIME_ZONE`, default `America/Chicago`). Change it to any [time zone name](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones) and run `npm run deploy`.

## Troubleshooting

- **Discord won't save the Interactions Endpoint URL**: check that you deployed and ran `npx wrangler secret put DISCORD_PUBLIC_KEY` with the **Public Key**, not the token.
- **Commands don't show up**: register again with `DISCORD_GUILD_ID` set, then fully restart Discord.
- **"The application did not respond"**: run `npx wrangler tail` and try again to see the error. "no such table" means you need `npm run db:migrate`.
- **The bot plays badly at Master level**: chess-api.com is probably down, and the bot is using its fallback. `npx wrangler tail` will show `chess-api.com failed`.
- **The board says "Open Gambit's board from Discord"**: you opened the bot's address in a normal browser. The board only works inside Discord.
- **The board shows "Couldn't sign in" or "isn't set up yet"**: check Step 9's client secret and the `https://127.0.0.1` redirect.
- **Moves on the board don't show up in the channel**: the bot token secret is missing or was reset (Step 9.3), or the bot lacks Send Messages / Attach Files in that channel (Step 9.1). `npx wrangler tail` shows which.
- **"Open board" does nothing or shows an error**: Activities aren't turned on, or the URL mapping is wrong (Step 9.4).
- **`/puzzle` says it can't reach Lichess**: Lichess is down or slow. Try again in a minute.

## How it works

Discord sends each slash command to the Worker's web address. The Worker checks Discord's signature, reads and updates the game in D1, and replies with the board as a picture. A timer every 10 minutes ends games whose clock ran out.

```
src/
  index.ts      Receives requests from Discord and the board app; the 10-minute timer
  activity.ts   The board app's server side: sign-in, game state, moves
  handlers.ts   What each command, button and autocomplete does
  chess.ts      Move parsing and game endings, on top of chess.js
  clock.ts      Time controls, Elo, and the daily-puzzle day
  engine.ts     The bot: Stockfish via chess-api.com, plus a simple fallback
  puzzles.ts    Fetching and checking Lichess puzzles
  image.ts      Draws the board picture
  png.ts        A small PNG encoder
  pieces.ts     Pre-drawn piece shapes for the picture (generated)
  db.ts         Database reads and writes
  discord.ts    Small helpers for Discord's API
  respond.ts    Makes sure Discord always gets an answer within 3 seconds
activity/
  main.ts       The board app itself (built into public/app.js)
public/         The board app's page and piece pictures
scripts/
  register-commands.mjs   Registers the slash commands with Discord
  make-pieces.py          Redraws the pieces (pieces.ts and public/pieces/), only to change their look
migrations/     Database tables (npm run db:migrate)
```

## Developing locally

```sh
npm test            # run the tests
npm run typecheck   # check types
```

## Credits

- Chess rules: [chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause).
- Bot moves: [Stockfish](https://stockfishchess.org) via [chess-api.com](https://chess-api.com).
- Puzzles: [Lichess](https://lichess.org), whose puzzle database is public domain (CC0).
- Piece shapes: drawn from the DejaVu Sans font.
