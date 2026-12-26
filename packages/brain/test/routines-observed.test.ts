// Routines seen in activity (routines-observed.ts, GRA-1764), at the
// store's own boundary. A whole sequence needs five distinct teammates
// in the events that still stand: a deleted one is gone at the next read,
// a new one shows within the hour.
import { eventsKeptMs } from "@grasp-os/brain/contract";
import type { NewEvent, ObservedRoutine } from "@grasp-os/brain/contract";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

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
  item?: string;
  hour: number;
}

/** `who`'s steps in `team`, as events. */
const trail = (
  team: string,
  who: string,
  steps: readonly Taken[]
): NewEvent[] =>
  steps.map(({ system, step, writes = false, item = null, hour }) => ({
    key: crypto.randomUUID(),
    team,
    step,
    system,
    writes,
    item,
    who,
    at: new Date(base + hour * hourMs).toISOString(),
  }));

/** The routines the shared store answers for `team` now. */
const routinesOf = async (
  team: string,
  minPeople?: number
): Promise<ObservedRoutine[]> => {
  const routines = await shared().observedRoutines(
    minPeople === undefined ? undefined : { minPeople }
  );
  return routines.filter((each) => each.team === team);
};

/** A deal read in the CRM, then a mail written about it an hour later. */
const dealThenMail = (start: number, gap = 1): Taken[] => [
  { system: "crm", step: "deals.read", hour: start },
  { system: "mail", step: "mail.send", writes: true, hour: start + gap },
];

/**
 * Has the next read work the routines out anew, within the hour an answer
 * stands: a deleted event drops it, here one of a team of its own.
 */
const readAnew = async (): Promise<void> => {
  const team = `team:${crypto.randomUUID()}`;
  await shared().addEvents({
    keyId,
    events: trail(team, personTag(), dealThenMail(0)),
  });
  await shared().retireEventTeams([team]);
};

/** `people` new people of `team`, each taking `steps(person)`, seen by the next read. */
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
  await readAnew();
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

const crmStep = (step: string, hour: number) => ({
  system: "crm",
  step,
  hour,
});

const dealMailAndUpdate = (start: number, gap = 1) => [
  ...dealThenMail(start, gap),
  crmStep("deals.update", start + gap + 1),
];

describe("routines seen in activity", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("applies the requested minimum to paths, repeats and writes", async () => {
    const team = `team:${crypto.randomUUID()}`;
    await peopleTake(team, 2, () => [...dealThenMail(0), ...dealThenMail(10)]);
    await expect(routinesOf(team)).resolves.toStrictEqual([]);
    await expect(routinesOf(team, 2)).resolves.toMatchObject([
      { repeated: true, steps: [{ writes: false }, { writes: true }] },
    ]);
    await expect(routinesOf(team, 0)).rejects.toThrow("minPeople");
    await expect(routinesOf(team, 1.5)).rejects.toThrow("minPeople");
  });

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

  it("reports repetition only while five teammates complete the whole sequence in separate episodes", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const tags = await peopleTake(team, 5, (person) => [
      ...dealMailAndUpdate(0),
      ...dealMailAndUpdate(10, person === 0 ? 2 : 1),
      ...(person === 1 ? dealMailAndUpdate(20) : []),
    ]);
    // Another teammate repeats both pairs, but completes the path only once.
    await peopleTake(team, 1, () => [
      ...dealMailAndUpdate(0),
      ...dealThenMail(10),
      ...dealMailAndUpdate(20).slice(1),
    ]);
    const before = await routinesOf(team);
    await erased(tags.slice(0, 1));
    const after = await routinesOf(team);
    expect(stepsOf(before)).toStrictEqual([
      ["deals.read", "mail.send", "deals.update"],
    ]);
    expect(stepsOf(after)).toStrictEqual(stepsOf(before));
    expect([before, after]).toMatchObject([
      [{ repeated: true }],
      [{ repeated: false }],
    ]);
  });

  it("keep pairs taken by different groups of five separate, dropping only the pair left with four", async () => {
    const team = `team:${crypto.randomUUID()}`;
    await peopleTake(team, 5, () => dealThenMail(0));
    const others = await peopleTake(team, 5, () => [
      { system: "mail", step: "mail.send", writes: true, hour: 1 },
      { system: "crm", step: "deals.update", writes: true, hour: 3 },
    ]);
    const before = await routinesOf(team);
    await erased(others.slice(0, 1));
    expect({
      before: stepsOf(before),
      remaining: stepsOf(await routinesOf(team)),
    }).toStrictEqual({
      before: [
        ["mail.send", "deals.update"],
        ["deals.read", "mail.send"],
      ],
      remaining: [["deals.read", "mail.send"]],
    });
  });

  it("time and mark a full sequence only from people who completed it in one episode", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const update = { system: "crm", step: "deals.update", writes: true };
    const people = await peopleTake(team, 5, (person) => [
      { system: "crm", step: "deals.read", hour: 0 },
      { system: "mail", step: "mail.send", writes: person < 4, hour: person },
      { ...update, hour: person + 3 },
    ]);
    // Neither these short runs nor their writes belong to the full sequence.
    await peopleTake(team, 6, () => dealThenMail(0));
    await peopleTake(team, 6, () => [
      { system: "mail", step: "mail.send", writes: true, hour: 0 },
      { ...update, hour: 1 },
    ]);
    const full = await routinesOf(team);
    expect(
      full.map(({ steps }) =>
        steps.map(({ step, hoursAfter, writes }) => [step, hoursAfter, writes])
      )
    ).toStrictEqual([
      [
        ["deals.read", null, false],
        ["mail.send", 2, false],
        ["deals.update", 3, true],
      ],
    ]);
    await erased(people.slice(0, 1));
    expect(stepsOf(await routinesOf(team))).toStrictEqual([
      ["mail.send", "deals.update"],
      ["deals.read", "mail.send"],
    ]);
  });

  it("keep separate tasks apart even when the same five people take both steps", async () => {
    const team = `team:${crypto.randomUUID()}`;
    await peopleTake(team, 5, () => dealThenMail(0, 48));
    await peopleTake(team, 5, () => dealThenMail(0, 5));
    await expect(routinesOf(team)).resolves.toStrictEqual([]);
  });

  it("count a variant only from the start of the routine, even for the same people", async () => {
    const team = `team:${crypto.randomUUID()}`;
    await peopleTake(team, 5, () => [
      ...dealThenMail(0),
      { system: "crm", step: "deals.update", writes: true, hour: 2 },
      // The same people archive after sending on another day, without reading a deal.
      { system: "mail", step: "mail.send", writes: true, hour: 48 },
      { system: "mail", step: "mail.archive", writes: true, hour: 49 },
    ]);
    const routines = await routinesOf(team);
    expect(stepsOf(routines)).toStrictEqual([
      ["deals.read", "mail.send", "deals.update"],
      ["mail.send", "mail.archive"],
    ]);
    // Sending can lead to updating, but nobody read a deal, sent and archived.
    expect(routines.map(({ variants }) => variants)).toStrictEqual([
      [],
      [{ after: 0, system: "crm", step: "deals.update" }],
    ]);
  });

  it("ignore passive item changes between same-hour calls and on their own", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const changes = [
      { system: "files", step: "file.added", item: personTag(), hour: 0 },
      { system: "files", step: "file.changed", item: personTag(), hour: 0 },
    ];
    await peopleTake(team, 5, () => changes);
    await expect(routinesOf(team)).resolves.toStrictEqual([]);
    await peopleTake(team, 5, () => [
      { system: "tickets", step: "tickets.read", hour: 0 },
      ...changes,
      { system: "crm", step: "deals.read", hour: 0 },
    ]);
    expect(stepsOf(await routinesOf(team))).toStrictEqual([
      ["tickets.read", "deals.read"],
    ]);
  });

  it("keep writes on one item together and break on a different item", async () => {
    const team = `team:${crypto.randomUUID()}`;
    await peopleTake(team, 5, () => {
      const first = {
        system: "files",
        writes: true,
        hour: 0,
        item: personTag(),
      };
      return [
        { ...first, step: "file.create" },
        { ...first, step: "file.edit" },
        { system: "mail", step: "mail.send", writes: true, hour: 1 },
        { ...first, step: "file.move", hour: 2, item: personTag() },
      ];
    });
    expect(stepsOf(await routinesOf(team))).toStrictEqual([
      ["file.create", "file.edit", "mail.send"],
    ]);
  });

  it("collapses a repeated call into its last hour and keeps any write", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const page = { system: "crm", step: "page", hour: 1 };
    await peopleTake(team, 5, () => [page, page]);
    await expect(routinesOf(team)).resolves.toStrictEqual([]);

    await peopleTake(team, 5, () => [
      { system: "crm", step: "open", hour: 0 },
      { ...page, writes: true },
      { ...page, hour: 3 },
      { system: "crm", step: "finish", hour: 7 },
    ]);
    const routines = await routinesOf(team);
    expect(
      routines.map(({ steps }) =>
        steps.map(({ step, hoursAfter, writes }) => [step, hoursAfter, writes])
      )
    ).toStrictEqual([
      [
        ["open", null, false],
        ["page", 3, true],
        ["finish", 4, false],
      ],
    ]);
  });

  it("keeps insertion order through four steps in one hour", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const order = ["start", "check", "send", "archive"];
    await peopleTake(team, 5, () =>
      order.map((step) => ({ system: "crm", step, hour: 1 }))
    );
    expect(stepsOf(await routinesOf(team))).toStrictEqual([order]);
  });

  it("shows a common ending and its alternatives on one card", async () => {
    const team = `team:${crypto.randomUUID()}`;
    await peopleTake(team, 11, (person) => [
      ...dealThenMail(0),
      { system: "crm", step: person < 6 ? "close" : "update", hour: 2 },
    ]);
    const routines = await routinesOf(team);
    expect(stepsOf(routines)).toStrictEqual([
      ["deals.read", "mail.send", "close"],
    ]);
    expect(routines[0]?.variants).toStrictEqual([
      { after: 1, system: "crm", step: "update" },
    ]);
  });

  it("prioritizes starts shared by more teammates when the team reaches 32 routines", async () => {
    const team = `team:${crypto.randomUUID()}`;
    await peopleTake(team, 5, () =>
      Array.from({ length: 33 }, (_, index) => [
        { system: "aaa", step: `open.${index}`, hour: index * 6 },
        { system: "aaa", step: "finish", hour: index * 6 + 1 },
      ]).flat()
    );
    await peopleTake(team, 150, () => [
      { system: "zendesk", step: "tickets.read", hour: 0 },
      { system: "zendesk", step: "tickets.reply", writes: true, hour: 1 },
    ]);

    const paths = stepsOf(await routinesOf(team));
    expect(paths).toHaveLength(32);
    expect(paths[0]).toStrictEqual(["tickets.read", "tickets.reply"]);
  });

  it("bounds long paths, alternating calls and wide branches deterministically for a large team", async () => {
    const team = `team:${crypto.randomUUID()}`;
    // Each batch fits one add. Every group supports a different branch,
    // a long task, and many overlapping starts in a repeating task.
    for (let group = 0; group < 40; group += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one batch per group
      await peopleTake(team, 5, () => [
        ...Array.from({ length: 16 }, (_, index) =>
          crmStep(`first.${index}`, 0)
        ),
        ...Array.from({ length: 64 }, (_, index) =>
          crmStep(["a", "b", "a", "c"][index % 4] ?? "a", 8)
        ),
        crmStep("open", 16),
        crmStep(`pick.${group}`, 16),
        crmStep(`task.${group}`, 24),
        crmStep("finish", 24),
      ]);
    }
    const routines = await routinesOf(team);
    const paths = stepsOf(routines);
    expect(paths).toContainEqual(
      Array.from({ length: 12 }, (_, index) => `first.${index}`)
    );
    expect(paths).toContainEqual(["a", "b", "a", "c"]);
    // The looping task has many matches, all in one episode per person.
    expect(routines.find(({ steps }) => steps[0]?.step === "a")).toMatchObject({
      repeated: false,
    });
    expect(routines).toHaveLength(32);
    for (const { steps, variants } of routines) {
      expect(steps.length).toBeLessThanOrEqual(12);
      expect(variants.length).toBeLessThanOrEqual(3 * (steps.length - 1));
      for (const { step } of steps) {
        expect(
          steps.filter((other) => other.step === step).length
        ).toBeLessThanOrEqual(2);
      }
    }
    await expect(routinesOf(team)).resolves.toStrictEqual(routines);
  });

  it("omits a team that exceeds the step dictionary without affecting the next team", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const next = `${team}-next`;
    await peopleTake(team, 5, () => dealThenMail(0));
    await peopleTake(next, 5, () => dealThenMail(0));
    // 4,096 distinct kinds including the supported pair. Only one person
    // uses each extra tool, so none can contribute another routine.
    for (let first = 2; first < 4096; first += 500) {
      // oxlint-disable-next-line no-await-in-loop -- one add at a time
      await peopleTake(team, 1, () =>
        Array.from({ length: Math.min(500, 4096 - first) }, (_, index) =>
          crmStep(`tool.${first + index}`, 0)
        )
      );
    }
    expect(stepsOf(await routinesOf(team))).toStrictEqual([
      ["deals.read", "mail.send"],
    ]);
    await peopleTake(team, 1, () => [crmStep("extra", 0)]);
    const routines = await shared().observedRoutines();
    expect(
      routines
        .filter((each) => each.team === team || each.team === next)
        .map(({ team: group, steps }) => [group, steps.map(({ step }) => step)])
    ).toStrictEqual([[next, ["deals.read", "mail.send"]]]);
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
      alone: [["deals.read", "mail.send", "deals.read"]],
      both: [
        ["deals.read", "mail.send", "deals.read"],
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
    // Six read a deal and mail; one of them mails four hours later, ten
    // times, all in the past: pooled, their four would be the middle of
    // all fifteen gaps; as one person's, it is one of six.
    await peopleTake(team, 6, (person) =>
      person === 0
        ? Array.from({ length: 10 }, (_, at) => dealThenMail(at * 15, 4)).flat()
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

  it("answer as of the last read for an hour, then with what came since", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const team = `team:${crypto.randomUUID()}`;
    await readAnew();
    const first = await routinesOf(team);
    await shared().addEvents({
      keyId,
      events: Array.from({ length: 5 }, personTag).flatMap((who) =>
        trail(team, who, dealThenMail(0))
      ),
    });
    vi.advanceTimersByTime(hourMs - 1);
    const withinTheHour = await routinesOf(team);
    vi.advanceTimersByTime(1);

    expect({
      first,
      withinTheHour,
      after: stepsOf(await routinesOf(team)),
    }).toStrictEqual({
      first: [],
      withinTheHour: [],
      after: [["deals.read", "mail.send"]],
    });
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

  it("fall at the next read once their events expire", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: base + eventsKeptMs });
    const team = `team:${crypto.randomUUID()}`;
    await peopleTake(team, 5, () => dealThenMail(0));
    const before = await routinesOf(team);
    // Well within the hour an answer stands.
    vi.advanceTimersByTime(hourMs / 2);
    await shared().expireEvents();

    expect({
      shown: before.length,
      after: await routinesOf(team),
    }).toStrictEqual({ shown: 1, after: [] });
  });

  it("fall at the next read once the host's key changes", async () => {
    const team = `team:${crypto.randomUUID()}`;
    await peopleTake(team, 5, () => dealThenMail(0));
    const before = await routinesOf(team);
    await shared().addEvents({
      keyId: "b".repeat(64),
      events: trail(team, personTag(), dealThenMail(0)),
    });

    expect({
      shown: before.length,
      after: await routinesOf(team),
    }).toStrictEqual({ shown: 1, after: [] });
  });
});
