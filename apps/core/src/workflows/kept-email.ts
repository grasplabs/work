import { log } from "@grasp-os/shared/log";

import type { Swept } from "../cleanup.ts";
import { sweptNothing } from "../cleanup.ts";

// What of the mail an email trigger received (inbound-email.ts) waits in
// R2 (`FILES`, in the EU): an attachment a delivery's start copies into
// its run (`stagedAttachmentKey`), under the UTC day it was staged. Each
// delivery stages a copy of its own, which nothing reads once its start
// is decided, and the start deletes it. Only its day's name says when a
// copy its start never deleted goes: the clock's daily cleanup deletes a
// day's objects once a day has passed since that day ended
// (`deleteExpiredEmail`), so it is gone one to two days on.

/** Where staged attachments are, in `FILES`: by day, then trigger. */
export const stagedEmailPrefix = "inbound-email/";

/** How many days a staged attachment is kept, at least (see above). */
const stagedRetentionDays = 1;

const dayMs = 24 * 60 * 60 * 1000;

/** The UTC day of `time`, as `2026-09-29`. */
const dayOf = (time: Date): string => time.toISOString().slice(0, 10);

/** The first day whose staged attachments are still kept at `now`. */
const firstStagedDay = (now: Date): string =>
  dayOf(new Date(now.getTime() - stagedRetentionDays * dayMs));

/**
 * Where attachment `index` of message `id`, to email trigger `triggerId`,
 * waits while one delivery's start copies it into the run
 * (inbound-email.ts): a key of that delivery's own, so another delivery
 * of the message deleting its copy never takes this one; under today's
 * day, so a copy its start never deleted goes with that day's staged
 * attachments (`deleteExpiredEmail`).
 */
export const stagedAttachmentKey = (
  triggerId: string,
  id: string,
  index: number
): string =>
  `${stagedEmailPrefix}${dayOf(new Date())}/triggers/${triggerId}/${id}/${String(index)}-${crypto.randomUUID()}`;

/** The most staged attachments one clock run deletes: one R2 list and delete. */
const maxDeletedPerRun = 1000;

/**
 * Deletes staged attachments once their days are over: up to
 * `maxDeletedPerRun` of the oldest day's at `now`, so a day of any size is
 * gone within a few runs, and days missed (an outage) one after another.
 * R2 lists a day only while it holds an attachment. Full when it deleted
 * as many as it may, or an expired day is left behind the one it
 * deleted from.
 */
export const deleteExpiredEmail = async (
  env: Env,
  now: Date
): Promise<Swept> => {
  const { delimitedPrefixes } = await env.FILES.list({
    prefix: stagedEmailPrefix,
    delimiter: "/",
  });
  const firstKept = `${stagedEmailPrefix}${firstStagedDay(now)}/`;
  const expired = delimitedPrefixes.toSorted().filter((day) => day < firstKept);
  const [oldest] = expired;
  if (oldest === undefined) {
    return sweptNothing;
  }
  const { objects } = await env.FILES.list({
    prefix: oldest,
    limit: maxDeletedPerRun,
  });
  if (objects.length === 0) {
    return sweptNothing;
  }
  await env.FILES.delete(objects.map(({ key }) => key));
  log.info("workflow.email_deleted", {
    day: oldest.slice(stagedEmailPrefix.length, -1),
    attachments: objects.length,
  });
  return {
    done: objects.length,
    full: objects.length === maxDeletedPerRun || expired.length > 1,
  };
};
