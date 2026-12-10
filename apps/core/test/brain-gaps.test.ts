import type { BrainRecordInput } from "@grasp-os/shared/brain-records";
import type { RosterInput } from "@grasp-os/shared/onboarding";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { mockIdp } from "./idp.ts";
import { teamsMade } from "./members-teams.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  staffPerson,
  unique,
} from "./sign-in.ts";

// The brain's teams and gaps (core's brain-records.ts and brain-gaps.ts):
// a team's sizes and stakeholders added as dated values, joining the
// onboarding's team of the same id for whoever reads it; a gap asked
// about while it is open, answered or closed once. What can go wrong, tried here (the
// threat note is on GRA-527): a value for a team or record that doesn't
// exist; the onboarding's teams reaching someone who isn't an admin; a gap
// asked about or closed unanswered by someone who isn't an admin; an
// answer written over, or a closed gap reopened, by asking it again too;
// an owner buried in notices of one gap; an answer in the audit log.
//
// An answer is signed by a role, never a person, but for the company's
// admins (GRA-2528). What can go wrong, tried below: a member reading who
// answered through `brain.read`, `brain.openGaps` or the gap an answer
// returns (a chat's agent, in agent-brain.test.ts); a role only one person
// holds, not told before saving, on a question asked of them or not; a
// person with several titles signed by the wrong one; a title changed
// after answering rewriting the answer's role; an answerer erased still
// named or signed by their role; a removed answer, or a question closed
// without one, read as answered; an answer kept before roles were;
// Grasp's staff answering for the company.

const idp = mockIdp();

/** Longer than core keeps a read notification (30 days). */
const monthAndADayMs = 31 * 24 * 60 * 60 * 1000;

const roster: RosterInput = {
  teams: [{ id: "finance", name: "Finance", lead: null }],
  people: [{ id: "ann", name: "Ann", team: "finance", title: "Accountant" }],
};

type Signed = Awaited<ReturnType<typeof signedInApi>>;

/**
 * Saves a staff list on which each of `holders` has the title `role`, by
 * the email they sign in with, and Ann is the Finance team's accountant.
 */
const rosterWith = async (
  admin: Signed,
  role: string,
  ...holders: Signed[]
): Promise<void> => {
  await admin.api.onboarding.saveRoster(
    await teamsMade({
      teams: roster.teams,
      people: [
        ...roster.people,
        ...holders.map(({ userId, person }, index) => ({
          id: `p-${userId}`.replaceAll(/[^A-Za-z0-9_-]/gu, "").slice(0, 60),
          name: `Holder ${index + 1}`,
          email: String(person.email),
          team: "finance",
          title: role,
        })),
      ],
    })
  );
};

/**
 * Saves a staff list of `entries`, each a person and their title: one
 * signed in, by the email they sign in with, or someone with no address,
 * by name; Ann is the Finance team's accountant.
 */
const staffListOf = async (
  admin: Signed,
  ...entries: [Signed | string, string][]
): Promise<void> => {
  await admin.api.onboarding.saveRoster(
    await teamsMade({
      teams: roster.teams,
      people: [
        ...roster.people,
        ...entries.map(([who, title], index) => ({
          id: `p-${index}`,
          name: typeof who === "string" ? who : `Holder ${index + 1}`,
          email: typeof who === "string" ? "" : String(who.person.email),
          team: "finance",
          title,
        })),
      ],
    })
  );
};

/** The questions `person` was asked, as their notifications list them. */
const askedOf = async (person: Signed) => {
  const { notifications } = await person.api.notifications.list();
  return notifications.flatMap((notice) =>
    notice.type === "gap_asked"
      ? [{ gap: notice.gap, question: notice.question, owner: notice.owner }]
      : []
  );
};

/** A source, and a gap noticed in it, about a candidate, for `owner` to answer. */
const gapRecords = (tag: string, owner = "Head of finance") => {
  const ids = {
    source: `src-${tag}`,
    candidate: `cand-${tag}`,
    gap: `gap-${tag}`,
  };
  const records: BrainRecordInput[] = [
    {
      type: "source",
      id: ids.source,
      kind: "interview",
      title: "Finance interview",
      date: "2026-10-20",
    },
    { type: "candidate", id: ids.candidate, name: "Invoice entry" },
    {
      type: "gap",
      id: ids.gap,
      question: "How many invoices come in a month?",
      owner,
      sourceId: ids.source,
      about: [ids.candidate],
    },
  ];
  return { ids, records };
};

describe("the brain's teams and gaps", { timeout: 120_000 }, () => {
  it("add a team's sizes and stakeholders as dated values, joining the onboarding's team for whoever reads it: every member once the admin confirmed it", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    await admin.api.onboarding.confirmRoster(await teamsMade(roster));
    const tag = unique();
    const team = `sales-${tag}`;
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: `src-${tag}`,
        kind: "interview",
        title: "Sales interview",
        date: "2026-10-20",
        teamIds: ["finance"],
      },
      { type: "team", id: team, name: "Sales", sourceId: `src-${tag}` },
      {
        type: "teamCount",
        id: `count-${tag}-1`,
        teamId: team,
        sourceId: `src-${tag}`,
        date: "2026-10-20",
        people: 4,
        roles: [{ name: "Account manager", people: 3 }],
      },
      {
        type: "stakeholder",
        id: `holder-${tag}`,
        teamId: team,
        sourceId: `src-${tag}`,
        date: "2026-10-20",
        role: "Head of sales",
      },
      // Said in the Sales interview about the roster's Finance team.
      {
        type: "teamCount",
        id: `count-${tag}-2`,
        teamId: "finance",
        sourceId: `src-${tag}`,
        date: "2026-10-01",
        people: 2,
      },
    ]);

    const asAdmin = await admin.api.brain.read();
    const asMember = await member.api.brain.read();

    expect({
      sales: asAdmin.teams.find(({ id }) => id === team),
      financeCounts: asAdmin.teams
        .find(({ id }) => id === "finance")
        ?.counts.map(({ sourceId, people }) => ({ sourceId, people })),
      memberTeams: asMember.teams.map(({ id }) => id),
      roster: await outcome(
        admin.api.brain.addRecords([
          {
            type: "team",
            id: "finance",
            name: "Finance",
            sourceId: `src-${tag}`,
          },
        ])
      ),
    }).toStrictEqual({
      sales: {
        id: team,
        name: "Sales",
        sourceId: `src-${tag}`,
        counts: [
          {
            sourceId: `src-${tag}`,
            date: "2026-10-20",
            people: 4,
            roles: [{ name: "Account manager", people: 3 }],
          },
        ],
        stakeholders: [
          { sourceId: `src-${tag}`, date: "2026-10-20", role: "Head of sales" },
        ],
      },
      // By date: the records' of an earlier day, then the roster's own of
      // today, the newest counting.
      financeCounts: [
        { sourceId: `src-${tag}`, people: 2 },
        { sourceId: "src-roster", people: 1 },
      ],
      // The confirmed roster's teams are every member's (GRA-1748), with
      // the records' own; its roles and counts from the records stay the
      // admin's.
      memberTeams: ["finance", team],
      // A roster team's id, now or later, is never a team record's.
      roster: "brain.record_invalid",
    });
  });

  it("refuse a team, workflow or record that doesn't exist", async () => {
    const admin = await signedInApi(idp, "admin");
    await admin.api.onboarding.saveRoster(await teamsMade(roster));
    const { ids, records } = gapRecords(unique());
    await admin.api.brain.addRecords(records.slice(0, 2));

    // Core keeps no drawn workflows to check one against yet.
    const withWorkflow = {
      type: "candidate" as const,
      id: `${ids.candidate}-2`,
      name: "Expense claims",
      workflowId: "wf-1",
    };
    const outcomes = {
      teamCount: await outcome(
        admin.api.brain.addRecords([
          {
            type: "teamCount",
            id: `${ids.source}-count`,
            teamId: "nowhere",
            sourceId: ids.source,
            date: "2026-10-20",
            people: 3,
          },
        ])
      ),
      statementTeam: await outcome(
        admin.api.brain.addRecords([
          {
            type: "statement",
            id: `${ids.source}-st`,
            kind: "goal",
            text: "Close the books in three days.",
            sourceId: ids.source,
            teamIds: ["nowhere"],
          },
        ])
      ),
      // Core keeps no drawn workflows to check one against yet.
      workflow: await outcome(admin.api.brain.addRecords([withWorkflow])),
      gapAbout: await outcome(
        admin.api.brain.addRecords([
          {
            type: "gap",
            id: `${ids.gap}-2`,
            question: "Who signs off on invoices?",
            owner: "Head of finance",
            sourceId: ids.source,
            about: ["st-nowhere"],
          },
        ])
      ),
    };

    expect(outcomes).toStrictEqual({
      teamCount: "brain.record_missing",
      statementTeam: "brain.record_missing",
      workflow: "brain.record_invalid",
      gapAbout: "brain.record_missing",
    });
  });

  it("refuse the onboarding's source ids as any record's own id, and a gap about what isn't a note", async () => {
    const admin = await signedInApi(idp, "admin");
    await admin.api.onboarding.saveRoster(await teamsMade(roster));
    const tag = unique();
    const team = `team${tag}`;
    await admin.api.brain.addRecords([
      { type: "team", id: team, name: "Sales", sourceId: "src-roster" },
      {
        type: "teamCount",
        id: `count-${tag}`,
        teamId: team,
        sourceId: "src-roster",
        date: "2026-10-20",
        people: 4,
      },
    ]);
    const taking = (id: string): BrainRecordInput[] => [
      { type: "team", id, name: "Legal", sourceId: "src-roster" },
      {
        type: "teamCount",
        id,
        teamId: team,
        sourceId: "src-roster",
        date: "2026-10-20",
        people: 3,
      },
      {
        type: "stakeholder",
        id,
        teamId: team,
        sourceId: "src-roster",
        date: "2026-10-20",
        role: "Head of sales",
      },
      {
        type: "gap",
        id,
        question: "Who signs off on invoices?",
        owner: "Head of finance",
        sourceId: "src-roster",
        about: [],
      },
    ];
    const gapAbout = async (about: string) =>
      await outcome(
        admin.api.brain.addRecords([
          {
            type: "gap",
            id: `gap-${tag}-${about}`,
            question: "How big is the team?",
            owner: "Head of sales",
            sourceId: "src-roster",
            about: [about],
          },
        ])
      );

    const ownIds: Record<string, string> = {};
    for (const record of [...taking("src-roster"), ...taking("src-kickoff")]) {
      // oxlint-disable-next-line no-await-in-loop -- one call per record
      ownIds[`${record.type}:${record.id}`] = await outcome(
        admin.api.brain.addRecords([record])
      );
    }

    expect({
      ownIds,
      aboutTeam: await gapAbout(team),
      aboutCount: await gapAbout(`count-${tag}`),
      aboutSource: await gapAbout("src-roster"),
    }).toStrictEqual({
      ownIds: {
        "team:src-roster": "brain.record_invalid",
        "teamCount:src-roster": "brain.record_invalid",
        "stakeholder:src-roster": "brain.record_invalid",
        "gap:src-roster": "brain.record_invalid",
        "team:src-kickoff": "brain.record_invalid",
        "teamCount:src-kickoff": "brain.record_invalid",
        "stakeholder:src-kickoff": "brain.record_invalid",
        "gap:src-kickoff": "brain.record_invalid",
      },
      // A team record is a note; its count and the source aren't.
      aboutTeam: "ok",
      aboutCount: "brain.record_missing",
      aboutSource: "brain.record_missing",
    });
  });

  it("show members the onboarding source a gap or team names, and each team's values in date order", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    await admin.api.onboarding.confirmRoster(await teamsMade(roster));
    const tag = unique();
    const team = `team${tag}`;
    const source = `src-${tag}`;
    // The file's other tests share the database: none of their records
    // may name the staff list here.
    await env.DB.prepare(
      "DELETE FROM brain_records WHERE body LIKE '%\"src-roster\"%'"
    ).run();
    const sourcesOf = async () => {
      const read = await member.api.brain.read();
      return read.sources
        .map(({ id }) => id)
        .filter((id) => id === "src-roster");
    };
    const before = await sourcesOf();
    await admin.api.brain.addRecords([
      {
        type: "gap",
        id: `gap-${tag}`,
        question: "Who keeps the staff list?",
        owner: "Head of finance",
        sourceId: "src-roster",
        about: [],
      },
    ]);
    const withGap = await sourcesOf();
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: source,
        kind: "interview",
        title: "Sales interview",
        date: "2026-10-22",
      },
      { type: "team", id: team, name: "Sales", sourceId: source },
      // Added out of date order: the brain reads them oldest first, a
      // day's values in the order they were added.
      ...[
        ["late", "2026-10-21", 6],
        ["early", "2026-10-20", 4],
        ["early-again", "2026-10-20", 5],
      ].map(([id, date, people]) => ({
        type: "teamCount" as const,
        id: `count-${tag}-${id}`,
        teamId: team,
        sourceId: source,
        date: String(date),
        people: Number(people),
      })),
      {
        type: "stakeholder",
        id: `holder-${tag}-late`,
        teamId: team,
        sourceId: source,
        date: "2026-10-21",
        role: "Head of sales",
      },
      {
        type: "stakeholder",
        id: `holder-${tag}-early`,
        teamId: team,
        sourceId: source,
        date: "2026-10-20",
        role: "Sales lead",
      },
      // Before the staff list was saved, for the roster's team.
      {
        type: "teamCount",
        id: `count-${tag}-finance`,
        teamId: "finance",
        sourceId: source,
        date: "2020-01-01",
        people: 2,
      },
    ]);
    const asMember = await member.api.brain.read();
    const asAdmin = await admin.api.brain.read();
    const sales = asMember.teams.find(({ id }) => id === team);

    expect({
      before,
      withGap,
      counts: sales?.counts.map(({ date, people }) => ({ date, people })),
      stakeholders: sales?.stakeholders.map(({ role }) => role),
      finance: asAdmin.teams
        .find(({ id }) => id === "finance")
        ?.counts.map(({ sourceId }) => sourceId)
        .filter((id) => id === source || id === "src-roster"),
    }).toStrictEqual({
      // The confirmed roster's teams name it for every member already
      // (GRA-1748).
      before: ["src-roster"],
      withGap: ["src-roster"],
      counts: [
        { date: "2026-10-20", people: 4 },
        { date: "2026-10-20", people: 5 },
        { date: "2026-10-21", people: 6 },
      ],
      stakeholders: ["Sales lead", "Head of sales"],
      finance: [source, "src-roster"],
    });
  });

  it("are asked by an admin of who holds the role, answered once by any member, and audited without the answer", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const owner = await signedInApi(idp, "user");
    const { ids, records } = gapRecords(unique());
    await admin.api.brain.addRecords(records);
    // The question's role, as the staff list gives a title: case aside.
    await rosterWith(admin, "head of Finance", owner);

    const refusedAsk = await outcome(member.api.brain.askAboutGap(ids.gap));
    const refusedClose = await outcome(member.api.brain.closeGap(ids.gap));
    let asked: unknown;
    let answered: unknown;
    let toldOwner: unknown;
    let toldMember: unknown;
    const events = await auditedDuring(async () => {
      asked = await admin.api.brain.askAboutGap(ids.gap);
      toldOwner = await askedOf(owner);
      toldMember = await askedOf(member);
      answered = await member.api.brain.answerGap(ids.gap, "About 400.");
    });
    const again = {
      answer: await outcome(admin.api.brain.answerGap(ids.gap, "About 500.")),
      close: await outcome(admin.api.brain.closeGap(ids.gap)),
      ask: await outcome(admin.api.brain.askAboutGap(ids.gap)),
    };
    const read = await member.api.brain.read();
    const today = new Date().toISOString().slice(0, 10);

    expect({
      refusedAsk,
      refusedClose,
      asked,
      toldOwner,
      toldMember,
      answered,
      events: events
        .filter(({ action }) => action.startsWith("brain.gap"))
        .map(({ action, target, detail, provenance }) => ({
          action,
          target,
          detail,
          provenance,
        })),
      again,
      // An answered question is no longer the owner's to answer.
      ownerAfter: await askedOf(owner),
      gap: read.gaps.find(({ id }) => id === ids.gap),
    }).toStrictEqual({
      refusedAsk: "role.forbidden",
      refusedClose: "role.forbidden",
      // The admin who asked has no title on the staff list.
      asked: {
        id: ids.gap,
        question: "How many invoices come in a month?",
        owner: "Head of finance",
        sourceId: ids.source,
        about: [ids.candidate],
        step: "asked",
        askedAt: today,
        signedAs: { onlyHolder: false },
      },
      // The owner is asked; nobody else.
      toldOwner: [
        {
          gap: ids.gap,
          question: "How many invoices come in a month?",
          owner: "Head of finance",
        },
      ],
      toldMember: [],
      // Signed by no role, as the staff list gives the member none, and
      // by no name, as they aren't an admin.
      answered: {
        id: ids.gap,
        question: "How many invoices come in a month?",
        owner: "Head of finance",
        sourceId: ids.source,
        about: [ids.candidate],
        step: "answered",
        askedAt: today,
        closedAt: today,
        answer: "About 400.",
      },
      // The ask names whom by id; the answer itself isn't in the log.
      events: [
        {
          action: "brain.gap.asked",
          target: { type: "brain_gap", id: ids.gap },
          detail: { asked: 1 },
          provenance: [owner.userId],
        },
        {
          action: "brain.gap.answered",
          target: { type: "brain_gap", id: ids.gap },
          detail: {},
          provenance: [],
        },
      ],
      again: {
        answer: "brain.gap_closed",
        close: "brain.gap_closed",
        ask: "brain.gap_closed",
      },
      ownerAfter: [],
      gap: {
        id: ids.gap,
        question: "How many invoices come in a month?",
        owner: "Head of finance",
        sourceId: ids.source,
        about: [ids.candidate],
        step: "answered",
        askedAt: today,
        closedAt: today,
        answer: "About 400.",
      },
    });
  });

  it("list in the inbox every open one for an admin, and for anyone else only those asked of them", async () => {
    const admin = await signedInApi(idp, "admin");
    const owner = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    const asked = gapRecords(unique());
    const unasked = gapRecords(unique());
    const answered = gapRecords(unique());
    await admin.api.brain.addRecords([
      ...asked.records,
      ...unasked.records,
      ...answered.records,
    ]);
    await rosterWith(admin, "Head of finance", owner);
    await admin.api.brain.askAboutGap(asked.ids.gap);
    await admin.api.brain.answerGap(answered.ids.gap, "About 400.");
    const ours = new Set([asked.ids.gap, unasked.ids.gap, answered.ids.gap]);
    /** The gaps of this test `person` lists, by id. */
    const listedBy = async (person: Signed) => {
      const listed = await person.api.brain.openGaps();
      return listed
        .filter(({ id }) => ours.has(id))
        .map(({ id, askedAt }) => ({ id, asked: askedAt !== undefined }));
    };

    // The owner read the ask over a month ago, and reads their inbox
    // again, which drops what they read that long ago: an open question
    // stays theirs.
    const { notifications } = await owner.api.notifications.list();
    await owner.api.notifications.markRead(
      notifications.map(({ id }) => id),
      new Date().toISOString()
    );
    await env.DB.prepare(
      "UPDATE notifications SET read_at = read_at - ? WHERE person_id = ?"
    )
      .bind(monthAndADayMs, owner.userId)
      .run();
    await owner.api.notifications.markRead([], new Date().toISOString());

    expect({
      admin: await listedBy(admin),
      owner: await listedBy(owner),
      other: await listedBy(other),
    }).toStrictEqual({
      admin: [
        { id: asked.ids.gap, asked: true },
        { id: unasked.ids.gap, asked: false },
      ],
      owner: [{ id: asked.ids.gap, asked: true }],
      other: [],
    });
    // A gap says in the inbox exactly what it says on the brain's page.
    const [inbox, { gaps: onPage }] = await Promise.all([
      owner.api.brain.openGaps(),
      owner.api.brain.read(),
    ]);
    expect(inbox.filter(({ id }) => ours.has(id))).toStrictEqual(
      onPage.filter(({ id }) => id === asked.ids.gap)
    );
  });

  it("are asked again by an admin while open, of who holds the role by then: the newest ask kept, the owner's one notice unread again, each ask audited, and never once closed", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const owner = await signedInApi(idp, "user");
    const newcomer = await signedInApi(idp, "user");
    const { ids, records } = gapRecords(unique());
    await admin.api.brain.addRecords(records);
    await rosterWith(admin, "Head of finance", owner);

    /** The owner's notices of the gap, and how many they haven't read. */
    const noticesOf = async (person: Signed) => {
      const { notifications, unread } = await person.api.notifications.list();
      return {
        notices: notifications.filter(
          (notice) => notice.type === "gap_asked" && notice.gap === ids.gap
        ),
        unread,
      };
    };
    const laterMs = Date.now() + 2 * 24 * 60 * 60 * 1000;
    const later = new Date(laterMs).toISOString().slice(0, 10);
    let first: unknown;
    let other: Signed | undefined;
    let again: unknown;
    let readFirst: Awaited<ReturnType<typeof noticesOf>> | undefined;
    let refused: unknown;
    const events = await auditedDuring(async () => {
      first = await admin.api.brain.askAboutGap(ids.gap);
      const unreadFirst = await noticesOf(owner);
      const [notice] = unreadFirst.notices;
      await owner.api.notifications.markRead(
        notice === undefined ? [] : [notice.id],
        notice?.at ?? ""
      );
      readFirst = await noticesOf(owner);
      // Asked once already, it is still the company's admins' alone to ask.
      refused = await outcome(member.api.brain.askAboutGap(ids.gap));
      // Someone else holds the role too by the second ask, two days on,
      // by another admin who signs in then: core runs in this isolate, so
      // its clock is the one set here.
      await rosterWith(admin, "Head of finance", owner, newcomer);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(laterMs);
      try {
        other = await signedInApi(idp, "admin");
        again = await other.api.brain.askAboutGap(ids.gap);
      } finally {
        vi.useRealTimers();
      }
    });
    const afterRefused = await noticesOf(owner);
    const toldNewcomer = await askedOf(newcomer);
    await admin.api.brain.closeGap(ids.gap);
    const closed = await outcome(admin.api.brain.askAboutGap(ids.gap));
    const read = await admin.api.brain.read();
    const today = new Date().toISOString().slice(0, 10);
    const [before] = readFirst?.notices ?? [];
    const [after] = afterRefused.notices;

    expect({
      first,
      again,
      refused,
      readFirst: { read: before?.read, unread: readFirst?.unread },
      // The one notice the owner had, theirs to read again, as of the
      // second ask.
      owner: {
        notices: afterRefused.notices.length,
        same: after?.id === before?.id,
        read: after?.read,
        unread: afterRefused.unread,
        at: after?.at,
      },
      toldNewcomer: toldNewcomer.map(({ gap }) => gap),
      events: events
        .filter(({ action }) => action === "brain.gap.asked")
        .map(({ actor, target, detail, provenance }) => ({
          actor: actor.type === "person" ? actor.userId : actor.type,
          target,
          detail,
          provenance: provenance.toSorted(),
        })),
      closed,
      // The ask refused of a closed gap left its last ask as it was.
      gap: read.gaps.find(({ id }) => id === ids.gap),
      ownerAfter: await askedOf(owner),
    }).toStrictEqual({
      first: {
        id: ids.gap,
        question: "How many invoices come in a month?",
        owner: "Head of finance",
        sourceId: ids.source,
        about: [ids.candidate],
        step: "asked",
        askedAt: today,
        signedAs: { onlyHolder: false },
      },
      again: {
        id: ids.gap,
        question: "How many invoices come in a month?",
        owner: "Head of finance",
        sourceId: ids.source,
        about: [ids.candidate],
        step: "asked",
        askedAt: later,
        signedAs: { onlyHolder: false },
      },
      refused: "role.forbidden",
      readFirst: { read: true, unread: 0 },
      owner: {
        notices: 1,
        same: true,
        read: false,
        unread: 1,
        at: new Date(laterMs).toISOString(),
      },
      toldNewcomer: [ids.gap],
      // One event an ask, by who asked, of whom it was asked then; none
      // for an ask refused.
      events: [
        {
          actor: admin.userId,
          target: { type: "brain_gap", id: ids.gap },
          detail: { asked: 1 },
          provenance: [owner.userId],
        },
        {
          actor: other?.userId,
          target: { type: "brain_gap", id: ids.gap },
          detail: { asked: 2 },
          provenance: [owner.userId, newcomer.userId].toSorted(),
        },
      ],
      closed: "brain.gap_closed",
      gap: {
        id: ids.gap,
        question: "How many invoices come in a month?",
        owner: "Head of finance",
        sourceId: ids.source,
        about: [ids.candidate],
        step: "closedUnanswered",
        askedAt: later,
        closedAt: today,
      },
      ownerAfter: [],
    });
  });

  it("aren't asked, nor shown as asked, when nobody who can sign in holds the role", async () => {
    const admin = await signedInApi(idp, "admin");
    const owner = await signedInApi(idp, "user");
    const leaver = await signedInApi(idp, "user");
    const { ids, records } = gapRecords(unique());
    await admin.api.brain.addRecords(records);

    // Nobody on the staff list has the role.
    await rosterWith(admin, "Head of sales", owner);
    const noTitle = await outcome(admin.api.brain.askAboutGap(ids.gap));
    // The only one who has it was removed from the organization.
    await rosterWith(admin, "Head of finance", leaver);
    await admin.api.members.remove(leaver.userId);
    const removed = await outcome(admin.api.brain.askAboutGap(ids.gap));
    const read = await admin.api.brain.read();

    expect({
      noTitle,
      removed,
      askedAt: read.gaps.find(({ id }) => id === ids.gap)?.askedAt,
      told: await askedOf(owner),
    }).toStrictEqual({
      noTitle: "brain.gap_no_owner",
      removed: "brain.gap_no_owner",
      askedAt: undefined,
      told: [],
    });
  });

  it("are refused as closed when an answer lands while the ask is made, and told to the owner as one question when two admins ask at once", async () => {
    const admin = await signedInApi(idp, "admin");
    const other = await signedInApi(idp, "admin");
    const owner = await signedInApi(idp, "user");
    await rosterWith(admin, "Head of finance", owner);
    const answered = gapRecords(unique());
    const twice = gapRecords(unique());
    await admin.api.brain.addRecords([...answered.records, ...twice.records]);

    /** Asks `gap` as the admin while `racing` lands just before its write. */
    const racedBy = async (
      gap: string,
      racing: () => Promise<unknown>
    ): Promise<unknown> => {
      const prepare = env.DB.prepare.bind(env.DB);
      const batch = env.DB.batch.bind(env.DB);
      let writing = false;
      let raced = false;
      const prepared = vi
        .spyOn(env.DB, "prepare")
        .mockImplementation((query) => {
          writing ||=
            !raced && query.startsWith('insert into "brain_gap_states"');
          return prepare(query);
        });
      const batched = vi
        .spyOn(env.DB, "batch")
        .mockImplementation(async (statements) => {
          if (writing && !raced) {
            raced = true;
            await racing();
          }
          return await batch(statements);
        });
      try {
        return await outcome(admin.api.brain.askAboutGap(gap));
      } finally {
        prepared.mockRestore();
        batched.mockRestore();
      }
    };

    const closed = await racedBy(
      answered.ids.gap,
      async () =>
        await owner.api.brain.answerGap(answered.ids.gap, "About 400.")
    );
    const asked = await racedBy(
      twice.ids.gap,
      async () => await other.api.brain.askAboutGap(twice.ids.gap)
    );

    const told = await askedOf(owner);
    expect({
      closed,
      asked,
      told: told.map(({ gap }) => gap),
    }).toStrictEqual({
      closed: "brain.gap_closed",
      asked: "ok",
      told: [twice.ids.gap],
    });
  });

  it("are closed unanswered by an admin, and refuse what isn't a gap or an answer", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const { ids, records } = gapRecords(unique());
    await admin.api.brain.addRecords(records);

    const outcomes = {
      empty: await outcome(member.api.brain.answerGap(ids.gap, "   ")),
      unknown: await outcome(member.api.brain.answerGap("gap-nowhere", "Yes.")),
      notAGap: await outcome(member.api.brain.answerGap(ids.candidate, "Yes.")),
    };
    const closed = await admin.api.brain.closeGap(ids.gap);
    const answerAfter = await outcome(
      member.api.brain.answerGap(ids.gap, "Yes.")
    );
    const read = await member.api.brain.read();

    expect({
      outcomes,
      closed,
      read: read.gaps.find(({ id }) => id === ids.gap),
      answerAfter,
    }).toStrictEqual({
      outcomes: {
        empty: "brain.gap_invalid",
        unknown: "brain.gap_not_found",
        notAGap: "brain.gap_not_found",
      },
      // Closed without an answer, as every member reads it.
      closed: {
        id: ids.gap,
        question: "How many invoices come in a month?",
        owner: "Head of finance",
        sourceId: ids.source,
        about: [ids.candidate],
        step: "closedUnanswered",
        closedAt: new Date().toISOString().slice(0, 10),
      },
      read: closed,
      answerAfter: "brain.gap_closed",
    });
  });
});

describe("the brain's gap answers", { timeout: 120_000 }, () => {
  it("are signed for every member by the role who answered held then, and named for the company's admins alone, by their name now", async () => {
    const admin = await signedInApi(idp, "admin");
    const owner = await signedInApi(idp, "user");
    const reader = await signedInApi(idp, "user");
    const { ids, records } = gapRecords(unique());
    await admin.api.brain.addRecords(records);
    await staffListOf(admin, [owner, "Head of finance"]);
    await admin.api.brain.askAboutGap(ids.gap);

    // Before saving, the owner reads how their answer will be signed.
    const told = await owner.api.brain.openGaps();
    const returned = await owner.api.brain.answerGap(ids.gap, "About 400.");
    // Their title, and their name, change after they answered.
    await staffListOf(admin, [owner, "Controller"]);
    await env.DB.prepare("UPDATE users SET name = ? WHERE id = ?")
      .bind("Renamed Person", owner.userId)
      .run();
    const [asReader, asAdmin] = await Promise.all([
      reader.api.brain.read(),
      admin.api.brain.read(),
    ]);
    const today = new Date().toISOString().slice(0, 10);
    const answered = {
      id: ids.gap,
      question: "How many invoices come in a month?",
      owner: "Head of finance",
      sourceId: ids.source,
      about: [ids.candidate],
      step: "answered",
      askedAt: today,
      closedAt: today,
      answer: "About 400.",
      answeredAs: "Head of finance",
    };

    expect({
      told: told.find(({ id }) => id === ids.gap)?.signedAs,
      returned,
      reader: asReader.gaps.find(({ id }) => id === ids.gap),
      admin: asAdmin.gaps.find(({ id }) => id === ids.gap),
    }).toStrictEqual({
      // Nobody else on the staff list holds it: the role names them.
      told: { role: "Head of finance", onlyHolder: true },
      returned: answered,
      reader: answered,
      admin: { ...answered, answeredBy: "Renamed Person" },
    });
  });

  it("tell who is about to answer how it will be signed: by a role others hold too, by no role without a title, and as given by no role when kept before roles were", async () => {
    const admin = await signedInApi(idp, "admin");
    const untitled = await signedInApi(idp, "admin");
    const controller = await signedInApi(idp, "admin");
    const owner = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    const reader = await signedInApi(idp, "user");
    const shared = gapRecords(unique());
    const unsigned = gapRecords(unique());
    const old = gapRecords(unique());
    await admin.api.brain.addRecords([
      ...shared.records,
      ...unsigned.records,
      ...old.records,
    ]);
    await staffListOf(
      admin,
      [owner, "Head of finance"],
      [other, "head of  Finance"],
      [controller, "Controller"],
      // Someone with no address holds a role all the same.
      ["Dana", "Controller"]
    );
    await admin.api.brain.askAboutGap(shared.ids.gap);
    const { name: untitledName } = await untitled.api.whoami();
    const { name: ownerName } = await owner.api.whoami();
    /** How `person`'s answer to the shared gap will be signed. */
    const signatureOf = async (person: Signed) => {
      const open = await person.api.brain.openGaps();
      return open.find(({ id }) => id === shared.ids.gap)?.signedAs;
    };
    const told = {
      owner: await signatureOf(owner),
      other: await signatureOf(other),
      controller: await signatureOf(controller),
      untitled: await signatureOf(untitled),
    };

    await owner.api.brain.answerGap(shared.ids.gap, "About 400.");
    await untitled.api.brain.answerGap(unsigned.ids.gap, "About 300.");
    // An answer kept before answers kept their role.
    await env.DB.prepare(
      "INSERT INTO brain_gap_states (gap_id, closed_at, answer, answered_by) VALUES (?, ?, ?, ?)"
    )
      .bind(old.ids.gap, Date.now(), "About 200.", owner.userId)
      .run();
    const [asReader, asAdmin] = await Promise.all([
      reader.api.brain.read(),
      admin.api.brain.read(),
    ]);
    /** What a reader reads of `gap`'s answer: its words, role and name. */
    const signed = (read: typeof asReader, gap: string) => {
      const found = read.gaps.find(({ id }) => id === gap);
      return {
        answer: found?.answer,
        answeredAs: found?.answeredAs,
        answeredBy: found?.answeredBy,
      };
    };

    expect({
      told,
      reader: {
        shared: signed(asReader, shared.ids.gap),
        unsigned: signed(asReader, unsigned.ids.gap),
        old: signed(asReader, old.ids.gap),
      },
      admin: {
        shared: signed(asAdmin, shared.ids.gap),
        unsigned: signed(asAdmin, unsigned.ids.gap),
        old: signed(asAdmin, old.ids.gap),
      },
    }).toStrictEqual({
      told: {
        // Two hold it, as each of them writes it.
        owner: { role: "Head of finance", onlyHolder: false },
        other: { role: "head of  Finance", onlyHolder: false },
        controller: { role: "Controller", onlyHolder: false },
        untitled: { onlyHolder: false },
      },
      reader: {
        shared: {
          answer: "About 400.",
          answeredAs: "Head of finance",
          answeredBy: undefined,
        },
        unsigned: {
          answer: "About 300.",
          answeredAs: undefined,
          answeredBy: undefined,
        },
        old: {
          answer: "About 200.",
          answeredAs: undefined,
          answeredBy: undefined,
        },
      },
      admin: {
        shared: {
          answer: "About 400.",
          answeredAs: "Head of finance",
          answeredBy: ownerName,
        },
        unsigned: {
          answer: "About 300.",
          answeredAs: undefined,
          answeredBy: untitledName,
        },
        old: {
          answer: "About 200.",
          answeredAs: undefined,
          answeredBy: ownerName,
        },
      },
    });
  });

  it("tell a member about to answer a question not asked of them how it will be signed, and sign someone with several titles by the one the question is for, else by none", async () => {
    const admin = await signedInApi(idp, "admin");
    const several = await signedInApi(idp, "user");
    const twice = await signedInApi(idp, "user");
    const reader = await signedInApi(idp, "user");
    const finance = gapRecords(unique(), "Head of finance");
    const sales = gapRecords(unique(), "Head of sales");
    const audit = gapRecords(unique(), "Auditor");
    await admin.api.brain.addRecords([
      ...finance.records,
      ...sales.records,
      ...audit.records,
    ]);
    await staffListOf(
      admin,
      [several, "Controller"],
      [several, "Head of finance"],
      // The same person listed twice with one title holds it alone.
      [twice, "Auditor"],
      [twice, "Auditor"]
    );
    const ours = [finance.ids.gap, sales.ids.gap, audit.ids.gap];
    /** How `person` reads the signature of each of this test's gaps. */
    const toldOf = async (person: Signed) => {
      const [read, inbox] = await Promise.all([
        person.api.brain.read(),
        person.api.brain.openGaps(),
      ]);
      return {
        read: ours.map(
          (gap) => read.gaps.find(({ id }) => id === gap)?.signedAs
        ),
        inbox: inbox.filter(({ id }) => ours.includes(id)),
      };
    };
    const told = { several: await toldOf(several), twice: await toldOf(twice) };

    await several.api.brain.answerGap(finance.ids.gap, "About 400.");
    await several.api.brain.answerGap(sales.ids.gap, "About 40.");
    await twice.api.brain.answerGap(audit.ids.gap, "Once a year.");
    const { gaps } = await reader.api.brain.read();

    expect({
      told,
      answeredAs: ours.map(
        (gap) => gaps.find(({ id }) => id === gap)?.answeredAs
      ),
    }).toStrictEqual({
      told: {
        // Nobody asked them, so their inbox lists none: the brain they
        // read tells them all the same, on every open question.
        several: {
          read: [
            { role: "Head of finance", onlyHolder: true },
            // Two titles, neither the question's: no role.
            { onlyHolder: false },
            { onlyHolder: false },
          ],
          inbox: [],
        },
        twice: {
          read: [
            { role: "Auditor", onlyHolder: true },
            { role: "Auditor", onlyHolder: true },
            { role: "Auditor", onlyHolder: true },
          ],
          inbox: [],
        },
      },
      answeredAs: ["Head of finance", undefined, "Auditor"],
    });
  });

  it("are never answered by Grasp's staff, who aren't told how an answer would be signed nor listed any to answer", async () => {
    const admin = await signedInApi(idp, "admin");
    const { ids, records } = gapRecords(unique());
    await admin.api.brain.addRecords(records);
    const { core } = await openRpc(
      await signedIn(idp, "grasp-staff", staffPerson())
    );
    const staff = core.authenticate();

    const answered = await outcome(staff.brain.answerGap(ids.gap, "Yes."));
    const [{ gaps }, inbox] = await Promise.all([
      staff.brain.read(),
      staff.brain.openGaps(),
    ]);

    expect({
      answered,
      inbox,
      gap: gaps.find(({ id }) => id === ids.gap),
    }).toStrictEqual({
      answered: "role.forbidden",
      // Theirs to answer from an inbox: none.
      inbox: [],
      gap: {
        id: ids.gap,
        question: "How many invoices come in a month?",
        owner: "Head of finance",
        sourceId: ids.source,
        about: [ids.candidate],
        step: "notAsked",
      },
    });
  });

  it("are removed by the company's admins alone, with who gave them and their role, the gap read as an answer removed, and audited", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const { ids, records } = gapRecords(unique());
    await admin.api.brain.addRecords(records);
    await staffListOf(admin, [member, "Head of finance"]);
    await member.api.brain.answerGap(ids.gap, "Ask Ann, she knows.");

    const byMember = await outcome(member.api.brain.redactGapAnswer(ids.gap));
    let redacted: unknown;
    const events = await auditedDuring(async () => {
      redacted = await admin.api.brain.redactGapAnswer(ids.gap);
    });
    const [asMember, asAdmin] = await Promise.all([
      member.api.brain.read(),
      admin.api.brain.read(),
    ]);
    const gap = asMember.gaps.find(({ id }) => id === ids.gap);

    expect({
      byMember,
      redacted,
      gap,
      admin: asAdmin.gaps.find(({ id }) => id === ids.gap),
      events: events
        .filter(({ action }) => action.startsWith("brain.gap"))
        .map(({ action, target }) => ({ action, target })),
    }).toStrictEqual({
      byMember: "role.forbidden",
      redacted: gap,
      gap: {
        id: ids.gap,
        question: "How many invoices come in a month?",
        owner: "Head of finance",
        sourceId: ids.source,
        about: [ids.candidate],
        step: "answerRemoved",
        closedAt: new Date().toISOString().slice(0, 10),
      },
      admin: gap,
      events: [
        {
          action: "brain.gap.redacted",
          target: { type: "brain_gap", id: ids.gap },
        },
      ],
    });
  });

  it("keep their answer, its role and who gave it once that person left, and only the answer, unsigned, once they are erased", async () => {
    const admin = await signedInApi(idp, "admin");
    const leaver = await signedInApi(idp, "user");
    const tag = unique();
    const { ids, records } = gapRecords(tag);
    await admin.api.brain.addRecords(records);
    await staffListOf(admin, [leaver, "Head of finance"]);
    await leaver.api.brain.answerGap(ids.gap, `Ask the office, ${tag}.`);
    const { name } = await leaver.api.whoami();
    /** What the admin reads of the gap's answer: its words, role and name. */
    const answerNow = async () => {
      const read = await admin.api.brain.read();
      const gap = read.gaps.find(({ id }) => id === ids.gap);
      return {
        answer: gap?.answer,
        answeredAs: gap?.answeredAs,
        answeredBy: gap?.answeredBy,
      };
    };

    await admin.api.members.remove(leaver.userId);
    const left = await answerNow();
    await admin.api.members.erase(leaver.userId, String(leaver.person.name));
    const erased = await answerNow();

    expect({ left, erased }).toStrictEqual({
      // Gone from the company, they are still who answered.
      left: {
        answer: `Ask the office, ${tag}.`,
        answeredAs: "Head of finance",
        answeredBy: name,
      },
      // A role one person held would still point at them.
      erased: {
        answer: `Ask the office, ${tag}.`,
        answeredAs: undefined,
        answeredBy: undefined,
      },
    });
  });
});
