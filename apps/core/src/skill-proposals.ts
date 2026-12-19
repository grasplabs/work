import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { skillErrors } from "@grasp-os/shared/skills";
import type { ListedSkill, SkillProposal } from "@grasp-os/shared/skills";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { mayReadWorkflowData } from "./app-provenance.ts";
import { chatSource, runSource } from "./brain-origins.ts";
import { holdsWorkflowSql, withheldRunsOf } from "./brain-run-access.ts";
import {
  addOwnSkill,
  ownSkillProposalsAs,
  ownSkillTextOf,
  proposeOwnSkill,
  readCurrentSkillAs,
  settleOwnSkillProposal,
  sourceKeyOf,
} from "./brain.ts";
import type { OwnSkillProposal, SourceRef } from "./brain.ts";
import {
  workflowResourceRuns,
  workflowResources,
  workflowStartReceipts,
} from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { detailsRemoved } from "./workflows/retention.ts";

// Private drafts never steer an agent before acceptance. The owner's
// store alone clusters web chats or counts distinct private skill edits.
// The Workspace withholds pending deletions, including at model send.
// A refinement replaces only its exact reviewed version in that store.
//
// Skills proposed to a person from their own runs that keep succeeding
// (GRA-1756; the design is on the issue). The Brain's model drafts each in
// the person's own store (@grasp-os/brain skill-proposals.ts); core
// decides when, from which runs, and what is shown. What could go wrong,
// and what stops it:
//
// - A proposal used before its person adds it: a proposal is no skill.
//   Nothing lists, selects or reads it as one until `acceptProposal`
//   writes it as their own skill (brain.ts `addOwnSkill`).
// - One built from, or shown to, anyone but the person whose runs they
//   were: only runs whose person they are, started by them or their agent,
//   are counted; the draft is asked of, kept in and listed from their own
//   store alone, by their own reader; every call here names them from
//   their session (`Identity`), never from what they send.
// - Content they can't read in it: the model sees only the redacted
//   results kept in their current run sources (never a bare status) and the
//   workflow's name, which they read as a holder of the workflow. A
//   proposal is listed only while every run source it rests on is still
//   current and theirs (their store's statement), only while they hold
//   the workflow and each run is theirs (`basisOf`'s statement), and only
//   while their store would serve them every run's result now
//   (`withheldRunsOf`: the sources' walk, then membership, role and
//   retention read last): a role, membership or source lost, even while
//   connect is being asked, or a run erased hides it; an erasure deletes
//   it. A role alone does not give access to a workflow's sources. Check
//   those before queuing, again when drafting and before showing or
//   accepting.
// - An erased run's id kept in queued work: a draft is queued naming no
//   run (its workflow at a version, in core's words: `subjectOf`); it asks
//   core which runs as it runs (`proposalRunsFor`), among those that still
//   have their details, so what retention erased is never among them.
// - A model asked for nothing new: only after hand-over and only until
//   a draft exists for that workflow version. The store remembers a
//   decline for the same examples and prompt under this version key.
// - Accepting a replacement after erasure: the person's decision names
//   the exact draft and runs shown, not just the store's workflow key.
//   Adding it deliberately saves the text as an independent private skill.
//   Settlement drops the basis. No run access or sharing comes with it.
// - Not audited, as writing an own skill isn't (skill-shares.ts): it
//   affects no one else. The model's call is metered and audited by the
//   gateway, as the Brain's upkeep.

/** How many of a person's latest runs of a workflow must have succeeded, all at one version. */
export const proposalStreak = 5;

/** A run of a streak. */
interface StreakRun {
  id: string;
  workflow: string;
  name: string;
  version: number;
}

/** The statement `streakOf` reads `person`'s runs of `workflowId` with. */
const streakRead = (
  env: Env,
  db: DrizzleD1Database,
  person: string,
  workflowId: string
) =>
  db
    .select({
      id: workflowResourceRuns.id,
      workflow: workflowResourceRuns.workflowResourceId,
      name: workflowResources.name,
      version: workflowResourceRuns.version,
      status: workflowResourceRuns.status,
      endedAt: workflowResourceRuns.endedAt,
      detailsRemovedAt: workflowStartReceipts.detailsRemovedAt,
    })
    .from(workflowResourceRuns)
    .innerJoin(
      workflowStartReceipts,
      eq(workflowStartReceipts.id, workflowResourceRuns.id)
    )
    .innerJoin(
      workflowResources,
      eq(workflowResources.id, workflowResourceRuns.workflowResourceId)
    )
    .where(
      and(
        eq(workflowResourceRuns.workflowResourceId, workflowId),
        eq(workflowResourceRuns.principalId, person),
        isNotNull(workflowResourceRuns.endedAt),
        inArray(workflowStartReceipts.invokerType, ["person", "agent"]),
        holdsWorkflowSql(env, person, workflowId)
      )
    )
    .orderBy(desc(workflowResourceRuns.endedAt), desc(workflowResourceRuns.id))
    .limit(proposalStreak);

/** The streak `streakOf` finds in `runs`, as `streakRead` read them. */
const streakFrom = (
  runs: Awaited<ReturnType<typeof streakRead>>
): StreakRun[] | null => {
  const [newest] = runs;
  const holds =
    newest !== undefined &&
    runs.length === proposalStreak &&
    runs.every(
      (run) =>
        run.status === "completed" &&
        run.version === newest.version &&
        !detailsRemoved(run)
    );
  return holds
    ? runs.map(({ id, workflow, name, version }) => ({
        id,
        workflow,
        name,
        version,
      }))
    : null;
};

/**
 * `person`'s latest `proposalStreak` ended runs of `workflowId` that they
 * or their agent started, while they hold the workflow, read in one
 * statement, when every one of them completed, at one version, and
 * none had its details removed (`detailsRemoved`, run
 * retention's own rule: past the retention, or swept). The newest runs
 * being the latest ended, that is the latest ones that still have their
 * details, so what retention erases from the Brain, or is about to, is
 * never among them. Newest first; null otherwise, or with fewer.
 */
const streakOf = async (
  env: Env,
  person: string,
  workflowId: string
): Promise<StreakRun[] | null> =>
  streakFrom(await streakRead(env, drizzle(env.DB), person, workflowId));

/** What a draft is queued for: a workflow at a version, in core's own words. */
const subjectOf = (workflow: string, version: number): string =>
  `${workflow}@${version}`;

/**
 * After runs `runIds` were handed over to their persons' own stores: for
 * each person and workflow among them, when one of their runs is in that
 * person's streak of it (`streakOf`), asks their own store to draft a
 * skill (once per workflow version), naming no run: the draft asks which
 * as it runs (`proposalRunsFor`). A failure is logged and left: the next
 * run of theirs that ends asks again.
 */
export const proposeAfterRuns = async (
  env: Env,
  runIds: readonly string[]
): Promise<void> => {
  let runs: { id: string; person: string; workflow: string }[];
  try {
    runs = await drizzle(env.DB)
      .select({
        id: workflowResourceRuns.id,
        person: workflowResourceRuns.principalId,
        workflow: workflowResourceRuns.workflowResourceId,
      })
      .from(workflowResourceRuns)
      .where(inList(workflowResourceRuns.id, runIds));
  } catch (error) {
    log.warn("skills.proposal_unasked", errorFields(error));
    return;
  }
  const byStreak = new Map<
    string,
    { person: string; workflow: string; ids: Set<string> }
  >();
  for (const { id, person, workflow } of runs) {
    const key = JSON.stringify([person, workflow]);
    const streak = byStreak.get(key) ?? { person, workflow, ids: new Set() };
    streak.ids.add(id);
    byStreak.set(key, streak);
  }
  const pairs = [...byStreak.values()];
  // Each person's streak of each workflow, read in one batch.
  const db = drizzle(env.DB);
  const [first, ...rest] = pairs.map(({ person, workflow }) =>
    streakRead(env, db, person, workflow)
  );
  if (first === undefined) {
    return;
  }
  let read: Awaited<ReturnType<typeof streakRead>>[];
  try {
    read = await db.batch([first, ...rest]);
  } catch (error) {
    log.warn("skills.proposal_unasked", errorFields(error));
    return;
  }
  await Promise.all(
    pairs.map(async ({ person, ids }, at) => {
      try {
        const streak = streakFrom(read[at] ?? []);
        const [newest] = streak ?? [];
        if (
          streak === null ||
          newest === undefined ||
          !streak.some(({ id }) => ids.has(id)) ||
          !(await mayReadWorkflowData(env, newest.workflow, person))
        ) {
          return;
        }
        await proposeOwnSkill(env, person, {
          key: await sha256Hex(`${newest.workflow}:${newest.version}`),
          about: `Workflow "${newest.name}"`,
          subject: subjectOf(newest.workflow, newest.version),
        });
      } catch (error) {
        log.warn("skills.proposal_unasked", errorFields(error));
      }
    })
  );
};

/**
 * The runs a draft queued for `subject` is drawn from, picked for `person`
 * as it runs (their own store's alarm, brain-store.ts): their streak of
 * that workflow now, when it is still at that version; none otherwise,
 * and the draft ends without a proposal.
 */
export const proposalRunsFor = async (
  env: Env,
  person: string,
  subject: string
): Promise<SourceRef[]> => {
  const at = subject.lastIndexOf("@");
  const workflow = subject.slice(0, at);
  const version = Number(subject.slice(at + 1));
  const streak = at > 0 ? await streakOf(env, person, workflow) : null;
  return streak !== null &&
    streak[0]?.version === version &&
    (await mayReadWorkflowData(env, workflow, person))
    ? streak.map(({ id }) => runSource(id))
    : [];
};

/**
 * The reviewed private version or the three chats checked by the store.
 * For a workflow, its runs, each theirs, of one
 * workflow they hold now, at one version, none with its details removed
 * (`detailsRemoved`, run retention's own rule, as `streakOf` drafts by:
 * a run past the retention counts as removed, swept or not), read in one
 * statement; null when any isn't, so it is neither shown nor accepted.
 */
const basisOf = async (
  env: Env,
  person: string,
  proposal: OwnSkillProposal
): Promise<SkillProposal["basis"] | null> => {
  if (proposal.refines !== undefined) {
    const current = await readCurrentSkillAs(env, person, {
      scope: "person",
      name: proposal.name,
    });
    return current?.version === proposal.refines
      ? { kind: "edits", version: current.version, current: current.text }
      : null;
  }
  if (
    proposal.restsOn.length === 3 &&
    proposal.restsOn.every(({ producer }) => producer === "chat")
  ) {
    return { kind: "chats" };
  }
  const ids = proposal.restsOn.flatMap(({ producer, id }) =>
    producer === "run" ? [id] : []
  );
  if (ids.length !== proposal.restsOn.length) {
    return null;
  }
  const rows = await drizzle(env.DB)
    .select({
      id: workflowResourceRuns.id,
      workflow: workflowResourceRuns.workflowResourceId,
      name: workflowResources.name,
      version: workflowResourceRuns.version,
      endedAt: workflowResourceRuns.endedAt,
      detailsRemovedAt: workflowStartReceipts.detailsRemovedAt,
    })
    .from(workflowResourceRuns)
    .innerJoin(
      workflowStartReceipts,
      eq(workflowStartReceipts.id, workflowResourceRuns.id)
    )
    .innerJoin(
      workflowResources,
      eq(workflowResources.id, workflowResourceRuns.workflowResourceId)
    )
    .where(
      and(
        inArray(workflowResourceRuns.id, ids),
        inArray(workflowStartReceipts.invokerType, ["person", "agent"]),
        eq(workflowResourceRuns.principalId, person),
        isNotNull(workflowResourceRuns.endedAt),
        holdsWorkflowSql(env, person, workflowResourceRuns.workflowResourceId)
      )
    )
    .orderBy(desc(workflowResourceRuns.endedAt), desc(workflowResourceRuns.id));
  const [first] = rows;
  if (
    first === undefined ||
    rows.length !== new Set(ids).size ||
    rows.some(
      (run) =>
        run.workflow !== first.workflow ||
        run.version !== first.version ||
        detailsRemoved(run)
    )
  ) {
    return null;
  }
  return {
    kind: "workflow",
    workflow: { id: first.workflow, name: first.name },
    version: first.version,
    runs: rows.flatMap(({ id, endedAt }) =>
      endedAt === null ? [] : [{ id, endedAt }]
    ),
  };
};

/**
 * Whether `text` is one the add takes as a person's own skill, by the
 * add's own check (`ownSkillTextOf`): a draft it would refuse is never
 * shown or accepted. The Brain keeps only drafts of a name and a
 * description, so this holds a drift between the two, never a person.
 */
const addableText = (text: string): boolean => {
  try {
    ownSkillTextOf(text);
    return true;
  } catch {
    return false;
  }
};

/** Open proposals with evidence the owner may still read. */
const proposalsOf = async (
  env: Env,
  by: Identity,
  listed: OwnSkillProposal[]
): Promise<{ draft: OwnSkillProposal["draft"]; proposal: SkillProposal }[]> => {
  const shown = await Promise.all(
    listed
      .filter(({ draft }) => addableText(draft.text))
      .map(async (own) => {
        const basis = await basisOf(env, by.userId, own);
        if (basis === null) {
          return [];
        }
        const { name, description, draft } = own;
        const key = await sha256Hex(JSON.stringify(draft));
        return [
          {
            draft,
            proposal: { key, name, description, text: draft.text, basis },
          },
        ];
      })
  );
  const proposals = shown.flat();
  // Every basis run decided at once, as the person's own store serves a
  // run's result (`withheldRunsOf`): one walk of their sources, then their
  // role, membership and retention read again after it, so what is lost
  // while the walk waits on connect is never listed. A run whose
  // connection's owner connect can't tell now is withheld, so that failure
  // hides only the proposals resting on it.
  const withheld = await withheldRunsOf(
    env,
    by.userId,
    proposals.flatMap(({ proposal: { basis } }) =>
      basis.kind === "workflow" ? basis.runs.map(({ id }) => id) : []
    )
  );
  return proposals.filter(
    ({ proposal }) =>
      proposal.basis.kind !== "workflow" ||
      proposal.basis.runs.every(({ id }) => !withheld.has(id))
  );
};

/**
 * Hide a new skill whose name is taken. Only an explicit refinement
 * may replace an existing skill, and only at its reviewed version.
 */
const availableProposals = async (
  env: Env,
  by: Identity,
  listed: OwnSkillProposal[]
): Promise<SkillProposal[]> => {
  const proposals = await proposalsOf(env, by, listed);
  const shown = await Promise.all(
    proposals.map(async ({ proposal }) => {
      if (proposal.basis.kind === "edits") {
        return [proposal];
      }
      const current = await readCurrentSkillAs(env, by.userId, {
        scope: "person",
        name: proposal.name,
      });
      return current === null ? [proposal] : [];
    })
  );
  return shown.flat();
};

export const skillProposalsFor = async (env: Env, by: Identity) =>
  await availableProposals(env, by, await ownSkillProposalsAs(env, by.userId));

/** Only an opaque review key leaves core. The chat comes from the owner's
 * group index, subject to the same live Workspace checks as review. For a
 * Library indicator, stop as soon as one proposal passes all checks. */
export const suggestedSkill = async (
  env: Env,
  by: Identity,
  chatId?: string
): Promise<string | null> => {
  if (by.staff) {
    return null;
  }
  const chat =
    chatId === undefined
      ? undefined
      : sourceKeyOf(chatSource(by.userId, chatId));
  let after: string | undefined;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- skip drafts no longer actionable, without loading the library
    const [own] = await ownSkillProposalsAs(env, by.userId, { after, chat });
    if (!own) {
      return null;
    }
    // oxlint-disable-next-line no-await-in-loop -- each candidate needs its current audience and name checked
    const [proposal] = await availableProposals(env, by, [own]);
    if (proposal && (chat === undefined || proposal.basis.kind === "chats")) {
      return proposal.key;
    }
    after = own.draft.key;
  }
};

/** The key of the draft the person saw. */
const proposalKeySchema = z.string().regex(/^[0-9a-f]{64}$/u);

/** Recheck access and match the exact draft for either decision. */
const proposalForDecision = async (env: Env, by: Identity, key: unknown) => {
  const wanted = skillErrors.parse("skills.invalid", proposalKeySchema, key);
  const shown = await proposalsOf(
    env,
    by,
    await ownSkillProposalsAs(env, by.userId)
  );
  const match = shown.find(({ proposal }) => proposal.key === wanted);
  if (match === undefined) {
    throw skillErrors.create("skills.not_found");
  }
  return match;
};

/**
 * Save the exact draft as a private version and settle it in one transaction
 * in the person's own store. A stale decision or a name taken meanwhile
 * changes neither the proposal nor the person's skills.
 */
export const acceptProposal = async (
  env: Env,
  by: Identity,
  key: unknown
): Promise<ListedSkill> => {
  const { proposal, draft } = await proposalForDecision(env, by, key);
  const added = await addOwnSkill(env, by.userId, {
    change: `proposal-${proposal.key}`,
    draft,
  });
  return {
    name: proposal.name,
    version: added.version,
    description: proposal.description,
  };
};

/**
 * Dismiss the exact suggestion. Refuse one the person cannot see.
 */
export const dismissProposal = async (
  env: Env,
  by: Identity,
  key: unknown
): Promise<void> => {
  const { draft } = await proposalForDecision(env, by, key);
  await settleOwnSkillProposal(env, by.userId, draft);
};
