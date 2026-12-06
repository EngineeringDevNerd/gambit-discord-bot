// Entry point. Cloudflare runs `fetch` for every request Discord sends us,
// and `scheduled` every few minutes to end games whose clock ran out.

import { Store } from "./db";
import { checkTimeZone } from "./clock";
import { InteractionType, ResponseType, autocompleteResult, json, reply, verifySignature, type Interaction } from "./discord";
import { handleAutocomplete, handleCommand, handleComponent, sweep, type Ctx } from "./handlers";
import { respondInTime } from "./respond";

export interface Env {
  DB: D1Database;
  /** From the Discord Developer Portal, "General Information" page. */
  DISCORD_PUBLIC_KEY: string;
  /** Time zone whose midnight starts a new daily puzzle, from wrangler.toml. Default America/Chicago. */
  DAILY_TIME_ZONE?: string;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === "GET") {
      return new Response("Gambit is running. Point Discord's Interactions Endpoint URL here.");
    }
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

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
