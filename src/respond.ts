// Make sure Discord always hears back within its 3-second limit.
//
// Most requests finish in well under a second. But the first request after the
// bot has been idle can be slow while Cloudflare wakes the Worker and the
// database. If the work isn't done in time, we tell Discord "still working"
// (a deferred response), keep going in the background, and then fill in the
// real reply once it's ready.

import {
  EPHEMERAL, InteractionType, ResponseType, editOriginal, json, sendFollowUp, toResponse,
  type Interaction, type Reply,
} from "./discord";

/** Discord gives up after 3 seconds. Leave headroom for the trip back. */
export const DEFER_AFTER_MS = 2000;

export interface RespondOptions {
  interaction: Interaction;
  /** The real work. Resolves to the reply we'd normally send. */
  work: Promise<Reply>;
  /** Follow-up jobs the work queued. They run only after the reply is out. */
  afterReply: () => Promise<unknown>;
  waitUntil: (p: Promise<unknown>) => void;
  deferAfterMs?: number;
}

export async function respondInTime(opts: RespondOptions): Promise<Response> {
  const { interaction, work, afterReply, waitUntil, deferAfterMs = DEFER_AFTER_MS } = opts;

  let timer: ReturnType<typeof setTimeout> | null = null;
  const slow = new Promise<"slow">((resolve) => {
    timer = setTimeout(() => resolve("slow"), deferAfterMs);
  });
  const first = await Promise.race([work, slow]);
  clearTimeout(timer);

  if (first !== "slow") {
    waitUntil(afterReply());
    return toResponse(first);
  }

  console.warn(`Took over ${deferAfterMs}ms, deferring reply`, interaction.data?.name ?? interaction.data?.custom_id);
  waitUntil(
    work
      .then((res) => deliverLate(interaction, res))
      .then(afterReply)
      .catch((err) => console.error("Late reply failed", err)),
  );

  const isButton = interaction.type === InteractionType.MESSAGE_COMPONENT;
  // A deferred command reply is private by default. If the real reply turns out
  // to be public (like a collab board), deliverLate posts it publicly.
  return json(
    isButton
      ? { type: ResponseType.DEFERRED_UPDATE_MESSAGE }
      : { type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: { flags: EPHEMERAL } },
  );
}

/** Send the finished reply after a deferred response. */
export async function deliverLate(interaction: Interaction, res: Reply): Promise<void> {
  const { type, data = {}, files } = res;
  const { flags, ...rest } = data;
  const ephemeral = ((flags ?? 0) & EPHEMERAL) !== 0;

  if (interaction.type === InteractionType.MESSAGE_COMPONENT) {
    if (type === ResponseType.UPDATE_MESSAGE) {
      // e.g. someone pressed Join: update the lobby message.
      await editOriginal(interaction, rest, files);
    } else {
      // e.g. "Only the host can start the game."
      await sendFollowUp(interaction, data, files);
    }
    return;
  }

  if (ephemeral) {
    // Fill in the private "thinking..." message.
    await editOriginal(interaction, rest, files);
  } else {
    // The "thinking..." message is private, but this reply is meant for
    // everyone, so close out the private one and post the reply publicly.
    await editOriginal(interaction, { content: "✅ Done. See the message below." });
    await sendFollowUp(interaction, rest, files);
  }
}
