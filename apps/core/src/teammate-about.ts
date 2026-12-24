import type { About, Key } from "@grasp-os/shared/teammates";

import type { teammateObject } from "./durable-objects.ts";
import { routinesOf } from "./routines-rpc.ts";
import { live, workflowSeenBy } from "./teammate-access.ts";
import { calendarsShown } from "./teammate-calendar.ts";
import { skillsKnown } from "./teammate-skill.ts";

// What a teammate knows, does and uses, on one page for whoever checks its
// work. Everything here has its own home and its own rule for who may read
// it, and is read there each time: nothing is kept for this page.
//
// What can go wrong, and what holds it:
// - A backup reads how it works, whose calendars it looks in, or the
//   owner's routines. The playbook and the calendars go by the owner's
//   right to them, and routines are the reader's own, from their own object.
// - What a workflow read shows through what it asked for. Only drafts the
//   reader may be shown count (`used`), and a workflow is named only to who
//   may open it.
// - A skill nobody may read any more is still named. Its name comes from the
//   company's list as the reader has it now.
// - Its owner changes while it is read: `key` holds the generation they
//   had, which the last check asks again.

/** How far back what it did is counted. */
const aboutDays = 30;

export const aboutTeammate = async (
  env: Env,
  user: string,
  key: Key,
  desk: ReturnType<typeof teammateObject>
): Promise<About> => {
  const { owner_id: owner } = await live(env, user, key, "review");
  const [used, routines, calendars] = await Promise.all([
    desk.used(user, key, aboutDays),
    routinesOf(env, user, key.teammateId),
    owner === null ? [] : calendarsShown(env, user, key, owner),
  ]);
  const [known, workflows] = await Promise.all([
    used.skills.length === 0
      ? new Map<string, string>()
      : skillsKnown(env, user),
    Promise.all(
      used.workflows.map(async ({ id, drafts }) => {
        const seen = await workflowSeenBy(env, user, id);
        return seen === null ? [] : [{ ...seen, drafts }];
      })
    ),
  ]);
  await live(env, user, key, "review");
  return {
    days: aboutDays,
    knows: {
      playbook: used.playbook,
      skills: used.skills.flatMap(({ name, drafts }) => {
        const description = known.get(name);
        return description === undefined ? [] : [{ name, description, drafts }];
      }),
    },
    does: { routines, workflows: workflows.flat() },
    uses: { calendars },
    ...(used.unchecked && { unread: true as const }),
  };
};
