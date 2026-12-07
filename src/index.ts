// Entry point. Cloudflare runs `fetch` for every request Discord sends us,
// and `scheduled` every few minutes to end games whose clock ran out.

import { Store } from "./db";
import { checkTimeZone } from "./clock";
import { InteractionType, ResponseType, autocompleteResult, json, reply, verifySignature, type Interaction } from "./discord";
import { handleAutocomplete, handleCommand, handleComponent, sweep, type Ctx } from "./handlers";
import { respondInTime } from "./respond";
import { handleApi, type ActivityEnv } from "./activity";

export interface Env extends ActivityEnv {
  DB: D1Database;
  /** The board app's web page and pictures (public/). */
  ASSETS: Fetcher;
  /** From the Discord Developer Portal, "General Information" page. */
  DISCORD_PUBLIC_KEY: string;
  /** Time zone whose midnight starts a new daily puzzle, from wrangler.toml. Default America/Chicago. */
  DAILY_TIME_ZONE?: string;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Discord's proxy may pass board-app requests through with a /.proxy prefix.
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/\.proxy(?=\/)/, "");
    if (path.startsWith("/api/")) return handleApi(request, env, path, ctx);
    if (path === "/health") return new Response("Gambit is running. Point Discord's Interactions Endpoint URL at the main address.");
    if (request.method === "GET" || request.method === "HEAD") {
      // The board app: index.html, app.js, piece pictures.
      if (path !== url.pathname) url.pathname = path;
      return env.ASSETS.fetch(new Request(url, request));
    }
    if (request.method !== "POST" || path !== "/") return new Response("Not found", { status: 404 });

    const body = await request.text();
    const ok = await verifySignature(
      body,
      request.headers.get("X-Signature-Ed25519"),
      request.headers.get("X-Signature-Timestamp"),
      env.DISCORD_PUBLIC_KEY,
    );
    if (!ok) return new Response("Bad request signature", { status: 401 });

    const interaction = JSON.parse(body) as Interaction;
    if (interaction.type === InteractionType.PING) return json({ type: ResponseType.PONG });

    const store = new Store(env.DB);
    if (interaction.type === InteractionType.AUTOCOMPLETE) {
      try {
        return autocompleteResult(await handleAutocomplete(store, interaction));
      } catch (err) {
        console.error(err);
        return autocompleteResult([]);
      }
    }

    if (interaction.type !== InteractionType.APPLICATION_COMMAND && interaction.type !== InteractionType.MESSAGE_COMPONENT) {
      return new Response("Unknown interaction type", { status: 400 });
    }

    // Follow-up jobs the handlers queue. They run after our reply is out.
    const queued: Array<() => Promise<unknown>> = [];
    const handlerCtx: Ctx = {
      store,
      interaction,
      timeZone: checkTimeZone(env.DAILY_TIME_ZONE),
      later: (task) => queued.push(task),
      now: Date.now(),
    };

    const work = (async () => {
      try {
        return interaction.type === InteractionType.APPLICATION_COMMAND
          ? await handleCommand(handlerCtx)
          : await handleComponent(handlerCtx);
      } catch (err) {
        console.error(err);
        return reply("Something went wrong on my end. Try again in a moment.", { ephemeral: true });
      }
    })();

    return respondInTime({
      interaction,
      work,
      afterReply: async () => {
        for (const task of queued) await task();
      },
      waitUntil: (p) => ctx.waitUntil(p),
    });
  },

  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    const ended = await sweep(new Store(env.DB), Date.now());
    if (ended) console.log(`Ended ${ended} timed-out games or old challenges`);
  },
};
