/**
 * `vp run seed`: fills the local stack `vp run dev` runs with the
 * prototype's demo company, Noordkade Finance (scripts/seed/company.ts),
 * so every page has something to show and shows what the prototype does:
 * the company's name, people in teams and roles, the onboarding's roster and plan, the
 * prototype's Apps with the workflows core can run, 30 days of their
 * runs, a page over each App's own records (scripts/seed/pages.ts),
 * the Brain's uploads, instruction files and skills
 * (scripts/seed/brain.ts), and chats. Run it while `vp run dev` runs.
 *
 * Everything goes through core's API as the person who would do it, signed
 * in through the local fake IdP; only what no API does is written into the
 * local state directly: people's full names and when they joined, the
 * runs' times (scripts/seed/runs.ts), when the onboarding's plan began,
 * and chat transcripts (scripts/seed/chats.ts).
 *
 * It only ever reaches localhost, and stops unless core there signs people
 * in through the fake IdP, which only a local stack does
 * (scripts/seed/local.ts). It can run again: it adds what is missing and
 * leaves the rest, and gives an App runs only while it has none. To
 * start over, stop `vp run dev`, delete `apps/core/.wrangler/state`, and
 * start it again.
 */
import { definitionText as appDefinitionText } from "@grasp-os/runtime/definition";
import type { AppDefinition } from "@grasp-os/runtime/definition";
import { appErrors } from "@grasp-os/shared/apps";
import {
  brainSourceErrors,
  brainUploadErrors,
} from "@grasp-os/shared/brain-sources";
import { instructionFileErrors } from "@grasp-os/shared/instruction-files";
import { onboardingErrors, planDays } from "@grasp-os/shared/onboarding";
import { organizationErrors } from "@grasp-os/shared/organization";
import { skillErrors } from "@grasp-os/shared/skills";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { z } from "zod";

import { appDefinition, appFiles } from "./seed/app-files.ts";
import { apps, decisionResponse } from "./seed/apps.ts";
import type { AppSeed, WorkflowSeed } from "./seed/apps.ts";
import { confirmAnsweredBy, seedBrain } from "./seed/brain.ts";
import { chats, writeTranscript } from "./seed/chats.ts";
import { companyName, people, roster, teamNames } from "./seed/company.ts";
import type { Person, PersonKey, TeamName } from "./seed/company.ts";
import { definitionText } from "./seed/definitions.ts";
import {
  authCall,
  localD1,
  localObject,
  localObjectFile,
  sessionOf,
  signInAs,
} from "./seed/local.ts";
import type { Session } from "./seed/local.ts";
import { accrualsCsv, boardCsv, boards } from "./seed/pages.ts";
import type { Board } from "./seed/pages.ts";
import { projects } from "./seed/projects.ts";
import { seedRuns } from "./seed/runs.ts";
import { appTriggers, ownWorkflows, triggerOf } from "./seed/workflows.ts";
import type { OwnWorkflowSeed, TriggerSeed } from "./seed/workflows.ts";

const dayMs = 24 * 60 * 60 * 1000;

/** Sign-ins at once: more keep the local core too busy (e2e/people.ts). */
const signInsAtOnce = 4;

const [admin] = people;

const core = localD1("workflow_resource_runs");

/** Runs `work` for each item, `limit` at a time, keeping their order. */
const mapLimited = async <T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>
): Promise<R[]> => {
  const results: R[] = [];
  for (let index = 0; index < items.length; index += limit) {
    results.push(
      // oxlint-disable-next-line no-await-in-loop -- one batch at a time
      ...(await Promise.all(items.slice(index, index + limit).map(work)))
    );
  }
  return results;
};

/** A team, as Better Auth's organization plugin returns it. */
const teamSchema = z.object({ id: z.string(), name: z.string() });

/**
 * The teams, each with its people (their user IDs by email), created
 * through Better Auth as an admin does.
 */
const seedTeams = async (
  adminSession: Session,
  userIds: ReadonlyMap<string, string>
): Promise<Map<TeamName, string>> => {
  const existing = z
    .array(teamSchema)
    .parse(await authCall(adminSession, "/organization/list-teams"));
  const ids = new Map<TeamName, string>();
  for (const name of teamNames) {
    const found = existing.find((team) => team.name === name);
    const team =
      found ??
      teamSchema.parse(
        // oxlint-disable-next-line no-await-in-loop -- one team at a time
        await authCall(adminSession, "/organization/create-team", { name })
      );
    ids.set(name, team.id);
  }
  const inTeam = core.prepare(
    "SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?"
  );
  for (const person of people satisfies readonly Person[]) {
    const userId = userIds.get(person.email) ?? "";
    for (const name of person.teams) {
      const teamId = ids.get(name);
      if (teamId !== undefined && inTeam.get(teamId, userId) === undefined) {
        // oxlint-disable-next-line no-await-in-loop -- one change at a time
        await authCall(adminSession, "/organization/add-team-member", {
          teamId,
          userId,
        });
      }
    }
  }
  return ids;
};

/**
 * Signs everyone in, which makes them members, then gives them their
 * names, roles, join dates and teams. Sessions open once all of that is
 * set, so each acts as who they are now.
 */
const seedPeople = async (): Promise<{
  sessions: Map<PersonKey, Session>;
  teams: Map<TeamName, string>;
}> => {
  // The admin first, the stack's configured admin anyway: signing in
  // refuses anything but a local stack, and nobody else signs in until
  // the stack is known to be this checkout's.
  const adminSession = await sessionOf(admin.email);
  let teams: Map<TeamName, string>;
  try {
    // The state this checkout's `vp run dev` keeps is the one that answers.
    if (
      core
        .prepare("SELECT 1 FROM users WHERE id = ?")
        .get(adminSession.userId) === undefined
    ) {
      throw new Error(
        "The core answering at localhost doesn't keep its state in this checkout: run the seed from the checkout `vp run dev` runs from."
      );
    }
    await mapLimited(people, signInsAtOnce, async ({ email }) => {
      await signInAs(email);
    });
    const members = await adminSession.api.members.list();
    for (const person of people satisfies readonly Person[]) {
      const member = members.find(({ email }) => email === person.email);
      if (member === undefined) {
        throw new Error(`${person.email} signed in but isn't a member`);
      }
      if (member.role !== person.role) {
        // oxlint-disable-next-line no-await-in-loop -- one change at a time
        await adminSession.api.members.setRole(member.userId, person.role);
      }
      // The fake IdP names people by their email's first word, and they
      // all joined just now.
      core
        .prepare("UPDATE users SET name = ? WHERE id = ?")
        .run(person.name, member.userId);
      core
        .prepare("UPDATE members SET created_at = ? WHERE user_id = ?")
        .run(Date.now() - person.joinedDaysAgo * dayMs, member.userId);
    }
    teams = await seedTeams(
      adminSession,
      new Map(members.map(({ email, userId }) => [email, userId]))
    );
  } finally {
    adminSession.close();
  }
  const sessions = await mapLimited(
    people,
    signInsAtOnce,
    async (person) => [person.key, await sessionOf(person.email)] as const
  );
  return { sessions: new Map(sessions), teams };
};

const sessionFor = (
  sessions: ReadonlyMap<PersonKey, Session>,
  key: PersonKey
): Session => {
  const session = sessions.get(key);
  if (session === undefined) {
    throw new Error(`Nobody signed in as ${key}`);
  }
  return session;
};

/**
 * Writes `definition` and `changes` into App `app`'s draft over
 * `revision`, the one read, and publishes it as its owner: live, the
 * people it is shared with use it.
 */
const publishSeeded = async (
  owner: Session,
  app: string,
  revision: number,
  changes: Record<string, string>,
  definition: AppDefinition
): Promise<void> => {
  const subject = { kind: "app", id: app } as const;
  const whole: unknown = JSON.parse(appDefinitionText(definition));
  const defined = await owner.api.apps.define(app, revision, {
    op: "setDefinition",
    definition: whole,
  });
  if (!defined.ok) {
    throw new Error(defined.problem);
  }
  // The definition was the write after `revision`.
  const drafted = await owner.api.drafts.write(subject, revision + 1, changes);
  await owner.api.drafts.publish(subject, drafted.revision);
};

/**
 * The records of an App's board, and its accruals if it keeps them, each
 * table imported by its owner while it has none: a seed that stopped
 * between two imports imports the rest when it runs again.
 */
const seedBoardRecords = async (
  owner: Session,
  app: string,
  board: Board
): Promise<void> => {
  const { currentVersion } = await owner.api.apps.get(app);
  if (currentVersion === null) {
    return;
  }
  const imports = [
    { table: board.table, ...boardCsv(board) },
    ...(board.accruals === undefined
      ? []
      : [{ table: "accruals", ...accrualsCsv(board) }]),
  ];
  for (const { table, csv, mapping } of imports) {
    // oxlint-disable-next-line no-await-in-loop -- one table at a time
    const { records } = await owner.api.apps.data.records(
      app,
      table,
      currentVersion,
      null
    );
    if (records.length > 0) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one table at a time
    const result = await owner.api.apps.data.import(app, table, {
      version: currentVersion,
      csv,
      mapping,
    });
    if (!result.ok) {
      throw new Error(
        `${table} didn't import: ${result.errors.map(({ message }) => message).join("; ")}`
      );
    }
  }
};

/** A workflow's name in the organization, as an error says it is taken. */
const isTaken = (error: unknown): boolean =>
  workflowResourceErrors.codeOf(error) === "workflow.name_taken";

/**
 * An App's workflow, as an independent workflow of its owner's: its
 * version 1 published from the seed's definition; for one
 * that asks a decision, its decision contract published by an admin, its
 * binding approved for the team that answers it, and its person parameter
 * set to that team; shared with the App's teams. Returns its ID.
 * Found by name when seeded before: left as it is once it has a version,
 * and set up from its publication on when a seed stopped before that.
 */
const seedWorkflow = async (
  workflow: WorkflowSeed,
  appSeed: AppSeed,
  sessions: ReadonlyMap<PersonKey, Session>,
  teams: ReadonlyMap<TeamName, string>
): Promise<string> => {
  const adminSession = sessionFor(sessions, admin.key);
  const owner = sessionFor(sessions, workflow.owner ?? appSeed.owner);
  const resources = owner.api.workflowResources;
  const listed = await adminSession.api.workflowResources.list();
  const found = listed.find(({ name }) => name === workflow.id);
  const published =
    found === undefined
      ? []
      : await owner.api.versions.list({ kind: "workflow", id: found.id });
  if (found !== undefined && published.length > 0) {
    return found.id;
  }
  let created: { id: string; name: string };
  try {
    created =
      found ?? (await resources.create(workflow.id, undefined, workflow.title));
  } catch (error) {
    if (isTaken(error)) {
      throw new Error(
        `A workflow named ${workflow.id} is taken by one the seed can't see: start over to seed again.`,
        { cause: error }
      );
    }
    throw error;
  }
  const { decision } = workflow;
  if (decision !== undefined) {
    try {
      await adminSession.api.workflowResources.publishContract({
        key: decision.contract,
        kind: "decision",
        input: decision.input,
        response: decisionResponse,
      });
    } catch (error) {
      // Published for another workflow, or a seed before: the same one.
      if (workflowResourceErrors.codeOf(error) !== "workflow.contract_exists") {
        throw error;
      }
    }
  }
  // Its draft as the seed defines it, published as its first version.
  const draft = await resources.draft(created.id);
  const subject = { kind: "workflow", id: created.id } as const;
  const drafted = await resources.edit(created.id, {
    revision: draft.revision,
    source: definitionText(workflow.parts),
  });
  await owner.api.drafts.publish(subject, drafted.revision);
  if (decision !== undefined) {
    const teamId = teams.get(decision.team);
    if (teamId === undefined) {
      throw new Error(`No team ${decision.team}`);
    }
    await adminSession.api.workflowResources.approveBinding(created.id, {
      alias: decision.binding,
      target: { kind: "decision", deciders: [`team:${teamId}`] },
      reviewed: { version: 1 },
    });
    const { revision } = await resources.params(created.id);
    await resources.setParams(created.id, {
      values: { [decision.param]: `team:${teamId}` },
      expectedRevision: revision,
    });
  }
  for (const { team, role } of appSeed.teams) {
    const id = teams.get(team);
    if (id !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one change at a time
      await resources.members.add(created.id, { type: "team", id, role });
    }
  }
  return created.id;
};

/** The binding name an App's permission to start `alias` goes by. */
const startBindingOf = (alias: string): string =>
  alias
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower>_$<upper>")
    .toUpperCase();

/**
 * The App's permission to start each of its workflows from its pages,
 * asked by the App's owner and granted by an admin, where it has none.
 * The admin grants only the request this run made: one already requested
 * waits for an admin to review it, and one someone revoked is left
 * revoked: that was their decision.
 */
const seedStartPermissions = async (
  appSeed: AppSeed,
  app: string,
  workflowIds: ReadonlyMap<string, string>,
  sessions: ReadonlyMap<PersonKey, Session>
): Promise<void> => {
  const adminSession = sessionFor(sessions, admin.key);
  const held = await adminSession.api.permissions.list({
    type: "app",
    appId: app,
  });
  const { currentVersion } = await adminSession.api.apps.get(app);
  for (const { alias } of appSeed.workflows) {
    const workflowId = workflowIds.get(alias);
    const binding = startBindingOf(alias);
    if (
      workflowId === undefined ||
      held.some(({ binding: name }) => name === binding)
    ) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one request at a time
    const { id } = await sessionFor(
      sessions,
      appSeed.owner
    ).api.permissions.request({
      subject: { type: "app", appId: app },
      object: { type: "workflow", workflowId },
      actions: ["start"],
      binding,
    });
    // oxlint-disable-next-line no-await-in-loop -- one grant at a time
    await adminSession.api.permissions.grant(id, { version: currentVersion });
  }
};

/**
 * An App: created by its owner with its workflows and pages, its version
 * published by an admin, shared with its teams, its workflows' owners and
 * deciders set, and,
 * while it has none, its runs. Returns its ID, null for one archived in
 * the demo, and how many runs it got.
 */
const seedApp = async (
  seed: AppSeed,
  sessions: ReadonlyMap<PersonKey, Session>,
  teams: ReadonlyMap<TeamName, string>
): Promise<{ id: string | null; runs: number }> => {
  const adminSession = sessionFor(sessions, admin.key);
  const owner = sessionFor(sessions, seed.owner);
  const all = await adminSession.api.apps.list();
  const existing = all.find(({ name }) => name === seed.name);
  const app =
    existing ??
    (await owner.api.apps.create({
      name: seed.name,
      description: seed.description,
    }));
  // Someone archived it: it is read-only, and restoring it is their
  // decision. The seed leaves it as it is.
  if (app.archived) {
    console.warn(`${app.name} is archived: the seed leaves it as it is.`);
    return { id: null, runs: 0 };
  }
  // The process it serves, unless someone set one already.
  if (app.process === null) {
    await owner.api.apps.update(app.id, { process: seed.process });
  }
  // What a builder's chat about it starts with: its instruction file, as
  // App settings saves it, written only while it was never written.
  const told = { scope: "app", appId: app.id } as const;
  if ((await owner.api.instructions.read(told)) === null) {
    await owner.api.instructions.save({
      file: told,
      change: crypto.randomUUID(),
      text: seed.instructions,
      after: 0,
    });
  }
  const workflowIds = new Map<string, string>();
  for (const workflow of seed.workflows) {
    workflowIds.set(
      workflow.alias,
      // oxlint-disable-next-line no-await-in-loop -- one workflow at a time
      await seedWorkflow(workflow, seed, sessions, teams)
    );
  }
  // Published only in the run that made it: an App there already, from
  // an earlier run or made by someone since, keeps its code and
  // definition (a definition built again gives its tables new IDs, which
  // its records' store refuses), and one a stopped run left unpublished
  // stays so. For the whole demo again, start over (see the header).
  if (existing === undefined) {
    // Its workflows bound with it, its board's table and page, published
    // from its draft once its checks and workflow tests pass.
    const { revision } = await owner.api.drafts.get({
      kind: "app",
      id: app.id,
    });
    await publishSeeded(
      owner,
      app.id,
      revision,
      appFiles(seed),
      appDefinition(seed, workflowIds)
    );
  }
  const board = boards[seed.name];
  if (board !== undefined) {
    await seedBoardRecords(owner, app.id, board);
  }
  const shared = await owner.api.apps.members.list(app.id);
  for (const { team, role } of seed.teams) {
    const id = teams.get(team);
    if (
      id !== undefined &&
      !shared.some((member) => member.type === "team" && member.id === id)
    ) {
      // oxlint-disable-next-line no-await-in-loop -- one change at a time
      await owner.api.apps.members.add(app.id, { type: "team", id, role });
    }
  }
  await seedStartPermissions(seed, app.id, workflowIds, sessions);
  for (const id of workflowIds.values()) {
    // oxlint-disable-next-line no-await-in-loop -- one workflow at a time
    const ran = await owner.api.workflowResources.runs(id);
    if (ran.length > 0) {
      return { id: app.id, runs: 0 };
    }
  }
  const runs = await seedRuns({
    workflowIds,
    app: seed.name,
    workflows: seed.workflows,
    sessions,
    db: core,
  });
  return { id: app.id, runs };
};

/**
 * Gives workflow `id` what starts it, as its builder `owner`, unless it
 * has a trigger already (a seed before, or someone since).
 */
const seedTrigger = async (
  owner: Session,
  id: string,
  trigger: TriggerSeed
): Promise<boolean> => {
  const { triggers } = owner.api.workflowResources;
  const there = await triggers.list(id);
  if (there.length > 0) {
    return false;
  }
  await triggers.create(triggerOf(id, trigger));
  return true;
};

/**
 * What starts the Apps' own workflows (scripts/seed/workflows.ts), each
 * as its owner; one that isn't there is left out.
 */
const seedAppTriggers = async (
  sessions: ReadonlyMap<PersonKey, Session>
): Promise<number> => {
  const listed = await sessionFor(
    sessions,
    admin.key
  ).api.workflowResources.list();
  let made = 0;
  for (const appSeed of apps) {
    for (const workflow of appSeed.workflows) {
      const trigger = appTriggers[workflow.id];
      const found = listed.find(({ name }) => name === workflow.id);
      if (trigger !== undefined && found !== undefined) {
        const owner = sessionFor(sessions, workflow.owner ?? appSeed.owner);
        // oxlint-disable-next-line no-await-in-loop -- one change at a time
        made += (await seedTrigger(owner, found.id, trigger)) ? 1 : 0;
      }
    }
  }
  return made;
};

/**
 * A workflow of the company's own (scripts/seed/workflows.ts): made by
 * its owner and shared with their team; then, unless it is still being
 * built, published, started by what starts it, run over the last 30 days
 * and paused where someone paused it. One there already is left as it is.
 */
const seedOwnWorkflow = async (
  workflow: OwnWorkflowSeed,
  sessions: ReadonlyMap<PersonKey, Session>,
  teams: ReadonlyMap<TeamName, string>
): Promise<string> => {
  const owner = sessionFor(sessions, workflow.owner);
  const resources = owner.api.workflowResources;
  const listed = await sessionFor(
    sessions,
    admin.key
  ).api.workflowResources.list();
  if (listed.some(({ name }) => name === workflow.id)) {
    return "there already";
  }
  const created = await resources.create(
    workflow.id,
    undefined,
    workflow.title
  );
  const draft = await resources.draft(created.id);
  const subject = { kind: "workflow", id: created.id } as const;
  const drafted = await resources.edit(created.id, {
    revision: draft.revision,
    source: definitionText(workflow.parts),
  });
  const team = teams.get(workflow.team);
  if (team !== undefined) {
    await resources.members.add(created.id, {
      type: "team",
      id: team,
      role: "builder",
    });
  }
  if (workflow.drafted === true) {
    return "drafted";
  }
  await owner.api.drafts.publish(subject, drafted.revision);
  if (workflow.trigger !== undefined) {
    await seedTrigger(owner, created.id, workflow.trigger);
  }
  const runs = await seedRuns({
    workflowIds: new Map([[workflow.alias, created.id]]),
    app: "own",
    workflows: [workflow],
    sessions,
    db: core,
  });
  if (workflow.paused === true) {
    await resources.pause(created.id);
  }
  return `${runs} runs${workflow.paused === true ? ", paused" : ""}`;
};

/**
 * How many whole weeks before this one the programme began: the
 * prototype's programme is in its fifth week of eight.
 */
const programmeWeeksAgo = 4;

/** The Monday (UTC) `weeks` before this week's, as `YYYY-MM-DD`. */
const mondayWeeksAgo = (weeks: number): string => {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const sinceMonday = (today.getUTCDay() + 6) % 7;
  return new Date(today.getTime() - (sinceMonday + weeks * 7) * dayMs)
    .toISOString()
    .slice(0, 10);
};

/**
 * The onboarding, as an admin sets it up: who works where, and the plan
 * for the interviews. Core plans them from today on, so a plan the seed
 * saves is then moved back in the Onboarding object's state, to the
 * programme's week the prototype shows. Without the agreements, which
 * only Grasp's staff record, no link opens or goes out. Returns whether
 * it set anything up.
 */
const seedOnboarding = async (adminSession: Session): Promise<boolean> => {
  const { onboarding } = adminSession.api;
  const view = await onboarding.view();
  if (view.roster === null) {
    await onboarding.saveRoster(roster());
  }
  if (view.plan !== null) {
    return view.roster === null;
  }
  const today = new Date().toISOString().slice(0, 10);
  await onboarding.savePlan({ start: today });
  // A plan is never moved once saved, a developer's own included, so a
  // move that fails says so rather than leaving week one unnoticed.
  try {
    const state = localObject("Onboarding", "onboarding", "1");
    try {
      state.prepare("UPDATE onboarding SET plan = ? WHERE id = 1").run(
        JSON.stringify({
          start: mondayWeeksAgo(programmeWeeksAgo),
          days: planDays.usual,
        })
      );
    } finally {
      state.close();
    }
  } catch (error) {
    throw new Error(
      `The onboarding's plan was saved from today, but couldn't be moved back to the programme's fifth week; start over to try again (${error instanceof Error ? error.message : String(error)})`,
      { cause: error }
    );
  }
  return true;
};

/**
 * Names the organization after the company, as its admin does in the
 * Workspace settings, while it has another name (core's default is
 * "Organization"). Returns whether it renamed it.
 */
const seedOrganization = async (adminSession: Session): Promise<boolean> => {
  const { organization } = adminSession.api;
  const { name } = await organization.get();
  if (name === companyName) {
    return false;
  }
  await organization.update({ name: companyName });
  return true;
};

/**
 * The chats, each in its person's Workspace object; one whose answers name
 * uploads only once recall, as its person, finds each of them. One that
 * names an upload deleted in the demo is skipped with a line: the seed
 * leaves alone what a person removed.
 */
const seedChats = async (
  sessions: ReadonlyMap<PersonKey, Session>,
  uploadsDeleted: ReadonlySet<string>
): Promise<number> => {
  let created = 0;
  const now = Date.now();
  for (const chat of chats) {
    const { api } = sessionFor(sessions, chat.by);
    // One its person archived is still theirs: left as it is, never made
    // again.
    // oxlint-disable-next-line no-await-in-loop -- one chat at a time
    const listed = await Promise.all([
      api.chats.list(),
      api.chats.list({ archived: true }),
    ]);
    if (listed.flat().some(({ title }) => title === chat.title)) {
      continue;
    }
    const deleted = chat.turns.find(
      ({ answeredBy }) =>
        answeredBy !== undefined && uploadsDeleted.has(answeredBy)
    );
    if (deleted !== undefined) {
      console.info(
        `Skipped the chat "${chat.title}" of ${chat.by}: ${deleted.answeredBy} was deleted in the demo`
      );
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one chat at a time
    await confirmAnsweredBy(api, chat);
    // A chat as a page starts one, here by a file attached under its
    // start (`ChatStart`), which finds the chat's own object to write the
    // transcript into before anything opens its pi, and is taken out
    // again.
    const id = crypto.randomUUID();
    const key = crypto.randomUUID();
    // oxlint-disable-next-line no-await-in-loop -- one chat at a time
    const file = await api.chats.attachFile(
      id,
      { name: "start.txt", bytes: new TextEncoder().encode("Start.") },
      key,
      { key, title: chat.title }
    );
    const start = now - chat.hoursAgo * 3_600_000;
    // oxlint-disable-next-line no-await-in-loop -- one chat at a time
    await writeTranscript(
      localObjectFile("ChatSession", "files", file.id),
      chat,
      start
    );
    // oxlint-disable-next-line no-await-in-loop -- one chat at a time
    await api.chats.removeFile(id, file.id);
    const workspace = localObject("Workspace", "chats", id);
    try {
      workspace
        .prepare("UPDATE chats SET created_at = ? WHERE id = ?")
        .run(start, id);
    } finally {
      workspace.close();
    }
    created += 1;
  }
  return created;
};

/**
 * The demo projects (scripts/seed/projects.ts), made by an admin, with
 * their Apps and people, and a few chats each filed by its own person.
 * Only a project the run makes gets them: one there already, matched by
 * name, is left as it is, so what someone removed or moved in it in the
 * demo stays so. A seeded project renamed in the demo is made again under
 * its seeded name; one a stopped run left half made stays so (delete it
 * and run again). Returns how many it made.
 */
const seedProjects = async (
  sessions: ReadonlyMap<PersonKey, Session>,
  teams: ReadonlyMap<TeamName, string>,
  appIds: ReadonlyMap<string, string>
): Promise<number> => {
  const adminSession = sessionFor(sessions, admin.key);
  const listed = await adminSession.api.projects.list();
  const existing = new Set(listed.map(({ name }) => name));
  const missing = projects.filter(({ name }) => !existing.has(name));
  for (const seed of missing) {
    // oxlint-disable-next-line no-await-in-loop -- one project at a time
    const { id } = await adminSession.api.projects.create({
      name: seed.name,
      description: seed.description,
      icon: seed.icon,
    });
    const members = [
      ...seed.people.map(({ person, role }) => ({
        type: "person" as const,
        id: sessionFor(sessions, person).userId,
        role,
      })),
      ...seed.teams.map(({ team, role }) => {
        const teamId = teams.get(team);
        if (teamId === undefined) {
          throw new Error(`No team ${team}`);
        }
        return { type: "team" as const, id: teamId, role };
      }),
    ];
    for (const member of members) {
      // oxlint-disable-next-line no-await-in-loop -- one member at a time
      await adminSession.api.projects.addMember(id, member);
    }
    for (const { app, share } of seed.apps) {
      const appId = appIds.get(app);
      // An App archived in the demo can't be shared, and is left out.
      if (appId === undefined) {
        console.info(`Filed no App ${app} in ${seed.name}: it is archived`);
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- one item at a time
      await adminSession.api.projects.file(id, {
        item: { type: "app", id: appId },
        share,
      });
    }
    for (const { by, title } of seed.chats) {
      const { api } = sessionFor(sessions, by);
      // Archived or not, a chat is its person's to file.
      // oxlint-disable-next-line no-await-in-loop -- one chat at a time
      const [theirs, archived] = await Promise.all([
        api.chats.list(),
        api.chats.list({ archived: true }),
      ]);
      const chat = [...theirs, ...archived].find(
        (each) => each.title === title
      );
      // One its person deleted or renamed, or `seedChats` skipped, is left
      // as it is.
      if (chat === undefined) {
        console.info(
          `Filed no chat "${title}" of ${by} in ${seed.name}: they have none by that title`
        );
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- one chat at a time
      await api.chats.setProject(chat.id, id);
    }
  }
  return missing.length;
};

const main = async (): Promise<void> => {
  console.info("Signing the demo company in…");
  const { sessions, teams } = await seedPeople();
  try {
    console.info(`${people.length} people in ${teams.size} teams`);

    const renamed = await seedOrganization(sessionFor(sessions, admin.key));
    console.info(
      renamed
        ? `The organization is named ${companyName}`
        : `The organization is ${companyName} already`
    );

    const planned = await seedOnboarding(sessionFor(sessions, admin.key));
    console.info(
      planned
        ? "The onboarding's roster and plan"
        : "The onboarding has its roster and plan already"
    );

    const { uploadsAdded, uploadsThere, uploadsDeleted, instructionsWritten } =
      await seedBrain((key) => sessionFor(sessions, key), teams);
    console.info(
      `The Brain: ${uploadsAdded} new uploads (${uploadsThere} there already), ${instructionsWritten} new instruction files`
    );

    const appIds = new Map<string, string>();
    for (const seed of apps) {
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const { id, runs } = await seedApp(seed, sessions, teams);
      if (id !== null) {
        appIds.set(seed.name, id);
      }
      let ran = `${runs} runs over the last 30 days`;
      if (seed.workflows.length === 0) {
        ran = "no workflows yet";
      } else if (runs === 0) {
        ran = "has its runs already";
      }
      console.info(`App ${seed.name}: ${ran}`);
    }

    const triggered = await seedAppTriggers(sessions);
    console.info(`${triggered} new triggers on the Apps' workflows`);
    for (const workflow of ownWorkflows) {
      // oxlint-disable-next-line no-await-in-loop -- one workflow at a time
      const made = await seedOwnWorkflow(workflow, sessions, teams);
      console.info(`Workflow ${workflow.id}: ${made}`);
    }

    const created = await seedChats(sessions, uploadsDeleted);
    console.info(`${created} new chats`);

    // After the chats: a project files some of its people's own.
    const made = await seedProjects(sessions, teams, appIds);
    console.info(`${made} new projects`);
    console.info(
      `Done. Sign in at http://localhost:5173 as ${admin.email} (${admin.name}), or as any of its members (people in scripts/seed/company.ts).`
    );
  } finally {
    for (const session of sessions.values()) {
      session.close();
    }
    core.close();
  }
};

try {
  await main();
} catch (error) {
  // An App or Brain error says what core refused, in its own words.
  const coded =
    appErrors.codeOf(error) ??
    brainSourceErrors.codeOf(error) ??
    brainUploadErrors.codeOf(error) ??
    instructionFileErrors.codeOf(error) ??
    skillErrors.codeOf(error) ??
    onboardingErrors.codeOf(error) ??
    organizationErrors.codeOf(error) ??
    workflowResourceErrors.codeOf(error);
  console.error(
    `The seed stopped${coded === undefined ? "" : ` (${coded})`}: ${error instanceof Error ? error.message : String(error)}`
  );
  process.exitCode = 1;
}
