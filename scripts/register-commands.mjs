// Tells Discord about the bot's slash commands. Run it once, and again any
// time the commands below change.
//
//   DISCORD_TOKEN=... npm run register
//
// Add DISCORD_GUILD_ID=<your server id> to register to one server instantly.
// Without it, commands are global and can take up to an hour to show up.

const token = process.env.DISCORD_TOKEN;
// The Application ID lives in package.json ("config"). DISCORD_APPLICATION_ID overrides it.
const appId = process.env.DISCORD_APPLICATION_ID || process.env.npm_package_config_applicationId;
const guildId = process.env.DISCORD_GUILD_ID;

if (!token || !appId || appId.startsWith("PASTE")) {
  console.error("Set DISCORD_TOKEN first, and put your Application ID in package.json (config.applicationId). See the README.");
  process.exit(1);
}

const SUBCOMMAND = 1;
const STRING = 3;
const INTEGER = 4;
const BOOLEAN = 5;
const USER = 6;

const colorChoice = {
  name: "color",
  description: "Which side you play. Default: random",
  type: STRING,
  required: false,
  choices: [
    { name: "Random", value: "random" },
    { name: "White", value: "w" },
    { name: "Black", value: "b" },
  ],
};

const moveOption = {
  name: "move",
  description: "Your move. Start typing to pick from the legal moves (e4, Nf3, O-O, e2e4 all work)",
  type: STRING,
  required: true,
  autocomplete: true,
  max_length: 12,
};

const commands = [
  {
    name: "gambit",
    description: "Play chess",
    contexts: [0],
    options: [
      {
        name: "play",
        description: "Challenge someone to a game (or anyone, if you leave out opponent)",
        type: SUBCOMMAND,
        options: [
          { name: "opponent", description: "Who to play. Leave out to let anyone here accept", type: USER, required: false },
          colorChoice,
          {
            name: "time",
            description: "Time control. Default: no time limit",
            type: STRING,
            required: false,
            choices: [
              { name: "No time limit (move whenever)", value: "none" },
              { name: "1 day per move", value: "corr1" },
              { name: "3 days per move", value: "corr3" },
              { name: "7 days per move", value: "corr7" },
              { name: "Blitz 5+0 (live)", value: "5+0" },
              { name: "Rapid 10+5 (live)", value: "10+5" },
              { name: "Rapid 15+10 (live)", value: "15+10" },
            ],
          },
          { name: "rated", description: "Count toward ratings. Default: on", type: BOOLEAN, required: false },
        ],
      },
      {
        name: "bot",
        description: "Play against me",
        type: SUBCOMMAND,
        options: [
          {
            name: "level",
            description: "How strong I play. Default: 3 (Club)",
            type: INTEGER,
            required: false,
            choices: [
              { name: "1 - Beginner", value: 1 },
              { name: "2 - Casual", value: 2 },
              { name: "3 - Club", value: 3 },
              { name: "4 - Expert", value: 4 },
              { name: "5 - Master", value: 5 },
            ],
          },
          colorChoice,
        ],
      },
      { name: "board", description: "Show your game's board", type: SUBCOMMAND },
      { name: "draw", description: "Offer a draw, or accept your opponent's offer", type: SUBCOMMAND },
      { name: "resign", description: "Resign your game", type: SUBCOMMAND },
      { name: "cancel", description: "Take back your open challenge", type: SUBCOMMAND },
      { name: "games", description: "List all your games in this server", type: SUBCOMMAND },
      { name: "open", description: "Open the drag-and-drop board", type: SUBCOMMAND },
      { name: "help", description: "How to play", type: SUBCOMMAND },
    ],
  },
  { name: "move", description: "Make a move in your chess game", contexts: [0], options: [moveOption] },
  {
    name: "puzzle",
    description: "Chess puzzles",
    contexts: [0],
    options: [
      { name: "daily", description: "Today's puzzle (same for everyone, new at midnight)", type: SUBCOMMAND },
      { name: "random", description: "A random puzzle around your puzzle rating", type: SUBCOMMAND },
      { name: "board", description: "Show your current puzzle again", type: SUBCOMMAND },
      { name: "giveup", description: "Show the answer to your current puzzle", type: SUBCOMMAND },
    ],
  },
  { name: "solve", description: "Make a move in your puzzle", contexts: [0], options: [{ ...moveOption, description: "Your move. Start typing to pick from the legal moves" }] },
  {
    name: "stats",
    description: "Chess rating, record, and puzzle stats",
    contexts: [0],
    options: [{ name: "player", description: "Whose stats. Default: yours", type: USER, required: false }],
  },
  {
    name: "leaderboard",
    description: "This server's top chess players",
    contexts: [0],
    options: [
      {
        name: "by",
        description: "What to rank by. Default: rating",
        type: STRING,
        required: false,
        choices: [
          { name: "Rating", value: "rating" },
          { name: "Wins", value: "wins" },
          { name: "Puzzle rating", value: "puzzle" },
        ],
      },
    ],
  },
];

const url = guildId
  ? `https://discord.com/api/v10/applications/${appId}/guilds/${guildId}/commands`
  : `https://discord.com/api/v10/applications/${appId}/commands`;

// Turning on Activities gives the app a "Launch" command (an Entry Point).
// Discord refuses a global update that would delete it, so keep it.
if (!guildId) {
  const existing = await fetch(url, { headers: { authorization: `Bot ${token}` } });
  if (existing.ok) {
    const entry = (await existing.json()).find((c) => c.type === 4);
    if (entry) commands.push(entry);
  }
}

const res = await fetch(url, {
  method: "PUT",
  headers: { "content-type": "application/json", authorization: `Bot ${token}` },
  body: JSON.stringify(commands),
});

if (!res.ok) {
  console.error(`Discord said no (${res.status}):`, await res.text());
  process.exit(1);
}
console.log(`Registered ${commands.length} commands ${guildId ? `to server ${guildId}` : "globally"}.`);
