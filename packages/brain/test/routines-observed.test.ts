// Routines seen in activity (routines-observed.ts, GRA-1764), at the
// store's own boundary: which step follows which, held to five distinct
// people of a team inside the read, worked out again at every read.
import type { NewEvent, ObservedRoutine } from "@grasp-os/brain/contract";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import type { Store } from "./export-reads.ts";

const shared = (): Store => env.BRAIN_STORE.getByName("brain");

const hourMs = 60 * 60 * 1000;

/** The host's key for events, as one id: the same on every add here. */
const keyId = "a".repeat(64);

/** Some hours ago, on the hour: inside the time events are kept. */
const base = Math.floor(Date.now() / hourMs) * hourMs - 200 * hourMs;

/** A tag of a person, as the host makes one: 64 hex characters. */
const personTag = (): string =>
  [...crypto.getRandomValues(new Uint8Array(32))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/** A step of a trail: its system, its kind, whether it writes, and the hour it was taken at. */
interface Taken {
  system: string;
  step: string;
  writes?: boolean;
  hour: number;
}

/** `who`'s steps in `team`, as events. */
const trail = (
  team: string,
  who: string,
  steps: readonly Taken[]
): NewEvent[] =>
  steps.map(({ system, step, writes = false, hour }) => ({
    key: crypto.randomUUID(),
    team,
    step,
    system,
    writes,
    item: null,
    who,
    at: new Date(base + hour * hourMs).toISOString(),
  }));

/** The routines the shared store answers for `team` now. */
const routinesOf = async (team: string): Promise<ObservedRoutine[]> => {
  const routines = await shared().observedRoutines();
  return routines.filter((each) => each.team === team);
};

/** A deal read in the CRM, then a mail written about it an hour later. */
const dealThenMail = (start: number, gap = 1): Taken[] => [
  { system: "crm", step: "deals.read", hour: start },
  { system: "mail", step: "mail.send", writes: true, hour: start + gap },
];

/** `people` new people of `team`, each taking `steps(person)`. */
const peopleTake = async (
  team: string,
  people: number,
  steps: (person: number) => Taken[]
): Promise<string[]> => {
  const tags = Array.from({ length: people }, personTag);
  await shared().addEvents({
    keyId,
    events: tags.flatMap((who, person) => trail(team, who, steps(person))),
  });
  return tags;
};

/** Erases a person whose tags are `who` from the shared store, their events with them. */
const erased = async (who: string[]): Promise<void> => {
  await shared().erasePersonShared({
    person: `person-${crypto.randomUUID()}`,
    identifiers: [],
    reason: "person_erased",
    events: { keyId, who },
  });
};

/** Each routine's steps, by kind alone. */
const stepsOf = (routines: readonly ObservedRoutine[]) =>
  routines.map(({ steps }) => steps.map(({ step }) => step));

describe("routines seen in activity", () => {
  it("show what five people of a team did, never what four did", async () => {
    const five = `team:${crypto.randomUUID()}`;
    const four = `team:${crypto.randomUUID()}`;
    await peopleTake(five, 5, () => dealThenMail(0));
    await peopleTake(four, 4, () => dealThenMail(0));

    expect({
      five: await routinesOf(five),
      four: await routinesOf(four),
    }).toStrictEqual({
      five: [
        {
          team: five,
          repeated: false,
          steps: [
            {
              system: "crm",
              step: "deals.read",
              writes: false,
              hoursAfter: null,
              possibleCrossSystemEffect: false,
            },
            {
              system: "mail",
              step: "mail.send",
              writes: true,
              hoursAfter: 1,
              possibleCrossSystemEffect: true,
            },
          ],
          variants: [],
        },
      ],
      four: [],
    });
  });

  it("reports repetition only while five distinct teammates repeat each pair", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const tags = await peopleTake(team, 5, (person) => [
      ...dealThenMail(0),
      ...dealThenMail(4, person === 0 ? 2 : 1),
    ]);
    await peopleTake(team, 1, () => dealThenMail(0));
    const before = await routinesOf(team);
    await erased(tags.slice(0, 1));
    expect([before, await routinesOf(team)]).toMatchObject([
      [{ repeated: true }],
      [{ repeated: false }],
    ]);
  });

  it("join consecutive pairs taken by different groups of five, dropping only the pair left with four", async () => {
    const team = `team:${crypto.randomUUID()}`;
    await peopleTake(team, 5, () => dealThenMail(0));
    const others = await peopleTake(team, 5, () => [
      { system: "mail", step: "mail.send", writes: true, hour: 1 },
      { system: "crm", step: "deals.update", writes: true, hour: 3 },
    ]);
    const joined = await routinesOf(team);
    await erased(others.slice(0, 1));
    expect({
      joined: stepsOf(joined),
      remaining: stepsOf(await routinesOf(team)),
    }).toStrictEqual({
      joined: [["deals.read", "mail.send", "deals.update"]],
      remaining: [["deals.read", "mail.send"]],
    });
  });

  it("show a routine that loops, alone or beside another group of steps, the same either way", async () => {
    const team = `team:${crypto.randomUUID()}`;
    // Five read a deal, mail about it and read it again: a loop.
    await peopleTake(team, 5, () => [
      { system: "crm", step: "deals.read", hour: 0 },
      { system: "mail", step: "mail.send", hour: 1 },
      { system: "crm", step: "deals.read", hour: 2 },
    ]);
    const alone = await routinesOf(team);
    // Five others take steps of their own, joined to none of the loop's.
    const others = await peopleTake(team, 5, () => [
      { system: "files", step: "files.read", hour: 0 },
      { system: "sheets", step: "rows.add", hour: 1 },
    ]);
    const both = await routinesOf(team);
    // And gone again: the five others erased.
    await erased(others);
    const again = await routinesOf(team);

    expect({ alone: stepsOf(alone), both: stepsOf(both) }).toStrictEqual({
      // Started at its smallest step by key, whatever else the team does.
      alone: [["deals.read", "mail.send"]],
      both: [
        ["deals.read", "mail.send"],
        ["files.read", "rows.add"],
      ],
    });
    expect({ inBoth: both.at(0), again }).toStrictEqual({
      inBoth: alone.at(0),
      again: alone,
    });
  });

  it("count people, not events: five of one person's are one person", async () => {
    const team = `team:${crypto.randomUUID()}`;
    await peopleTake(team, 1, () =>
      Array.from({ length: 5 }, (_, at) => dealThenMail(at * 10)).flat()
    );

    await expect(routinesOf(team)).resolves.toStrictEqual([]);
  });

  it("show a variant five took, and a timing no one person sets", async () => {
    const team = `team:${crypto.randomUUID()}`;
    // Six read a deal and mail; one of them mails nine hours later, ten
    // times, all in the past: pooled, their nine would be the middle of
    // all fifteen gaps; as one person's, it is one of six.
    await peopleTake(team, 6, (person) =>
      person === 0
        ? Array.from({ length: 10 }, (_, at) => dealThenMail(at * 15, 9)).flat()
        : dealThenMail(0)
    );
    await peopleTake(team, 5, () => [
      { system: "crm", step: "deals.read", hour: 0 },
      { system: "crm", step: "deals.update", writes: true, hour: 2 },
    ]);
    const [routine] = await routinesOf(team);

    expect({
      steps: routine?.steps.map(
        ({ step, hoursAfter, possibleCrossSystemEffect }) => ({
          step,
          hoursAfter,
          possibleCrossSystemEffect,
        })
      ),
      variants: routine?.variants,
    }).toStrictEqual({
      steps: [
        {
          step: "deals.read",
          hoursAfter: null,
          possibleCrossSystemEffect: false,
        },
        { step: "mail.send", hoursAfter: 1, possibleCrossSystemEffect: true },
      ],
      variants: [{ after: 0, system: "crm", step: "deals.update" }],
    });
  });

  it("mark a step as writing only when five of its people wrote at it, never by one person's write", async () => {
    const team = `team:${crypto.randomUUID()}`;
    // Five read a deal and draft a mail without changing anything; a sixth
    // drafts one mail that did change something, once.
    await peopleTake(team, 5, () => [
      { system: "crm", step: "deals.read", hour: 0 },
      { system: "mail", step: "mail.draft", hour: 1 },
    ]);
    await peopleTake(team, 1, () => [
      { system: "crm", step: "deals.read", hour: 0 },
      { system: "mail", step: "mail.draft", writes: true, hour: 1 },
    ]);
    const [routine] = await routinesOf(team);

    expect(
      routine?.steps.map(({ step, writes, possibleCrossSystemEffect }) => ({
        step,
        writes,
        possibleCrossSystemEffect,
      }))
    ).toStrictEqual([
      { step: "deals.read", writes: false, possibleCrossSystemEffect: false },
      { step: "mail.draft", writes: false, possibleCrossSystemEffect: false },
    ]);
  });

  it("fall at the next read once a person's erasure leaves four, and name no one", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const tags = await peopleTake(team, 5, () => dealThenMail(0));
    const before = await routinesOf(team);
    await erased([tags[0] ?? ""]);

    expect({
      shown: before.length,
      namesNoOne: tags.every((who) => !JSON.stringify(before).includes(who)),
      after: await routinesOf(team),
    }).toStrictEqual({ shown: 1, namesNoOne: true, after: [] });
  });
});
