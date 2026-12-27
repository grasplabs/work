import {
  definitionSources,
  definitionText,
  emptyDefinition,
  tryOperation,
  tryReadDefinition,
} from "@grasp-os/runtime/definition";
import type {
  AppDefinition,
  DefinitionOperation,
} from "@grasp-os/runtime/definition";
import type { WorkflowEventContract } from "@grasp-os/runtime/host";
import { appErrors, fileChangesSchema } from "@grasp-os/shared/apps";
import type { App } from "@grasp-os/shared/apps";
import type { DefinitionPlan } from "@grasp-os/shared/data-model";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { Draft } from "@grasp-os/shared/drafts";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { z } from "zod";

import type { Acting } from "../../auth/identity.ts";
import { liveStoreOf, openStore } from "../../data-stores/data-stores.ts";
import {
  batchesOf,
  callSplitting,
  ultraciteBatch,
} from "../../sandbox/batches.ts";
import {
  PlatformBoundError,
  platformRunner,
} from "../../sandbox/platform-sandbox.ts";
import {
  appKind,
  applyChanges,
  draftDefinition,
  draftOwnDefinition,
} from "../apps.ts";
import {
  definitionRefusal,
  definitionOperationsSchema,
  personDefinitionOperationsSchema,
  changePlan,
  definitionPlan,
  generatedPaths,
} from "../definition.ts";
import type { PlanBasis } from "../definition.ts";
import { refuseAppWorkflows } from "../no-workflows.ts";
import { timedStage, withStages } from "../versions/build-stages.ts";
import type { Release } from "../versions/releases.ts";
import {
  bindableContract,
  requireRecordableBindings,
} from "../workflow-bindings.ts";
import { draftOf, saveDraft } from "./drafted.ts";
import { filesOf } from "./drafts.ts";
import type { DraftWriter } from "./drafts.ts";
import type { GateAnswer } from "./gate.ts";
import { draftRelease } from "./runs.ts";
import type { DraftState } from "./store.ts";

// Changing an App's draft: its files and its definition, by a chat's agent
// (chat/assistant/builds.ts) or a person (review.ts), by the same rules.

/**
 * What Ultracite's `tidy` answers: the files it was handed, by path; null
 * for one to keep as written.
 */
const tidiedSchema = z.record(z.string(), z.string().nullable());

/**
 * `changes` (new content by path, or null to delete a file), each file as
 * Ultracite's lint tidies it (`tidy`: what oxlint fixes safely fixed, then
 * formatted by oxfmt): so the agent never spends a turn on formatting, nor
 * on what a rule fixes itself. Before they are applied (`applyChanges`),
 * so the App's limits hold for what is saved. A batch at a time
 * (`ultraciteBatch`), a batch stopped at a bound split (`callSplitting`).
 * A write is never refused for it: a file the lint can't tidy now, or
 * whose tidied text would be past the App's file limit, is saved as it
 * was written, and the App's limits are checked on what is saved.
 */
const tidied = async (
  env: Env,
  app: AppId,
  changes: unknown
): Promise<Record<string, string | null>> => {
  const written = appErrors.parse("app.invalid", fileChangesSchema, changes);
  const contents = Object.fromEntries(
    Object.entries(written).flatMap(([path, content]) =>
      content === null ? [] : [[path, content]]
    )
  );
  const tidy: Record<string, string | null> = {};
  const runner = platformRunner(env, app);
  for (const batch of batchesOf(Object.entries(contents), ultraciteBatch)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, each within its bounds
      const stopped = await callSplitting(batch, async (part) => {
        Object.assign(
          tidy,
          tidiedSchema.parse(
            await runner.run("ultracite", "tidy", [part], { once: true })
          )
        );
      });
      for (const file of stopped) {
        tidy[file] = null;
      }
    } catch (error) {
      // This batch is saved as written.
      log.warn("build.tidy_failed", errorFields(error));
      if (error instanceof PlatformBoundError) {
        // The load's (a deadline, a crash; `callSplitting` splits only
        // the files' own): the rest too, rather than wait out another.
        break;
      }
    }
  }
  const kept = Object.keys(tidy).filter((path) => tidy[path] === null);
  if (kept.length > 0) {
    // Too large or too deep for the lint to tidy, or past a limit once
    // tidied (`Ultracite.tidy`): saved as written.
    log.warn("build.tidy_kept", { files: kept.length });
  }
  return Object.fromEntries(
    Object.entries(written).map(([path, content]) => [
      path,
      content === null ? null : (tidy[path] ?? content),
    ])
  );
};

/**
 * Saves `changes` into the App's `draft` of `app`, whose files are
 * `files` (changed in place), by `writer` (`DraftWriter`), with the
 * draft's definition as `definition` if given (the definition tools'),
 * refused as a whole as the changes of a commit would be, or when it
 * writes a file under `workflows/`, which nobody does (a draft may delete
 * one), and with `draft.conflict` when another write landed since `draft`
 * was read. The draft's config and schema are always its definition's. A
 * draft of an App with no version gets an empty definition with its
 * first write. `admit`, if given, admits the write right before it is
 * saved. Answers the draft as written: every path it changes now,
 * sorted, and the revision the write left it at; and what its App's gate
 * found of that revision (`gate`, drafted.ts `saveDraft`).
 */
export const saveDraftChanges = async (
  env: Env,
  writer: DraftWriter,
  { id }: Pick<App, "id">,
  {
    draft,
    files,
    changes,
    definition,
  }: {
    draft: DraftState;
    files: Map<string, string>;
    changes: Record<string, string | null>;
    definition?: AppDefinition;
  },
  admit?: () => Promise<void>
): Promise<Draft & { gate: GateAnswer }> =>
  // The write's own stages, for the line of the change it makes
  // (drafts.ts `build.gate`): its tidy, and how long it took to land.
  await withStages({}, async () => {
    // The draft's own definition, else its base's, read only when none is
    // given. The draft's object keeps no copy of the base's, nor of a file
    // written as its base has it.
    let own = definition;
    if (own === undefined) {
      const held = await draftDefinition(env, id, draft);
      own = held?.definition ?? emptyDefinition();
    }
    // Changed in place (`applyChanges`): the draft as it is written, its
    // TypeScript fixed and formatted first (`tidied`).
    // The code generated from the definition is kept as generated, never
    // tidied: every commit must hold it exactly so.
    const generated = Object.entries(changes).filter(([path]) =>
      generatedPaths.has(path)
    );
    const code = Object.entries(changes).filter(
      ([path]) => !generatedPaths.has(path)
    );
    const written = applyChanges(
      files,
      {
        // A change of the definition alone has no code to tidy.
        ...(code.length === 0 && generated.length > 0
          ? {}
          : await timedStage(
              "tidyMs",
              async () => await tidied(env, id, Object.fromEntries(code))
            )),
        ...Object.fromEntries(generated),
      },
      own
    );
    refuseAppWorkflows(
      written.flatMap(([path, content]) => (content === null ? [] : [path]))
    );
    // A path written back as the base has it (a deleted file that isn't
    // there, too) is a change no more, and so is a definition the same as
    // the base's: the draft's object keeps neither (store.ts).
    const saved = await saveDraft(
      env,
      id,
      draft.revision,
      { changes: Object.fromEntries(written), definition: definitionText(own) },
      writer,
      admit
    );
    return saved;
  });

/**
 * What a plan of App `app`'s `draft` starts from (`PlanBasis`), as its
 * publish would apply it (apps/versions/schema.ts `applyVersionSchema`): the
 * schema the App's store holds, read without changing it, with its catalog, the
 * tables and fields earlier versions left out included (none for an App
 * without a store); and the tables the release the draft seals to
 * migrates from that schema. A draft whose release doesn't seal migrates
 * none: its check fails on that already.
 */
export const planBasisOf = async (
  env: Env,
  app: AppId,
  draft: DraftState
): Promise<PlanBasis> => {
  const storeId = await liveStoreOf(env, app);
  const store = storeId === null ? null : await openStore(env, storeId);
  const held = store === null ? null : await store.heldSchema();
  if (held === null) {
    return { held: null, migrated: new Set() };
  }
  let release: Release | null = null;
  try {
    release = await draftRelease(env, app, draft);
  } catch (error) {
    if (!isExpectedError(error)) {
      throw error;
    }
  }
  const declared = Object.values(release?.app.migrations ?? {});
  return {
    held,
    migrated: new Set(
      declared.flatMap(({ fromSchema, table }) =>
        fromSchema === held.hash ? [table] : []
      )
    ),
  };
};

/**
 * The definition of the App's draft of `app`, as an operation changes
 * it (`own`), the draft and its files, and what a release of the draft
 * starts from (`basis`, `planBasisOf`): what the App's store holds,
 * never the draft's base, a later commit that may not be current. The
 * plan is the move from it. The problem, for a definition that doesn't
 * read. With `revision`, the one its reader read: `draft.conflict` once
 * the draft moved past it.
 */
export const draftDefinitions = async (
  env: Env,
  { id }: Pick<App, "id">,
  revision?: number
): Promise<
  | { problem: string }
  | {
      draft: DraftState;
      files: Map<string, string>;
      own: AppDefinition;
      basis: PlanBasis;
    }
> => {
  const draft = await draftOf(env, id);
  if (revision !== undefined && draft.revision !== revision) {
    throw draftErrors.create("draft.conflict");
  }
  const files = await filesOf(env, appKind, id, draft);
  let current: AppDefinition;
  try {
    const held = await draftDefinition(env, id, draft);
    current = held?.definition ?? emptyDefinition();
  } catch (error) {
    const refusal = definitionRefusal(error);
    if (refusal === undefined) {
      throw error;
    }
    return { problem: refusal };
  }
  // An answer belongs to the version it is committed with: what that
  // version's move gives the records that don't fit it, used once, as
  // the store applies it (data-stores/host.ts, `applySchema`).
  return {
    draft,
    files,
    own: draftOwnDefinition(draft, current),
    basis: await planBasisOf(env, id, draft),
  };
};

/**
 * What `all` has of `names`, all of it without them; or the problem, for
 * a name of a `kind` it doesn't have.
 */
const picked = <Value>(
  kind: string,
  all: Readonly<Record<string, Value>>,
  names: readonly string[] | undefined
): Record<string, Value> | string => {
  const missing = names?.find((name) => !Object.hasOwn(all, name));
  if (missing !== undefined) {
    return `The workflow's live version has no ${kind} \`${missing}\`.`;
  }
  return Object.fromEntries(
    Object.entries(all).filter(
      ([name]) => names === undefined || names.includes(name)
    )
  );
};

/**
 * What of `live`, the contract of a workflow's live version, a draft's
 * `bindWorkflow` declares: all of it, or only the events, listen tasks
 * and decisions it names, each listen task with only the declared events
 * it waits on. So an App stops relying on what a workflow is about to
 * drop. A name the live version doesn't have is the problem.
 */
const chosenContract = (
  live: WorkflowEventContract,
  chosen: {
    readonly events?: readonly string[];
    readonly listens?: readonly string[];
    readonly decisions?: readonly string[];
  }
): WorkflowEventContract | string => {
  const events = picked("event", live.events, chosen.events);
  if (typeof events === "string") {
    return events;
  }
  const decisions = picked("decision", live.decisions, chosen.decisions);
  if (typeof decisions === "string") {
    return decisions;
  }
  const listens = picked("listen task", live.listens, chosen.listens);
  if (typeof listens === "string") {
    return listens;
  }
  const waiting: Record<string, string[]> = {};
  for (const [task, waits] of Object.entries(listens)) {
    const declared = waits.filter((event) => Object.hasOwn(events, event));
    if (declared.length === 0) {
      return `Listen task \`${task}\` waits on none of the events declared.`;
    }
    waiting[task] = declared;
  }
  return { events, decisions, listens: waiting };
};

/**
 * Changes the App's definition in its draft
 * (apps/definition.ts): applies `operation` to it, checked whole, and
 * saves it with `save` (`saveDraftChanges`, by whoever writes) with the
 * config and schema generated from it; a `save` that saves nothing only
 * asks what it would do. Answers the problem, saving nothing, for an operation the
 * definition can't take; otherwise the definition after it, what it does
 * to the App's records (`plan`), and what `save` answered. The chat's
 * agent's definition tools (chat/assistant/builds.ts `BuildApi.define`) and a
 * person's `apps.define` both change it here, only over `revision`, the one
 * their writer read (`draft.conflict` once the draft moved past it), as
 * `drafts.write` does; only a person's (`whole`) writes it whole
 * (`setDefinition`, apps/definition.ts).
 */
export const defineInDraft = async <Saved>(
  env: Env,
  by: Acting,
  app: Pick<App, "id" | "name" | "currentVersion">,
  operation: unknown,
  save: (
    draft: DraftState,
    files: Map<string, string>,
    changes: Record<string, string | null>,
    definition: AppDefinition
  ) => Promise<Saved>,
  { revision, whole }: { revision: number; whole: boolean }
): Promise<
  | { ok: false; problem: string }
  | {
      ok: true;
      definition: AppDefinition;
      plan: DefinitionPlan;
      change: DefinitionPlan;
      saved: Saved;
    }
> => {
  const parsed = appErrors.parse(
    "app.invalid",
    whole ? personDefinitionOperationsSchema : definitionOperationsSchema,
    operation
  );
  const held = await draftDefinitions(env, app, revision);
  if ("problem" in held) {
    return { ok: false, problem: held.problem };
  }
  let result: { definition: AppDefinition } = { definition: held.own };
  if (!Array.isArray(parsed) && parsed.op === "setDefinition") {
    const given = tryReadDefinition(parsed.definition);
    if ("problem" in given) {
      return { ok: false, problem: given.problem };
    }
    // As `bindWorkflow` asks of each workflow it binds.
    await requireRecordableBindings(env, by, given.definition, held.own);
    result = { definition: given.definition };
  }
  // A few operations are one change: each after the one before, the
  // definition checked after each, and saved once or not at all.
  const operations = Array.isArray(parsed) ? parsed : [parsed];
  for (const each of operations.flatMap((one) =>
    one.op === "setDefinition" ? [] : [one]
  )) {
    // A workflow's contract is what its live version has, read for the
    // person binding it, and that version is recorded with it: the tools
    // never take either written by hand.
    let applied: DefinitionOperation;
    if (each.op === "bindWorkflow") {
      // One after the other: each operation applies to the last.
      // oxlint-disable-next-line no-await-in-loop -- see above
      const bindable = await bindableContract(env, by, each.workflow);
      const contract = chosenContract(bindable.contract, each);
      if (typeof contract === "string") {
        return { ok: false, problem: contract };
      }
      applied = {
        op: "setWorkflowContract",
        alias: each.alias,
        contract,
        bound: bindable.bound,
      };
    } else {
      applied = each;
    }
    const next = tryOperation(result.definition, applied);
    if ("problem" in next) {
      return { ok: false, problem: next.problem };
    }
    result = next;
  }
  // Saved as any write is, with the code generated from it, and refused
  // as one is. Its definition was checked whole above (`tryOperation`),
  // and is saved as given, never read again.
  const saved = await save(
    held.draft,
    held.files,
    definitionSources(result.definition),
    result.definition
  );
  const plan = definitionPlan(held.basis, result.definition);
  return {
    ok: true,
    definition: result.definition,
    plan,
    change: changePlan(held.basis, held.own, plan),
    saved,
  };
};
