import type {
  InterviewFact,
  InterviewProgress,
  InterviewSaved,
} from "@grasp-os/shared/interview-links";
import type { Roster } from "@grasp-os/shared/onboarding";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { assignWork, mapOf } from "../src/onboarding/team-map.ts";
import {
  accountOf,
  answering,
  approveAgreed,
  aloneInTheStore,
  holdAlarm,
  interviewModels,
  modelOf,
  interviewOf,
  openedAs,
  participate,
  runHeldAlarm,
  signedInAs,
} from "./interview-link.ts";
import type { Device } from "./interview-link.ts";
import { captureMail } from "./mail-capture.ts";
import type { CapturedMail } from "./mail-capture.ts";
import type { ProviderReply } from "./model-provider.ts";
import { onboardingLog } from "./onboarding-log.ts";
import { unique } from "./sign-in.ts";

// A team's map (src/onboarding/team-map.ts and the store's drawing): once
// a lead agrees to their interview, the organization's model draws the
// team's pieces of work and who does which, and everyone in the team is
// asked about one. The model provider is the outside system, faked behind
// connect. The ways it can fail, tried here:
//
// - The team's links staying shut after the lead agreed, or opening before.
// - Something the lead agreed to while the map was drawn going undrawn.
// - A drawing that keeps failing holding the team up for good.
// - A lead who never talks holding their team up for good.
// - A lead who shared nothing with the team holding it up for days, for a
//   map nothing can be drawn from.

const dayMs = 24 * 60 * 60 * 1000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** A team led by Lea, with Max and Mia, in a fresh onboarding running from `start`. */
const team = async (start: string) => {
  // These tests release links and draw by hand, so the store's own alarm
  // is held from the start: on a slow run it drew a map between a test's
  // steps. And what earlier tests left due is out of the way.
  await aloneInTheStore();
  const store = onboardingStore(env);
  const id = unique();
  const ids = {
    team: `ops-${id}`,
    lea: `lea-${id}`,
    max: `max-${id}`,
    mia: `mia-${id}`,
  };
  const person = (key: "lea" | "max" | "mia", name: string, title: string) => ({
    id: ids[key],
    name,
    team: ids.team,
    email: `${ids[key]}@acme.test`,
    title,
    away: false,
  });
  const roster: Roster = {
    teams: [{ id: ids.team, name: "Ops", lead: ids.lea, does: "", off: false }],
    people: [
      person("lea", "Lea Lind", "Team lead"),
      person("max", "Max Mol", "Agent"),
      person("mia", "Mia Moor", "Agent"),
    ],
  };
  const by = { type: "system" } as const;
  await store.setPaused(false, by);
  await store.saveRoster(roster, by);
  await store.savePlan({ start, days: 14 }, by);
  await store.setAgreements(
    { processing: true, assessment: true, council: "none" },
    by
  );
  return ids;
};

/** Someone's interview opened signed in as them: the session. */
const openLink = async (person: string): Promise<Device> => {
  const { link: opened } = await openedAs(
    await signedInAs(`${person}@acme.test`)
  );
  return opened;
};

const agreed = (id: string, record: string): InterviewFact => ({
  id,
  tag: "work",
  text: record,
  record,
  agreed: true,
  share: "team",
});

/** Saves the lead's interview as agreed to, with `facts`; returns the new version. */
const agree = async (
  link: Device,
  version: number,
  facts: InterviewFact[]
): Promise<number> => {
  const progress: InterviewProgress = {
    person: "completed",
    told: true,
    mode: "type",
    lines: [{ from: "stephen", text: "What does your team do?" }],
    facts,
    phase: "readback",
    wants: "end",
    startedAt: Date.now(),
    confirmed: facts.length,
    adding: false,
    addedAt: 0,
  };
  // They take part before anything they say is kept, as their page has them.
  await participate(link);
  const saved: InterviewSaved = await interviewOf(link).save({
    version,
    progress,
  });
  await approveAgreed(link, facts);
  return saved.version;
};

/** What the model answers: a map with tickets (Max and Mia) and the rota (Lea). */
const mapReply = (
  ids: { lea: string; max: string; mia: string },
  more: Partial<Extract<ProviderReply, { text: string }>> = {}
): ProviderReply => ({
  text: JSON.stringify({
    does: "Answers customers' questions",
    works: [
      {
        name: "Handling new tickets",
        local: "Nieuwe tickets afhandelen",
        one: "ticket",
        many: "tickets",
        doers: [ids.max, ids.mia, "someone-else"],
        share: 0.7,
      },
      {
        name: "planning the rota",
        local: "het rooster plannen",
        one: "rota",
        many: "rotas",
        doers: [ids.lea],
        share: 0.3,
      },
    ],
  }),
  inputTokens: 2000,
  outputTokens: 300,
  ...more,
});

/** Whose links went out just now, whether the lead is due, and the team's pieces of work. */
const stateOf = async (ids: { team: string; lea: string }) => {
  const store = onboardingStore(env);
  const opened = await store.releaseDue();
  const due = await store.drawsDue();
  const works = await store.teamWorks(ids.team);
  return {
    opened,
    due: due.includes(ids.lea),
    ids: works.map(({ id }) => id),
  };
};

/**
 * Runs the store's alarm as its timer would (`runHeldAlarm`), then holds it
 * again, so nothing more happens unless the test makes it.
 */
const alarmGoesOff = async (): Promise<boolean> => {
  try {
    return await runHeldAlarm();
  } finally {
    await holdAlarm();
  }
};

/** Who of `people` got an email with their link. */
const mailedOf = (mail: CapturedMail, people: readonly string[]) =>
  people.filter((id) => mail.sent.some(({ to }) => to === `${id}@acme.test`));

/** Why the rest of `team` waits for its lead, as the campaign says it. */
const heldOf = (
  campaign: Awaited<ReturnType<ReturnType<typeof onboardingStore>["campaign"]>>,
  teamId: string
) => campaign?.teams.find(({ id }) => id === teamId)?.held;

/** What the store noted of `lead`'s team's map, oldest first. */
const mapLogOf = async (lead: string) => {
  const entries = await onboardingLog("map", onboardingStore(env));
  return entries
    .filter(({ about }) => about === lead)
    .toReversed()
    .map(({ what }) => what);
};

/**
 * A lead who completes their interview with `facts`, none shared with the team, in a fresh
 * onboarding, and then the store's alarm: what it noted of the map and drew, who of the rest
 * got their link mailed (by key), and why the rest waits now.
 */
const completedSharingNothing = async (facts: InterviewFact[]) => {
  const store = onboardingStore(env);
  const ids = await team(isoDay(Date.now() - dayMs));
  const mail = await captureMail(store);
  await store.releaseDue();
  const lea = await openLink(ids.lea);
  await agree(lea, 0, facts);
  // No model answers: nothing is drawn for this team.
  const { result: ran } = await answering([], alarmGoesOff);
  return {
    ran,
    log: await mapLogOf(ids.lea),
    works: await store.teamWorks(ids.team),
    mailed: mailedOf(mail, [ids.max, ids.mia]).map((id) =>
      id === ids.max ? "max" : "mia"
    ),
    held: heldOf(await store.campaign(), ids.team),
  };
};

const refused: ProviderReply = {
  status: 400,
  errorType: "invalid_request_error",
};

describe("a team's map", { timeout: 60_000 }, () => {
  it("is drawn once the lead agrees, by the organization's model, and opens the team's links with their work", async () => {
    const store = onboardingStore(env);
    const ids = await team(isoDay(Date.now() - dayMs));
    const first = await store.releaseDue();
    const lea = await openLink(ids.lea);
    await agree(lea, 0, [
      agreed("f1", "Max and Mia handle new tickets."),
      agreed("f2", "Lea plans the rota."),
    ]);
    const { requests, result: drew } = await answering(
      [mapReply(ids)],
      async () => {
        const item = await store.drawNext();
        return item;
      }
    );
    const opened = await store.releaseDue();
    const max = await openLink(ids.max);
    await participate(max);
    const context = await store.turnContext(await accountOf(max));
    const usage = await store.usage();
    const works = await store.teamWorks(ids.team);
    const due = await store.drawsDue();
    expect({
      first,
      drew,
      models: requests.map(modelOf),
      opened,
      works: works.map(({ name, local, doers, share, asked }) => ({
        name,
        local,
        doers,
        share,
        asked,
      })),
      work: context.ok ? context.value.work : null,
      due: due.includes(ids.lea),
      drawing: usage.some(
        ({ purpose, model }) =>
          // Drawn by the organization's model, never the interview's.
          purpose === "drawing" && model === interviewModels[0]
      ),
    }).toStrictEqual({
      first: [ids.lea],
      drew: `team:${ids.team}`,
      models: ["claude-sonnet-4-5"],
      opened: [ids.max, ids.mia],
      works: [
        {
          name: "handling new tickets",
          local: "nieuwe tickets afhandelen",
          doers: [ids.max, ids.mia],
          share: 0.7,
          asked: [ids.max, ids.mia],
        },
        {
          name: "planning the rota",
          local: "het rooster plannen",
          doers: [ids.lea],
          share: 0.3,
          asked: [],
        },
      ],
      work: "nieuwe tickets afhandelen",
      due: false,
      drawing: true,
    });
  });

  it("is drawn by the store's alarm once the lead approves, which mails the rest of the team their links", async () => {
    const store = onboardingStore(env);
    const ids = await team(isoDay(Date.now() - dayMs));
    const mail = await captureMail(store);
    await store.releaseDue();
    const lea = await openLink(ids.lea);
    await agree(lea, 0, [
      agreed("f1", "Max and Mia handle new tickets."),
      agreed("f2", "Lea plans the rota."),
    ]);
    // Approved, and not drawn yet: the rest of the team waits for the map.
    const before = await store.releaseDue();
    const { result: ran } = await answering([mapReply(ids)], alarmGoesOff);
    const works = await store.teamWorks(ids.team);
    expect({
      before,
      ran,
      log: await mapLogOf(ids.lea),
      works: works.map(({ name, asked }) => ({ name, asked })),
      mailed: mailedOf(mail, [ids.max, ids.mia]),
      after: await store.releaseDue(),
    }).toStrictEqual({
      before: [],
      ran: true,
      log: ["map.drawn"],
      works: [
        { name: "handling new tickets", asked: [ids.max, ids.mia] },
        { name: "planning the rota", asked: [] },
      ],
      mailed: [ids.max, ids.mia],
      after: [],
    });
  });

  it("isn't waited for when the lead completes their interview sharing nothing with the team, saying nothing or only what is counted anonymously: the alarm mails the rest their links", async () => {
    // Only counted anonymously: nothing of it reaches the team's map.
    const { share: _share, ...anonymous } = agreed(
      "f1",
      "Lea would like fewer meetings."
    );
    const outcomes = [];
    for (const facts of [[], [{ ...anonymous, tag: "wish" as const }]]) {
      // oxlint-disable-next-line no-await-in-loop -- one onboarding after the other, in the one store
      outcomes.push(await completedSharingNothing(facts));
    }
    const expected = {
      ran: true,
      log: ["map.nothing_to_draw"],
      works: [],
      mailed: ["max", "mia"],
      held: null,
    };
    expect(outcomes).toStrictEqual([expected, expected]);
  });

  it("isn't waited for once a lead who completed their interview withdraws before the map is drawn: the alarm mails the rest their links", async () => {
    const store = onboardingStore(env);
    const ids = await team(isoDay(Date.now() - dayMs));
    const mail = await captureMail(store);
    await store.releaseDue();
    const lea = await openLink(ids.lea);
    await agree(lea, 0, [agreed("f1", "Max and Mia handle new tickets.")]);
    await interviewOf(lea).withdraw();
    // No model answers: nothing of Lea's is drawn.
    const { result: ran } = await answering([], alarmGoesOff);
    expect({
      ran,
      log: await mapLogOf(ids.lea),
      works: await store.teamWorks(ids.team),
      mailed: mailedOf(mail, [ids.max, ids.mia]),
    }).toStrictEqual({
      ran: true,
      log: ["map.nothing_to_draw"],
      works: [],
      mailed: [ids.max, ids.mia],
    });
  });

  it("is drawn again when the lead agreed to more while it was drawn, keeping its pieces and who was asked", async () => {
    const store = onboardingStore(env);
    const ids = await team(isoDay(Date.now() - dayMs));
    await store.releaseDue();
    const lea = await openLink(ids.lea);
    const facts = [agreed("f1", "Max and Mia handle new tickets.")];
    const version = await agree(lea, 0, facts);
    const { promise: until, resolve: release } = Promise.withResolvers();
    const { result } = await answering(
      [
        mapReply(ids, {
          pause: {
            at: 10,
            until,
            reached: () => {
              // The lead adds something and agrees, while the map is drawn.
              void (async () => {
                await agree(lea, version, [
                  ...facts,
                  agreed("f2", "Lea plans the rota."),
                ]);
                release(null);
              })();
            },
          },
        }),
        mapReply(ids),
      ],
      async () => {
        await store.drawNext();
        const between = await stateOf(ids);
        await store.drawNext();
        const after = await stateOf(ids);
        return { between, ...after };
      }
    );
    expect({
      before: {
        opened: result.between.opened,
        due: result.between.due,
        works: result.between.ids.length,
      },
      after: { opened: result.opened, due: result.due },
      kept: result.ids,
    }).toStrictEqual({
      before: { opened: [], due: true, works: 2 },
      after: { opened: [ids.max, ids.mia], due: false },
      kept: result.between.ids,
    });
  });

  it("is tried again after a minute, five and thirty, then opens the team and keeps trying every six hours, and draws it once it can", async () => {
    const store = onboardingStore(env);
    const ids = await team(isoDay(Date.now() - dayMs));
    await store.releaseDue();
    const lea = await openLink(ids.lea);
    await agree(lea, 0, [agreed("f1", "Max and Mia handle new tickets.")]);
    const now = Date.now();
    const minute = 60_000;
    const hour = 60 * minute;
    const { requests, result } = await answering(
      [refused, refused, refused, refused],
      async () => [
        await store.drawNext(now),
        // Not yet: it waits a minute.
        await store.drawNext(now + minute / 2),
        await store.drawNext(now + minute + 1),
        await store.drawNext(now + 7 * minute),
        await store.drawNext(now + 38 * minute),
        // Opened, and not tried again until six hours on.
        await store.drawNext(now + 2 * hour),
      ]
    );
    const opened = await store.releaseDue();
    const due = await store.drawsDue();
    const entries = await onboardingLog("map", store);
    const log = entries.filter(({ about }) => about === ids.lea).toReversed();
    expect({
      result,
      calls: requests.length,
      opened,
      log: log.map(({ what }) => what),
      due: due.includes(ids.lea),
    }).toStrictEqual({
      result: [
        `team:${ids.team}`,
        null,
        `team:${ids.team}`,
        `team:${ids.team}`,
        `team:${ids.team}`,
        null,
      ],
      calls: 4,
      opened: [ids.max, ids.mia],
      log: [
        "map.failed",
        "map.links_opened",
        "map.failed",
        "map.failed",
        "map.failed",
      ],
      // Still to draw: it is tried again later.
      due: true,
    });
    // Six hours on it can be drawn: the team has its map after all.
    const later = await answering([mapReply(ids)], async () => {
      const drew = await store.drawNext(now + 38 * minute + 6 * hour + 1);
      const still = await store.drawsDue();
      return [drew, still.includes(ids.lea)];
    });
    expect(later.result).toStrictEqual([`team:${ids.team}`, false]);
  });

  it("opens a team whose lead never talks on the fourth working day", async () => {
    const store = onboardingStore(env);
    // A Monday in the future, so the moments are the test's own.
    const ids = await team("2030-01-07");
    expect({
      monday: await store.releaseDue("2030-01-07T12:00:00.000Z"),
      wednesday: await store.releaseDue("2030-01-09T12:00:00.000Z"),
      thursday: await store.releaseDue("2030-01-10T12:00:00.000Z"),
    }).toStrictEqual({
      monday: [ids.lea],
      wednesday: [],
      thursday: [ids.max, ids.mia],
    });
  });

  it("tells the admin why the rest of the team waits, and the day their links go by themselves, while they wait", async () => {
    const store = onboardingStore(env);
    const ids = await team("2030-01-07");
    const by = { type: "system" } as const;
    await store.releaseDue("2030-01-07T12:00:00.000Z");
    const heldOn = async (at: string) =>
      heldOf(await store.campaign(at), ids.team);
    const forLead = await heldOn("2030-01-08T09:00:00.000Z");
    await store.noteInterview({
      person: ids.lea,
      kind: "lead",
      startedAt: "2030-01-08T09:00:00.000Z",
      completedAt: "2030-01-08T10:00:00.000Z",
    });
    const forMap = await heldOn("2030-01-08T11:00:00.000Z");
    await store.setPaused(true, by);
    const paused = await heldOn("2030-01-08T11:00:00.000Z");
    await store.setPaused(false, by);
    expect({
      forLead,
      forMap,
      paused,
      thursday: await heldOn("2030-01-10T12:00:00.000Z"),
    }).toStrictEqual({
      forLead: { why: "lead", until: "2030-01-10" },
      forMap: { why: "map", until: "2030-01-10" },
      paused: { why: "stopped" },
      thursday: null,
    });
  });

  it("sends a team's links when the admin asks, without waiting for its lead, and refuses a team that isn't there", async () => {
    const store = onboardingStore(env);
    const ids = await team("2030-01-07");
    const admin = { type: "person", userId: "admin" } as const;
    const monday = await store.releaseDue("2030-01-07T12:00:00.000Z");
    const opened = await store.openTeamLinks(
      ids.team,
      admin,
      "2030-01-08T09:00:00.000Z"
    );
    const again = await store.openTeamLinks(
      ids.team,
      admin,
      "2030-01-08T09:05:00.000Z"
    );
    const nobody = await store.openTeamLinks(
      "no-such-team",
      admin,
      "2030-01-08T09:05:00.000Z"
    );
    expect({ monday, opened, again, nobody }).toStrictEqual({
      monday: [ids.lea],
      opened: [ids.max, ids.mia],
      again: [],
      nobody: "no_team",
    });
  });
});

/** Someone in a team, by id, with their job. */
const person = (id: string, title = "") => ({ id, name: id, title });

describe("who is asked about which piece of work", () => {
  it("asks whoever the lead named about their work, and nobody about work nothing ties them to", () => {
    const assigned = assignWork(
      [person("a"), person("b"), person("c"), person("d")],
      [
        { id: "tickets", doers: ["a"], share: 0.6 },
        { id: "rota", doers: [], share: 0.4 },
      ]
    );
    // Those the lead didn't name, with no job like anyone's named: asked what they do instead.
    expect(Object.fromEntries(assigned)).toStrictEqual({
      a: "tickets",
      b: null,
      c: null,
      d: null,
    });
  });

  it("asks someone the lead didn't name about the work of people with their job", () => {
    const everyone = [person("a", "Agent"), person("b", "Agent")];
    const assigned = assignWork(
      [person("b", "Agent")],
      [
        { id: "tickets", doers: ["a"], share: 0.2 },
        { id: "rota", doers: [], share: 0.8 },
      ],
      everyone
    );
    expect(assigned.get("b")).toBe("tickets");
  });

  it("asks nobody about anything when the map has no work", () => {
    expect(assignWork([person("a")], []).get("a")).toBeNull();
  });
});

describe("the map as drawn", () => {
  it("keeps only people on the list, names in lower case, and shares that add up to one", () => {
    const map = mapOf(
      {
        does: "  Answers   customers ",
        works: [
          {
            name: "Handling Tickets",
            local: "",
            one: "",
            many: "",
            doers: ["a", "x"],
            share: 3,
          },
          { name: "  ", local: "x", one: "x", many: "x", doers: [], share: 1 },
          {
            name: "rota",
            local: "rooster",
            one: "rota",
            many: "rotas",
            doers: [],
            share: 1,
          },
        ],
      },
      [{ id: "a" }]
    );
    expect(map).toStrictEqual({
      does: "Answers customers",
      works: [
        {
          name: "handling tickets",
          local: "handling tickets",
          one: "item",
          many: "items",
          doers: ["a"],
          share: 0.5,
        },
        {
          name: "rota",
          local: "rooster",
          one: "rota",
          many: "rotas",
          doers: [],
          share: 0.5,
        },
      ],
    });
  });
});
