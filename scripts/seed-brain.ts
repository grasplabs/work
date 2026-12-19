/**
 * `vp run seed:brain`: fills a fresh local stack (`vp run dev`) with the
 * Brain of Kestrelbrook Logistics (scripts/seed/brain-company.ts), a
 * made-up freight forwarder, so the Brain's map and its pages (`/brain`,
 * what `brain.read` gives) have something to show: the board's vision and
 * goals, four groups of teams with their pieces of work, what was said
 * about each, the tools, the questions still open, asked, answered and
 * closed, and what came in. A demo for looking at those pages; the rest of
 * the product stays as a fresh stack has it, but for the admin's five
 * draft workflows that serve the goals.
 *
 * Everything an API does goes through core's API as the person who would
 * do it: the admin names the company, confirms the staff list, adds the
 * Brain's records (scripts/seed/brain-records.ts), asks and closes
 * questions, and creates the workflows and links them to the goals they
 * serve; the people who hold a question's role answer it.
 *
 * Written straight into the local state is only what no API can do on a
 * stack without a model or weeks gone by:
 *
 * - the admin's and the answerers' full names, as the fake IdP names
 *   people by their address;
 * - the kickoff's reading, which Stephen makes from a transcript through
 *   the model gateway, and from which the Brain has the vision;
 * - when links went out and who finished an interview, weeks ago, with
 *   one person per team who approved two lines: one shared as how their
 *   team works, what makes a team's results show at all, and one counted
 *   only anonymously, marked as already put into the company's opinions;
 * - the teams' claims, the drawings of their work and the company's
 *   opinions, which the onboarding makes from interviews with a model;
 * - the groups of teams, which Grasp alone arranges, with a model.
 *
 * Those claims, drawings and opinions rest on those interviews, as the
 * onboarding's own do: saving the staff list unchanged keeps every one.
 * Changing, withdrawing or deleting an interview, moving or removing a
 * teller, or switching a team off takes down what rested on it. A drawing
 * is of a piece of work the onboarding found itself, which the Brain
 * shows on its team's page: none of the pieces of work the admin adds
 * carries one, as a record can't name a drawn workflow (`candidate` in
 * @grasp-os/shared/brain-records).
 *
 * What it leaves empty beyond those pages:
 *
 * - The Brain the agent reads (Brain › Memories, a chat's recall) gets
 *   none of the kickoff, claims, drawings or opinions written here: the
 *   onboarding hands each over as it makes it, and these weren't made.
 * - The drawn pieces of work have the seed's own ids and no piece of work
 *   in the onboarding's team maps (`works`), so asking more people about
 *   one (`brain.askMorePeople`) answers that it isn't found, and the
 *   opportunities count nothing by workflow.
 * - The admin's own pages for the onboarding (/setup): no plan, no
 *   tallies.
 *
 * It fills a fresh stack only, never one seeded with `vp run seed` or
 * `vp run seed:onboarding`: both save a staff list of their own company,
 * and the Brain's records are never written over. To start over, stop
 * `vp run dev`, delete `apps/core/.wrangler/state`, and start it again.
 * Like the other seeds, it only ever reaches localhost
 * (scripts/seed/local.ts).
 */
import type { DatabaseSync } from "node:sqlite";

import {
  brainGapErrors,
  brainRecordErrors,
  companyOpinionIdPrefix,
  onboardingIdPrefix,
} from "@grasp-os/shared/brain-records";
import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  factRevision,
  interviewProgressSchema,
  onlyForAsking,
  participationNotice,
  readBackOrder,
} from "@grasp-os/shared/interview-links";
import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import { canonicalJson } from "@grasp-os/shared/json";
import { visionFields } from "@grasp-os/shared/kickoff";
import { onboardingErrors } from "@grasp-os/shared/onboarding";
import { organizationErrors } from "@grasp-os/shared/organization";

import { localStaff } from "../apps/core/test/sign-in-config.ts";
import {
  admin,
  claims,
  companyName,
  drawingRecord,
  drawings,
  groups,
  members,
  opinions,
  reading,
  roster,
  sponsor,
  tellerLines,
  teams,
} from "./seed/brain-company.ts";
import type { Member, TeamKey } from "./seed/brain-company.ts";
import {
  brainRecords,
  gapFates,
  goalLinks,
  inCalls,
  nightShiftId,
  servingWorkflows,
  signingIn,
} from "./seed/brain-records.ts";
import { localD1, localObject, sessionOf } from "./seed/local.ts";
import type { Session } from "./seed/local.ts";

const dayMs = 24 * 60 * 60 * 1000;

/** The day `daysAgo` days back (UTC), as `YYYY-MM-DD`. */
const day = (daysAgo: number): string =>
  new Date(Date.now() - daysAgo * dayMs).toISOString().slice(0, 10);

/** `hour` o'clock on the day `daysAgo` days back, as ISO 8601. */
const at = (daysAgo: number, hour = 12): string =>
  `${day(daysAgo)}T${String(hour).padStart(2, "0")}:00:00.000Z`;

/** How long ago the kickoff was, in days: before every interview. */
const kickoffDaysAgo = 45;

/** How long ago the leads' links went out, and everyone else's. */
const leadsAskedDaysAgo = 38;
const othersAskedDaysAgo = 26;

/** A transcript long enough to be a conversation, made of what the reading quotes. */
const transcript = visionFields
  .map((field) => `${sponsor}: ${reading.fields[field]?.quote ?? ""}`)
  .join("\n\n");

/** Runs `write` on a local database in one transaction, then lets go of it. */
const inTransaction = (
  db: DatabaseSync,
  write: (db: DatabaseSync) => void
): void => {
  try {
    db.exec("BEGIN");
    write(db);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
};

/** Gives each of `people` their full name: the fake IdP names people by their address's first word. */
const nameThem = (people: { userId: string; name: string }[]): void => {
  inTransaction(localD1("workflow_resource_runs"), (core) => {
    const rename = core.prepare("UPDATE users SET name = ? WHERE id = ?");
    for (const { userId, name } of people) {
      rename.run(name, userId);
    }
  });
};

/**
 * The id of the source that stands for all of a team's interviews, as
 * core gives it (apps/core/src/onboarding/brain-intake.ts, `intakeIds`):
 * what a drawing names as where it came from. Made here the same way, as
 * that module reaches Worker-only ones (`cloudflare:` imports, through
 * its drawing's model) that a script can't load.
 */
const interviewsSourceOf = async (teamId: string): Promise<string> => {
  const hash = await sha256Hex(teamId);
  return `${onboardingIdPrefix}src-${hash.slice(0, 32)}`;
};

/**
 * The receipt of a read-back, as core gives it (onboarding/store.ts,
 * `receiptOf`): from exactly the fact revisions approved.
 */
const receiptOf = async (
  approved: readonly { id: string; revision: string }[]
): Promise<string> => {
  const hash = await sha256Hex(
    approved
      .map(({ id, revision }) => `${id}\u0000${revision}`)
      .toSorted()
      .join("\u0001")
  );
  return `rb-${hash.slice(0, 32)}`;
};

/** An interview finished and read back, holding the teller's lines. */
const finishedInterview = (startedAt: string): InterviewProgress =>
  interviewProgressSchema.parse({
    person: "completed",
    told: true,
    mode: "type",
    lines: [],
    facts: tellerLines,
    phase: "readback",
    wants: "end",
    startedAt: Date.parse(startedAt),
    confirmed: tellerLines.length,
    readBack: readBackOrder,
    adding: false,
    addedAt: 0,
  });

/**
 * The company's opinions, in the onboarding's store: an opinion rests on
 * five people or more across teams, here every team's teller (`marks`'
 * keys). Each teller's lines are marked as the ones the opinions were put
 * together from (`marks`), so core sees nothing new to put together.
 */
const writeOpinions = (
  db: DatabaseSync,
  marks: ReadonlyMap<string, string>
): void => {
  const merged = db.prepare(
    "INSERT OR REPLACE INTO opinion_people (person, merged_from, run_from) VALUES (?, ?, NULL)"
  );
  for (const [person, mark] of marks) {
    merged.run(person, mark);
  }
  const opinion = db.prepare(
    "INSERT OR REPLACE INTO brain_opinions (source, record, kind, text, at, erase) VALUES (?, ?, ?, ?, ?, 0)"
  );
  const backs = db.prepare(
    "INSERT OR REPLACE INTO opinion_backers (record, person) VALUES (?, ?)"
  );
  for (const [index, { kind, text }] of opinions.entries()) {
    const record = `seed-opinion-${index + 1}`;
    opinion.run(record, record, kind, text, day(13));
    for (const person of marks.keys()) {
      backs.run(record, person);
    }
  }
};

/**
 * What the interviews left in the onboarding's own store, written as the
 * onboarding keeps it: the links, who finished, each team's teller with
 * the lines they approved (`tellerLines`), each lead's map marked as drawn from
 * their interview as it stands, and the claims, drawings and opinions
 * with whom each rests on.
 */
const writeInterviews = async (
  teamIds: ReadonlyMap<TeamKey, string>
): Promise<void> => {
  const everyone = members();
  const approved = await Promise.all(
    tellerLines.map(async (line) => ({
      id: line.id,
      revision: await factRevision(line),
    }))
  );
  const receipt = await receiptOf(approved);
  const tellers = new Map<TeamKey, Member>();
  const talked: (Member & { daysAgo: number })[] = [];
  for (const team of teams) {
    const [lead, ...others] = everyone.filter(
      (person) => person.team === team.key
    );
    if (lead !== undefined && team.leadTalkedDaysAgo !== undefined) {
      talked.push({ ...lead, daysAgo: team.leadTalkedDaysAgo });
    }
    // Everyone else talked over two weeks, the weeks before last: enough
    // in each for the Brain to count the week's interviews.
    for (const [index, person] of others
      .slice(0, team.othersTalked)
      .entries()) {
      talked.push({ ...person, daysAgo: 14 + (index % 2) * 7 });
    }
    const [teller] = others.slice(0, team.othersTalked);
    if (teller !== undefined) {
      tellers.set(team.key, teller);
    }
  }
  // What each teller left only counted anonymously, as core reads and
  // marks it (onboarding/store.ts, `#anonymousLines`, `linesMark`).
  const anonymous = tellerLines.flatMap(({ tag, share, record }) =>
    share === "team" || onlyForAsking(tag, "own") ? [] : [record]
  );
  const marks = new Map<string, string>();
  for (const teller of tellers.values()) {
    marks.set(
      teller.id,
      // oxlint-disable-next-line no-await-in-loop -- a hash each
      await sha256Hex(canonicalJson([teller.id, anonymous.toSorted()]))
    );
  }
  const sources = new Map<TeamKey, string>();
  for (const [key, id] of teamIds) {
    // oxlint-disable-next-line no-await-in-loop -- a hash each
    sources.set(key, await interviewsSourceOf(id));
  }
  const teamId = (key: TeamKey): string => {
    const id = teamIds.get(key);
    if (id === undefined) {
      throw new Error(`No team ${key} on the staff list`);
    }
    return id;
  };
  /** Who a claim or a drawing of `key` rests on: the team's teller. */
  const tellerOf = (key: TeamKey): Member => {
    const teller = tellers.get(key);
    if (teller === undefined) {
      throw new Error(`Nobody in ${key} told its work`);
    }
    return teller;
  };

  inTransaction(localObject("Onboarding", "onboarding", "1"), (db) => {
    const link = db.prepare(
      "INSERT INTO links (person, sent_at, opened_at, led_team) VALUES (?, ?, ?, ?) ON CONFLICT (person) DO UPDATE SET sent_at = excluded.sent_at, opened_at = excluded.opened_at, led_team = excluded.led_team"
    );
    for (const person of everyone) {
      const asked = person.lead ? leadsAskedDaysAgo : othersAskedDaysAgo;
      link.run(
        person.id,
        at(asked, 9),
        talked.some(({ id }) => id === person.id) ? at(asked, 14) : null,
        person.lead ? teamId(person.team) : null
      );
    }
    // The team told as the first of those links went out: core reads
    // told from it alone (`#told`).
    db.prepare(
      "INSERT INTO onboarding (id, told_at) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET told_at = coalesce(onboarding.told_at, excluded.told_at)"
    ).run(at(Math.max(leadsAskedDaysAgo, othersAskedDaysAgo), 9));

    // Each interview finished, agreed to, and drawn from as it stands, so
    // nothing waits for a model to draw it.
    const state = db.prepare(
      "INSERT OR REPLACE INTO interview_states (person, kind, lead_of, told_in, started_at, completed_at, agreed_at, drawn_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const mapped = db.prepare(
      "UPDATE teams SET mapped_from = ?, mapped_at = ? WHERE id = ?"
    );
    for (const person of talked) {
      const started = at(person.daysAgo, 10);
      const done = at(person.daysAgo, 11);
      state.run(
        person.id,
        person.lead ? "lead" : "own",
        person.lead ? teamId(person.team) : null,
        teamId(person.team),
        started,
        done,
        done,
        `${done}|0`,
        done
      );
      if (person.lead) {
        mapped.run(`${started}|0`, done, teamId(person.team));
      }
    }

    // The tellers: they agreed to take part, and to their lines: one
    // shared as how their team works, one left only counted anonymously.
    const takesPart = db.prepare(
      "INSERT OR REPLACE INTO participations (person, notice, purpose, audience, at) VALUES (?, ?, ?, ?, ?)"
    );
    const interview = db.prepare(
      "INSERT OR REPLACE INTO interviews (person, progress, updated_at, revisions) VALUES (?, ?, ?, ?)"
    );
    const readback = db.prepare(
      "INSERT OR REPLACE INTO readbacks (person, receipt, at) VALUES (?, ?, ?)"
    );
    const approval = db.prepare(
      "INSERT OR REPLACE INTO approvals (person, fact, revision, receipt, at) VALUES (?, ?, ?, ?, ?)"
    );
    for (const teller of tellers.values()) {
      const said = talked.find(({ id }) => id === teller.id);
      const started = at(said?.daysAgo ?? 14, 10);
      const done = at(said?.daysAgo ?? 14, 11);
      takesPart.run(
        teller.id,
        participationNotice.version,
        participationNotice.purpose,
        participationNotice.audience,
        started
      );
      interview.run(
        teller.id,
        JSON.stringify(finishedInterview(started)),
        done,
        JSON.stringify(
          Object.fromEntries(approved.map(({ id, revision }) => [id, revision]))
        )
      );
      readback.run(teller.id, receipt, done);
      for (const { id, revision } of approved) {
        approval.run(teller.id, id, revision, receipt, done);
      }
    }

    const rests = db.prepare(
      "INSERT OR REPLACE INTO brain_sent (record, type, team, person) VALUES (?, ?, ?, ?)"
    );
    const claim = db.prepare(
      "INSERT OR REPLACE INTO brain_claims (source, record, team, kind, text, erase) VALUES (?, ?, ?, ?, ?, 0)"
    );
    for (const [index, { team, kind, text }] of claims.entries()) {
      const record = `${onboardingIdPrefix}st-seed-${index + 1}`;
      claim.run(`seed-claim-${index + 1}`, record, teamId(team), kind, text);
      rests.run(record, "statement", teamId(team), tellerOf(team).id);
    }

    const drawing = db.prepare(
      "INSERT OR REPLACE INTO brain_drawings (source, record, workflow, team, name, local, drawing, at, erase) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)"
    );
    for (const seed of drawings) {
      const workflowId = `${onboardingIdPrefix}wf-seed-${seed.key}`;
      const record = drawingRecord(seed, {
        workflowId,
        sourceId: sources.get(seed.team) ?? "",
        date: day(20),
      });
      drawing.run(
        `seed-drawing-${seed.key}`,
        record.id,
        workflowId,
        teamId(seed.team),
        seed.name,
        seed.local,
        JSON.stringify(record),
        at(20)
      );
      rests.run(
        record.id,
        "workflowVersion",
        teamId(seed.team),
        tellerOf(seed.team).id
      );
    }

    writeOpinions(db, marks);
  });
};

/**
 * The groups of teams, kept as an arrangement of Grasp's is: the groups,
 * and the set as saved, by which core knows every team was placed and
 * asks no model to arrange them.
 */
const writeGroups = (teamIds: ReadonlyMap<TeamKey, string>): void => {
  const arranged = groups.map(({ id, name, teams: inGroup }) => ({
    id,
    name,
    teamIds: inGroup.map((key) =>
      key === "night" ? nightShiftId : (teamIds.get(key) ?? "")
    ),
  }));
  inTransaction(localD1("brain_team_groups"), (core) => {
    const savedAt = Date.now();
    core.prepare("DELETE FROM brain_team_groups").run();
    const group = core.prepare(
      "INSERT INTO brain_team_groups (id, name, team_ids, position, saved_at) VALUES (?, ?, ?, ?, ?)"
    );
    for (const [
      position,
      { id, name, teamIds: inGroup },
    ] of arranged.entries()) {
      group.run(id, name, JSON.stringify(inGroup), position, savedAt);
    }
    core
      .prepare(
        "INSERT INTO brain_team_group_saves (id, saved_at, before, after) VALUES (?, ?, '[]', ?)"
      )
      .run(crypto.randomUUID(), savedAt, JSON.stringify(arranged));
  });
};

/** Does to each question what became of it, as the person who would. */
const settleGaps = async (
  adminSession: Session,
  byJob: ReadonlyMap<string, Session>
): Promise<void> => {
  const answerAs = async (
    job: string,
    gap: string,
    answer: string
  ): Promise<void> => {
    const session = byJob.get(job);
    if (session === undefined) {
      throw new Error(`Nobody signed in holds the job ${job}`);
    }
    await session.api.brain.answerGap(gap, answer);
  };
  for (const fate of gapFates) {
    if (fate.does === "ask") {
      // oxlint-disable-next-line no-await-in-loop -- one question at a time
      await adminSession.api.brain.askAboutGap(fate.gap);
    } else if (fate.does === "close") {
      // oxlint-disable-next-line no-await-in-loop -- one question at a time
      await adminSession.api.brain.closeGap(fate.gap);
    } else {
      // oxlint-disable-next-line no-await-in-loop -- one question at a time
      await answerAs(fate.by, fate.gap, fate.answer);
      if (fate.does === "redact") {
        // oxlint-disable-next-line no-await-in-loop -- one question at a time
        await adminSession.api.brain.redactGapAnswer(fate.gap);
      }
    }
  }
};

/**
 * The admin's workflows, each created as a draft, as one started in chat
 * is, and linked to the goals it serves. Returns how many links it added.
 */
const linkGoals = async (adminSession: Session): Promise<number> => {
  const { brain, workflowResources } = adminSession.api;
  const ids = new Map<string, string>();
  for (const { name, title } of servingWorkflows) {
    // oxlint-disable-next-line no-await-in-loop -- one workflow at a time
    const created = await workflowResources.create(name, title);
    ids.set(name, created.id);
  }
  const { added } = await brain.addRecords(
    goalLinks({
      workflow: (name) => {
        const id = ids.get(name);
        if (id === undefined) {
          throw new Error(`No workflow ${name} was created`);
        }
        return id;
      },
      day,
    })
  );
  return added;
};

const main = async (): Promise<void> => {
  const adminSession = await sessionOf(admin.email);
  const staff = await sessionOf(localStaff, { providerId: "grasp-staff" });
  const others: Session[] = [];
  try {
    const { brain, onboarding, organization } = adminSession.api;
    const [view, before] = await Promise.all([onboarding.view(), brain.read()]);
    if (
      view.roster !== null ||
      view.plan !== null ||
      before.sources.length > 0 ||
      before.goals.length > 0
    ) {
      throw new Error(
        "This stack isn't fresh: it has a staff list, a plan or a Brain already, from `vp run seed`, `vp run seed:onboarding` or an earlier run of this seed. Stop `vp run dev`, delete apps/core/.wrangler/state, start it again and seed it with this alone."
      );
    }

    const { name } = await organization.get();
    if (name !== companyName) {
      await organization.update({ name: companyName });
    }

    // Who works where, confirmed: core gives each team its id, in the
    // list's order.
    const given = roster();
    const { roster: company } = await onboarding.confirmRoster(given);
    if (company === null) {
      throw new Error("The staff list wasn't kept");
    }
    const teamIds = new Map(
      teams.map(({ key }, index) => [key, company.teams[index]?.id ?? ""])
    );

    // The kickoff, read: the Brain's vision, and the source the goals name.
    inTransaction(localObject("Onboarding", "onboarding", "1"), (db) => {
      db.prepare(
        "INSERT OR REPLACE INTO kickoff (id, at, by, file_name, transcript, reading, answers) VALUES (1, ?, ?, ?, ?, ?, '{}')"
      ).run(
        at(kickoffDaysAgo, 10),
        `staff:${staff.userId}`,
        "kestrelbrook-kickoff.vtt",
        transcript,
        JSON.stringify(reading)
      );
    });

    // Whoever holds a job a question is asked of, or answers one, signs
    // in: the first on the staff list with that job.
    const everyone = members();
    const byJob = new Map<string, Session>();
    for (const job of signingIn) {
      const person = everyone.find(({ title }) => title === job);
      if (person === undefined) {
        throw new Error(`Nobody on the staff list is a ${job}`);
      }
      // oxlint-disable-next-line no-await-in-loop -- one sign-in at a time
      const session = await sessionOf(person.email);
      others.push(session);
      byJob.set(job, session);
      nameThem([{ userId: session.userId, name: person.name }]);
    }
    nameThem([{ userId: adminSession.userId, name: admin.name }]);

    const records = brainRecords({
      team: (key) => teamIds.get(key) ?? "",
      day,
    });
    let added = 0;
    for (const call of inCalls(records)) {
      // oxlint-disable-next-line no-await-in-loop -- in order: a record names only what came before it
      const kept = await brain.addRecords(call);
      added += kept.added;
    }
    await settleGaps(adminSession, byJob);
    const linked = await linkGoals(adminSession);

    await writeInterviews(teamIds);
    writeGroups(teamIds);

    const filled = await brain.read();
    const shown = (prefix: string): number =>
      filled.statements.filter(
        ({ id, sourceId }) =>
          id.startsWith(prefix) &&
          filled.sources.some((source) => source.id === sourceId)
      ).length;
    const claimsShown = shown(`${onboardingIdPrefix}claim-`);
    const linksShown = filled.goals.reduce(
      (sum, { workflows }) => sum + workflows.length,
      0
    );
    if (
      linksShown !== linked ||
      filled.teamGroups.length !== groups.length ||
      filled.workflows.length !== drawings.length ||
      claimsShown !== claims.length ||
      shown(companyOpinionIdPrefix) !== opinions.length
    ) {
      throw new Error(
        `The Brain doesn't show what the seed added: ${linksShown} of ${linked} goal links, ${filled.teamGroups.length} of ${groups.length} groups, ${filled.workflows.length} of ${drawings.length} drawings, ${claimsShown} of ${claims.length} claims, ${shown(companyOpinionIdPrefix)} of ${opinions.length} opinions. Is \`vp run dev\` running from this checkout?`
      );
    }
    console.info(
      `${companyName}'s Brain: ${added + linked} records added; ${filled.teams.length} teams in ${filled.teamGroups.length} groups, ${filled.goals.length} goals served by ${servingWorkflows.length} workflows, ${filled.candidates.length} pieces of work, ${filled.statements.length} statements, ${filled.tools.length} tools, ${filled.gaps.length} questions, ${filled.sources.length} sources, ${filled.workflows.length} pieces of work drawn from the interviews.`
    );
    console.info(
      `Sign in at http://localhost:5173 as ${admin.email} (${admin.name}, the company's admin) and open /brain.`
    );
  } finally {
    adminSession.close();
    staff.close();
    for (const session of others) {
      session.close();
    }
  }
};

try {
  await main();
} catch (error) {
  const coded =
    brainRecordErrors.codeOf(error) ??
    brainGapErrors.codeOf(error) ??
    onboardingErrors.codeOf(error) ??
    organizationErrors.codeOf(error);
  console.error(
    `The seed stopped${coded === undefined ? "" : ` (${coded})`}: ${error instanceof Error ? error.message : String(error)}`
  );
  process.exitCode = 1;
}
