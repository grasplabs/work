import type { RosterInput } from "@grasp-os/shared/onboarding";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { codeOf } from "./app-files.ts";
import { mockIdp } from "./idp.ts";
import { answering, eachAloneInTheStore, holdAlarm } from "./interview-link.ts";
import { teamsMade } from "./members-teams.ts";
import { arrangementCalls, arrangementReplies } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import {
  auditedDuring,
  openRpc,
  signedIn,
  signedInApi,
  staffPerson,
  unique,
} from "./sign-in.ts";

// The company's own groups of teams, the brain's regions (core's
// brain/team-groups.ts), which Grasp arranges by itself (GRA-1993). What
// can go wrong, tried here: a change kept without its audit event, or an
// earlier set lost to it; a placed team moved; more regions than the
// map's four lobes; the model given more than the teams' names, or
// trusted when it invents a team; the staff list's save held up or
// failed by the model, or a read asking it; a failure that is never tried
// again, or tried forever; a save by anyone but an admin, one unaudited,
// unbounded or naming a team it may not, and either writer overwriting
// what the other kept since it read.

const idp = mockIdp();

/** A staff list with three teams, under ids no other test uses. */
const rosterOf = (tag: string): RosterInput => ({
  teams: [
    { id: `finance-${tag}`, name: "Finance", lead: null },
    { id: `sales-${tag}`, name: "Sales", lead: null },
    { id: `support-${tag}`, name: "Support", lead: null },
  ],
  people: [
    {
      id: `ann-${tag}`,
      name: "Ann Example",
      team: `finance-${tag}`,
      title: "Accountant",
    },
  ],
});

/** A staff list with a team for each of `names`, under ids no other test uses. */
const sixTeams = (tag: string, names: readonly string[]): RosterInput => ({
  teams: names.map((name) => ({
    id: `${name.toLowerCase()}-${tag}`,
    name,
    lead: null,
  })),
  people: [
    {
      id: `ann-${tag}`,
      name: "Ann Example",
      team: `finance-${tag}`,
      title: "Accountant",
    },
  ],
});

/** The model's arrangement `answer`, as JSON. */
const arranging = (answer: unknown): ProviderReply => ({
  text: JSON.stringify(answer),
  inputTokens: 40,
  outputTokens: 20,
});

/** A minute, the first wait before arranging is tried again. */
const minute = 60_000;

/** A reply to the arrangement, or a call made as its request comes (model-provider.ts). */
type Arranging = ProviderReply | (() => Promise<ProviderReply>);

/** No answer: refused, as a provider that failed. */
const refused: ProviderReply = {
  status: 500,
  body: { error: "Refused by the test" },
};

/**
 * What `run` returns while the organization's provider answers Grasp's
 * arrangements with `replies` (`arrangementReplies`, apart from any other
 * call's script; then arranging nothing), and what each arrangement sent
 * the model meanwhile.
 */
const arrangingWith = async <T>(
  replies: Arranging[],
  run: () => Promise<T>
) => {
  arrangementReplies.length = 0;
  arrangementReplies.push(...replies);
  const from = arrangementCalls.length;
  try {
    const { result } = await answering([], run);
    return { result, requests: arrangementCalls.slice(from) };
  } finally {
    arrangementReplies.length = 0;
  }
};

/**
 * `save` (of the staff list), with no alarm set before it, and then the
 * onboarding store's own alarm, as the save set it, while the model
 * answers `replies`; then the alarm is held again. Whether the save set
 * it, and the requests the model got.
 */
const alarmed = async (replies: Arranging[], save: () => Promise<unknown>) => {
  const store = onboardingStore(env);
  await runInDurableObject(store, async (instance, state) => {
    await state.storage.deleteAlarm();
    // The fixture holds the alarm with a spy on it: taken off, so the
    // store's own alarm runs.
    vi.spyOn(instance, "alarm").mockRestore();
  });
  try {
    const { requests, result } = await arrangingWith(replies, async () => {
      await save();
      return await runDurableObjectAlarm(store);
    });
    return { ran: result, requests };
  } finally {
    await holdAlarm();
  }
};

/** Arranging the Brain's teams as the store notes it owed, or null. */
const regionsRow = async () =>
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    const [row] = state.storage.sql
      .exec<{ tries: number; after: string }>(
        "SELECT tries, after FROM draw_failures WHERE item = 'regions'"
      )
      .toArray();
    return row ?? null;
  });

/** The ids of a set of groups as `brain_team_group_saves` keeps it. */
const groupIds = (stored: string | undefined): string[] =>
  z
    .array(z.object({ id: z.string() }))
    .parse(JSON.parse(stored ?? "[]"))
    .map((group) => group.id);

describe("the company's groups of teams", { timeout: 120_000 }, () => {
  eachAloneInTheStore();

  it("are arranged by Grasp, from the onboarding's alarm after the staff list is saved, into at most four regions that count at once, audited once without a name", async () => {
    const admin = await signedInApi(idp, "admin");
    const tag = unique();
    const names = ["Finance", "Sales", "Support", "Legal", "People", "Data"];
    const roster = sixTeams(tag, names);
    const id = (name: string) => `${name.toLowerCase()}-${tag}`;
    // The model makes a region of every team, and invents one.
    const answer = {
      groups: [
        ...names.map((name) => ({ name: `${name} dept`, teamIds: [id(name)] })),
        { name: "Ghosts", teamIds: [`ghost-${tag}`] },
      ],
    };

    // Three regions Grasp made of a staff list before, whose teams are all
    // gone: they take none of the map's four lobes.
    const old = unique();
    await alarmed(
      [
        arranging({
          groups: ["finance", "sales", "support"].map((team, index) => ({
            name: `Gone ${index} ${tag}`,
            teamIds: [`${team}-${old}`],
          })),
        }),
      ],
      async () =>
        await admin.api.onboarding.saveRoster(await teamsMade(rosterOf(old)))
    );
    const { teamGroups: gone } = await admin.api.brain.read();
    let ran = false;
    let requests: readonly unknown[] = [];
    const events = await auditedDuring(async () => {
      ({ ran, requests } = await alarmed(
        [arranging(answer)],
        async () =>
          await admin.api.onboarding.saveRoster(await teamsMade(roster))
      ));
    });
    const { teamGroups } = await admin.api.brain.read();
    const sent = JSON.stringify(requests);
    const arranged = events.filter(
      ({ action }) => action === "brain.team_groups.arranged"
    );
    // The set kept whole, before and after, by the save the event names.
    const kept = await env.DB.prepare(
      "SELECT before, after FROM brain_team_group_saves WHERE id = ?"
    )
      .bind(arranged[0]?.detail?.save ?? "")
      .first<{ before: string; after: string }>();

    expect({
      ran,
      asked: requests.length,
      sentNames: names.every((name) => sent.includes(name)),
      // Nothing about the teams but their names: not who is in them.
      sentPeople: sent.includes("Ann Example"),
      regions: teamGroups.map(({ name, teamIds }) => ({ name, teamIds })),
      audited: arranged.map(({ actor, provenance, detail }) => ({
        actor: actor.type,
        provenance,
        detail: { ...detail, save: typeof detail?.save },
      })),
      namesAudited: names.some((name) =>
        JSON.stringify(arranged).includes(name)
      ),
      kept: { before: groupIds(kept?.before), after: groupIds(kept?.after) },
    }).toStrictEqual({
      ran: true,
      asked: 1,
      sentNames: true,
      sentPeople: false,
      regions: names.slice(0, 4).map((name) => ({
        name: `${name} dept`,
        teamIds: [id(name)],
      })),
      audited: [
        {
          actor: "system",
          provenance: [...gone, ...teamGroups].map((group) => group.id),
          detail: { arranged: 4, groups: 7, before: 3, save: "string" },
        },
      ],
      namesAudited: false,
      kept: {
        before: gone.map((group) => group.id),
        after: [...gone, ...teamGroups].map((group) => group.id),
      },
    });
  });

  it("never move a team once placed, and join a region by its name", async () => {
    const admin = await signedInApi(idp, "admin");
    const tag = unique();
    const finance = `finance-${tag}`;
    const sales = `sales-${tag}`;
    const support = `support-${tag}`;
    // Grasp places Finance alone first; Sales and Support wait.
    await alarmed(
      [arranging({ groups: [{ name: "Money matters", teamIds: [finance] }] })],
      async () =>
        await admin.api.onboarding.saveRoster(await teamsMade(rosterOf(tag)))
    );

    // The model would move Finance out, and puts Sales in Finance's region.
    const { requests } = await alarmed(
      [
        arranging({
          groups: [
            { name: "money MATTERS", teamIds: [sales] },
            { name: "Customers", teamIds: [support, finance] },
          ],
        }),
      ],
      async () =>
        await admin.api.onboarding.saveRoster(await teamsMade(rosterOf(tag)))
    );
    const { teamGroups } = await admin.api.brain.read();

    expect({
      asked: requests.length,
      regions: teamGroups.map(({ id, name, teamIds }) => ({
        id,
        name,
        teamIds,
      })),
    }).toStrictEqual({
      asked: 1,
      regions: [
        {
          id: "group-money-matters",
          name: "Money matters",
          teamIds: [finance, sales],
        },
        { id: "group-customers", name: "Customers", teamIds: [support] },
      ],
    });
  });

  it("leave the teams in no region when no model answers, and are tried again after a minute, five and thirty, then given up until the staff list is saved again", async () => {
    const admin = await signedInApi(idp, "admin");
    const tag = unique();
    const store = onboardingStore(env);
    const failed = await alarmed(
      [refused],
      async () =>
        await admin.api.onboarding.saveRoster(await teamsMade(rosterOf(tag)))
    );
    const afterFailure = await admin.api.brain.read();
    const owed = await regionsRow();
    const alarmAt = await runInDurableObject(
      store,
      async (_instance, state) => await state.storage.getAlarm()
    );
    const start = Date.now();
    // Not before its minute; then again after five minutes and thirty.
    const tooSoon = await arrangingWith(
      [],
      async () => await store.arrangeNext(start + 1000)
    );
    const tries = await arrangingWith([refused, refused, refused], async () => [
      await store.arrangeNext(start + minute + 1000),
      await store.arrangeNext(start + 7 * minute),
      await store.arrangeNext(start + 40 * minute),
    ]);
    const givenUp = {
      row: await regionsRow(),
      later: await store.arrangeNext(start + 24 * 60 * minute),
    };
    // A new save owes it again, and the model answers now.
    await alarmed(
      [
        arranging({
          groups: [
            {
              name: "Everyone",
              teamIds: ["finance", "sales", "support"].map(
                (name) => `${name}-${tag}`
              ),
            },
          ],
        }),
      ],
      async () =>
        await admin.api.onboarding.saveRoster(await teamsMade(rosterOf(tag)))
    );
    const { teamGroups } = await admin.api.brain.read();

    expect({
      failedCalls: failed.requests.length,
      placed: afterFailure.teamGroups.flatMap(({ teamIds }) =>
        teamIds.filter((teamId) => teamId.endsWith(tag))
      ),
      owed: owed?.tries,
      retryInAMinute:
        owed !== null &&
        Math.abs(Date.parse(owed.after) - start - minute) < 30_000,
      alarmByThen:
        alarmAt !== null &&
        owed !== null &&
        alarmAt <= Date.parse(owed.after) + 1000,
      tooSoon: { asked: tooSoon.result, calls: tooSoon.requests.length },
      tries: { asked: tries.result, calls: tries.requests.length },
      givenUp,
      arranged: teamGroups
        .filter(({ name }) => name === "Everyone")
        .map(({ teamIds }) => teamIds.length),
    }).toStrictEqual({
      failedCalls: 1,
      placed: [],
      owed: 1,
      retryInAMinute: true,
      alarmByThen: true,
      tooSoon: { asked: false, calls: 0 },
      tries: { asked: [true, true, true], calls: 3 },
      givenUp: { row: null, later: false },
      arranged: [3],
    });
  });

  it("keep what the model answers while the staff list is saved again, and are owed again by that save", async () => {
    const admin = await signedInApi(idp, "admin");
    const tag = unique();
    const finance = `finance-${tag}`;
    const sales = `sales-${tag}`;
    const support = `support-${tag}`;
    await admin.api.onboarding.saveRoster(await teamsMade(rosterOf(tag)));
    const store = onboardingStore(env);

    const { requests } = await arrangingWith(
      [
        async () => {
          // While the model answers, the admin saves the staff list again.
          await admin.api.onboarding.saveRoster(await teamsMade(rosterOf(tag)));
          return arranging({
            groups: [
              { name: `Everyone ${tag}`, teamIds: [finance, sales, support] },
            ],
          });
        },
      ],
      async () => await store.arrangeNext()
    );
    const { teamGroups } = await admin.api.brain.read();
    const owed = await regionsRow();

    expect({
      asked: requests.length,
      regions: teamGroups.map(({ id, teamIds }) => ({ id, teamIds })),
      owed: owed?.tries,
    }).toStrictEqual({
      asked: 1,
      regions: [
        { id: `group-everyone-${tag}`, teamIds: [finance, sales, support] },
      ],
      owed: 0,
    });
  });

  it("are never arranged in a request: saving the staff list and reading the brain ask no model", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const tag = unique();

    const { requests, result } = await arrangingWith([], async () => {
      await admin.api.onboarding.saveRoster(await teamsMade(rosterOf(tag)));
      return [await admin.api.brain.read(), await member.api.brain.read()];
    });
    const owed = await regionsRow();

    expect({
      asked: requests.length,
      placed: result.flatMap(({ teamGroups }) =>
        teamGroups.flatMap(({ teamIds }) =>
          teamIds.filter((teamId) => teamId.endsWith(tag))
        )
      ),
      owed: owed?.tries,
    }).toStrictEqual({ asked: 0, placed: [], owed: 0 });
  });

  it("are saved by an admin or Grasp staff let in, never a member or a builder, whole, in place of the set they read, each save audited once with counts", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const builder = await signedInApi(idp, "builder");
    onTestFinished(async () => {
      await env.DB.prepare(
        "DELETE FROM org_settings WHERE kind = 'staff_access'"
      ).run();
    });
    await admin.api.orgSettings.updateStaffAccess({ on: true });
    const { core } = await openRpc(
      await signedIn(idp, "grasp-staff", staffPerson())
    );
    const staff = core.authenticate();
    const tag = unique();
    const finance = `finance-${tag}`;
    const sales = `sales-${tag}`;
    const support = `support-${tag}`;
    await admin.api.onboarding.saveRoster(await teamsMade(rosterOf(tag)));
    const read = await admin.api.brain.read();
    // An unknown team, and Finance named twice: each team in one space at most.
    const wanted = [
      { name: `Money ${tag}`, teamIds: [finance, `ghost-${tag}`] },
      { name: `Front ${tag}`, teamIds: [sales, finance, support] },
      { name: `Empty ${tag}`, teamIds: [] },
    ];
    const refusals = {
      member: await codeOf(
        member.api.brain.saveTeamGroups(read.teamGroupsRevision, wanted)
      ),
      builder: await codeOf(
        builder.api.brain.saveTeamGroups(read.teamGroupsRevision, wanted)
      ),
      tooMany: await codeOf(
        admin.api.brain.saveTeamGroups(
          read.teamGroupsRevision,
          Array.from({ length: 21 }, (_, index) => ({
            name: `Space ${index}`,
            teamIds: [],
          }))
        )
      ),
      tooLong: await codeOf(
        admin.api.brain.saveTeamGroups(read.teamGroupsRevision, [
          { name: "x".repeat(81), teamIds: [] },
        ])
      ),
    };
    const unchanged = await admin.api.brain.read();
    const events = await auditedDuring(async () => {
      await admin.api.brain.saveTeamGroups(read.teamGroupsRevision, wanted);
    });
    const saved = await admin.api.brain.read();
    // Staff, let in, save over the admin's set, audited as staff.
    const staffEvents = await auditedDuring(async () => {
      await staff.brain.saveTeamGroups(saved.teamGroupsRevision, [
        ...saved.teamGroups.map(({ id, name, teamIds }) => ({
          id,
          name,
          teamIds,
        })),
        { name: `Staff ${tag}`, teamIds: [] },
      ]);
    });
    const ours = (groups: typeof saved.teamGroups) =>
      groups
        .filter(({ name }) => name.endsWith(tag))
        .map(({ name, teamIds }) => ({ name, teamIds }));
    const audited = (list: typeof events) =>
      list
        .filter(({ action }) => action === "brain.team_groups.saved")
        .map(({ actor, detail }) => ({
          actor: actor.type,
          named: JSON.stringify(detail).includes(tag),
          teams: detail?.teams,
        }));

    const afterStaff = await admin.api.brain.read();
    expect({
      refused: refusals,
      unchanged: unchanged.teamGroupsRevision === read.teamGroupsRevision,
      saved: ours(saved.teamGroups),
      revised: saved.teamGroupsRevision !== read.teamGroupsRevision,
      audited: audited(events),
      staff: {
        audited: audited(staffEvents),
        kept: ours(afterStaff.teamGroups).map(({ name }) => name),
      },
    }).toStrictEqual({
      refused: {
        member: "role.forbidden",
        builder: "role.forbidden",
        tooMany: "brain.invalid",
        tooLong: "brain.invalid",
      },
      unchanged: true,
      saved: [
        { name: `Money ${tag}`, teamIds: [finance] },
        { name: `Front ${tag}`, teamIds: [sales, support] },
        { name: `Empty ${tag}`, teamIds: [] },
      ],
      revised: true,
      audited: [{ actor: "person", named: false, teams: 3 }],
      staff: {
        audited: [{ actor: "staff", named: false, teams: 3 }],
        kept: [`Money ${tag}`, `Front ${tag}`, `Empty ${tag}`, `Staff ${tag}`],
      },
    });
  });

  it("refuse a save over a set someone changed since it was read, and keep the set that was saved", async () => {
    const first = await signedInApi(idp, "admin");
    const second = await signedInApi(idp, "admin");
    const tag = unique();
    await first.api.onboarding.saveRoster(await teamsMade(rosterOf(tag)));
    const { teamGroupsRevision: read } = await first.api.brain.read();
    await first.api.brain.saveTeamGroups(read, [
      { name: `First ${tag}`, teamIds: [`finance-${tag}`] },
    ]);
    // The second admin opened the spaces before the first one saved.
    const events = await auditedDuring(async () => {
      await expect(
        codeOf(
          second.api.brain.saveTeamGroups(read, [
            { name: `Second ${tag}`, teamIds: [`sales-${tag}`] },
          ])
        )
      ).resolves.toBe("brain.spaces_changed");
    });
    const { teamGroups } = await second.api.brain.read();

    expect({
      kept: teamGroups
        .filter(({ name }) => name.endsWith(tag))
        .map(({ name }) => name),
      audited: events.filter(({ action }) =>
        action.startsWith("brain.team_groups")
      ).length,
    }).toStrictEqual({ kept: [`First ${tag}`], audited: 0 });
  });

  it("put the model's answer to the spaces an admin saved while it answered, never over them", async () => {
    const admin = await signedInApi(idp, "admin");
    const tag = unique();
    const finance = `finance-${tag}`;
    const sales = `sales-${tag}`;
    const support = `support-${tag}`;
    await admin.api.onboarding.saveRoster(await teamsMade(rosterOf(tag)));
    const store = onboardingStore(env);

    const { requests } = await arrangingWith(
      [
        async () => {
          // The model's answer is held until an admin has saved the spaces.
          const { teamGroupsRevision } = await admin.api.brain.read();
          await admin.api.brain.saveTeamGroups(teamGroupsRevision, [
            { name: `Admin ${tag}`, teamIds: [finance] },
          ]);
          return arranging({
            groups: [
              { name: `Model ${tag}`, teamIds: [finance, sales, support] },
            ],
          });
        },
      ],
      async () => await store.arrangeNext()
    );
    const { teamGroups } = await admin.api.brain.read();

    expect({
      asked: requests.length,
      regions: teamGroups
        .filter(({ name }) => name.endsWith(tag))
        .map(({ name, teamIds }) => ({ name, teamIds })),
    }).toStrictEqual({
      asked: 1,
      // The admin's space stands; the teams the admin placed nowhere are arranged beside it.
      regions: [
        { name: `Admin ${tag}`, teamIds: [finance] },
        { name: `Model ${tag}`, teamIds: [sales, support] },
      ],
    });
  });
});
