import { teammateIdSchema } from "@grasp-os/shared/teammates";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { teammateObject } from "../src/durable-objects.ts";
import { cleanupTeammates } from "../src/teammate-cleanup.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { answerFor, setup, work } from "./teammate-review.ts";

// A page that follows a Soul is told that its work changed, and reads again
// what it shows. The ways that can go wrong: what is told says something of
// the work, or who did it; somebody hears that others asked for something, or
// how often; somebody follows who may see none of it, or goes on
// being told once they may not; it is told before what it then reads is there,
// so the page stays behind; or one that is erased goes on telling.

const idp = mockIdp();
type Person = Awaited<ReturnType<typeof signedInApi>>;

/** A Soul with an owner, its key, and people who come across it. */
const desk = async () => {
  await answeringProvider(() => answerFor("It leaves today."));
  const [owner, backup, asker, colleague] = await Promise.all([
    signedInApi(idp, "user"),
    signedInApi(idp, "user"),
    signedInApi(idp, "user"),
    signedInApi(idp, "user"),
  ]);
  const { teammateId, generation } = await owner.api.teammates.create({
    ...setup,
    backupId: backup.userId,
    key: crypto.randomUUID(),
  });
  return { owner, backup, asker, colleague, key: { teammateId, generation } };
};
type Key = Awaited<ReturnType<typeof desk>>["key"];

/** `person` following: all they were told, and whether core let go. `changed` runs at each telling. */
const follow = async (
  { api }: Person,
  { teammateId }: Pick<Key, "teammateId">,
  changed?: () => void
) => {
  const page: { told: unknown[][]; ended: boolean } = {
    told: [],
    ended: false,
  };
  await api.teammates.follow(
    { teammateId },
    Object.assign(
      (...told: unknown[]) => {
        page.told.push(told);
        changed?.();
      },
      {
        [Symbol.dispose]: () => {
          page.ended = true;
        },
      }
    )
  );
  return page;
};

const asked = async ({ api }: Person, key: Key) =>
  await api.teammates.assign({ ...key, ...work, key: crypto.randomUUID() });

/** Its owner dismisses the draft that `requester` asked for. */
const dismissed = async (
  { api: { teammates } }: Person,
  key: Key,
  requester: Person
) => {
  const { items } = await teammates.threads(key);
  const found = items.find(
    (each) => each.requester?.userId === requester.userId
  );
  const draft = { ...key, draftId: found?.draftId ?? "" };
  const { revision } = await teammates.draft(draft);
  await teammates.dismissDraft({ ...draft, revision });
};

describe("A page that follows a Soul", () => {
  it("is told that its work changed once that can be read, and nothing of it", async () => {
    const { owner, asker, key } = await desk();
    const looks: Promise<string[]>[] = [];
    const look = async () => {
      const { items } = await owner.api.teammates.threads(key);
      return items.map(({ state }) => state);
    };
    const page = await follow(owner, key, () => {
      looks.push(look());
    });
    await asked(asker, key);
    // Whoever reads as they are told, and never again, has it as it is.
    await vi.waitFor(
      async () => {
        await expect(looks.at(-1)).resolves.toStrictEqual(["review"]);
      },
      { timeout: 30_000 }
    );
    const before = page.told.length;
    await dismissed(owner, key, asker);
    await vi.waitFor(() => {
      expect(page.told).toHaveLength(before + 1);
    });
    expect(page.told.flat().filter((each) => each !== undefined)).toStrictEqual(
      []
    );

    // One that follows later is told at once, as what it read may be behind.
    const later = await follow(owner, key);
    await vi.waitFor(() => {
      expect(later.told).toHaveLength(1);
    });
  });

  it("hears of all its work where it checks the replies, else of what it asked for alone, for as long as it may", async () => {
    const { owner, backup, asker, colleague, key } = await desk();
    const refused = async (person: Person, teammateId = key.teammateId) =>
      await outcome(follow(person, { teammateId }));
    const backups = await follow(backup, key);
    /** Asks for a reply, and is over once that is written and everybody was told. */
    const written = async (person: Person) => {
      await asked(person, key);
      await expect
        .poll(
          async () =>
            await runInDurableObject(
              teammateObject(env, key.teammateId),
              (_desk, { storage }) =>
                storage.sql
                  .exec(
                    "select 1 from drafts where state='writing' or sync_due is not null"
                  )
                  .toArray().length
            ),
          { timeout: 30_000 }
        )
        .toBe(0);
    };
    const early = await refused(asker);
    await written(asker);
    const askers = await follow(asker, key);
    await vi.waitFor(() => {
      expect(askers.told).toHaveLength(1);
    });
    expect({
      early,
      colleague: await refused(colleague),
      nobody: await refused(
        owner,
        teammateIdSchema.parse(`tm_${crypto.randomUUID()}`)
      ),
    }).toStrictEqual({
      early: "teammate.forbidden",
      colleague: "teammate.forbidden",
      nobody: "teammate.not_found",
    });

    const { length: before } = backups.told;
    // A colleague's request says nothing to the asker; what is told of their
    // own after it finds them having heard of nothing else.
    await written(colleague);
    await vi.waitFor(() => {
      expect(backups.told.length).toBeGreaterThan(before);
    });
    // Theirs may have changed before the latest did, so one that opens is told.
    const reopened = await follow(asker, key);
    await vi.waitFor(() => {
      expect(reopened.told).toHaveLength(1);
    });
    await dismissed(owner, key, asker);
    await vi.waitFor(() => {
      expect([askers.told.length, reopened.told.length]).toStrictEqual([2, 2]);
    });

    await env.DB.prepare("update users set banned=1 where id=?")
      .bind(asker.userId)
      .run();
    await dismissed(owner, key, colleague);
    await vi.waitFor(() => {
      expect(askers).toStrictEqual({
        told: [[undefined], [undefined]],
        ended: true,
      });
    });
  });

  it("is let go of once the Soul is erased", async () => {
    const { owner, key } = await desk();
    const page = await follow(owner, key);
    await owner.api.teammates.erase(key);
    await cleanupTeammates(env, new Date());
    await vi.waitFor(() => {
      expect(page).toStrictEqual({ told: [], ended: true });
    });
    await expect(outcome(follow(owner, key))).resolves.toBe(
      "teammate.not_found"
    );
  });
});
