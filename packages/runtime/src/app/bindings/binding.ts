import { isPlainObject } from "@grasp-os/shared/json";
import { isEventType, sealedBuildLimits } from "@grasp-os/shared/sealed-builds";

import { appBrainOperations } from "../../common/brain-operations.ts";
import { namePattern } from "../../common/declaration.ts";
import { descriptorOf } from "../../common/sealed-descriptors.ts";
import type { AnySchema } from "../../common/value-schema.ts";
import type { Infer, InferInput } from "../../common/value-types.ts";
import { filesOperations } from "../client/file-link-references.ts";
import type { FilesOperation } from "../client/file-link-references.ts";
import { workflowReferenceLimits } from "../workflows/workflow-references.ts";
import {
  checkedAlias,
  checkedConfig,
  checkedContract,
  checkedActions,
  checkedList,
  checkedOrigins,
  declared,
  declaredForBrowser,
  declaredWorkflow,
  known,
  refuse,
} from "./binding-checks.ts";
import { bindingAliases } from "./binding-types.ts";
import type {
  ModelConfig,
  ModelBinding,
  BrainConfig,
  BrainOperation,
  BrainBinding,
  ConnectorConfig,
  ConnectorBinding,
  FilesBinding,
  LinksBinding,
  WorkflowConfig,
  WorkflowBinding,
} from "./binding-types.ts";
import type {
  BoundWorkflowDecision,
  BoundWorkflowEvent,
} from "./bound-workflows.ts";
import type {
  ConnectorAction,
  ConnectorContract,
} from "./connector-contracts.ts";

// `binding`: how an App says what it needs outside itself. Seven kinds,
// each listed under its own key of the App's `bindings` (app.ts):
//
// - `model`: answers from the workspace's model (`ctx.ai.generate`);
// - `connectors`: some actions of a connector, through connect
//   (`ctx.connections.<alias>`);
// - `brain`: reading the Brain (recall, skills, entities) of what everyone
//   in the company may read, and remembering in it (`ctx.brain`);
// - `workflows`: independent workflows the App starts
//   (`ctx.workflows.<alias>.start`). An App never calls another App: Apps
//   that belong together are one App, and a workflow moves data between
//   Apps;
// - `people`: the organization's members (`ctx.people`), `people: true`
//   in the App's `bindings`, which its manifest holds as the one `people`
//   declaration (`peopleDeclaration`);
// - `files`: what the App's pages may do with files;
//
// and `links`, the exact origins the App's pages may link to, which
// grants no network access at all.
//
// A binding is a requirement, never a grant: it names an adapter contract
// and an alias, and the host binds it to an approved target, under the
// App's bindings, or refuses. It holds no ID, key or token, and
// building one reaches nothing. The App's bindings are the only list: any
// of its functions may use what they declare, as its kind allows
// (server.ts), and the host checks every call against them. Only an
// action reaches the network; a mutation stages starts of the App's
// workflows for after it commits; a query reaches nothing.

/** `record`, a workflow binding's `what`: an object of at most `max`. */
const checkedRecord = (
  record: unknown,
  what: string,
  max: number
): [string, unknown][] => {
  if (record === undefined) {
    return [];
  }
  if (!isPlainObject(record)) {
    return refuse(`A workflow's \`${what}\` is an object.`);
  }
  const entries = Object.entries(record);
  if (entries.length > max) {
    return refuse(`A workflow declares at most ${max} ${what}.`);
  }
  return entries;
};

/** An event's or a decision's alias in its workflow: a plain name. */
const checkedName = (name: string): string =>
  namePattern.test(name)
    ? name
    : refuse(
        `\`${name}\` isn't an event's or a decision's alias: a letter, then letters, digits or underscores, at most 64.`
      );

/** A workflow binding's `events`, as data. */
const checkedEvents = (events: unknown): Record<string, BoundWorkflowEvent> =>
  Object.fromEntries(
    checkedRecord(events, "events", workflowReferenceLimits.events).map(
      ([alias, event]) => {
        const config = checkedConfig(event, ["type", "data"]);
        const { type } = config;
        if (typeof type !== "string" || !isEventType(type)) {
          return refuse(
            `Event \`${alias}\`'s type is 1 to ${sealedBuildLimits.eventTypeLength} characters on one line, with no control character and no space at either end.`
          );
        }
        return [
          checkedName(alias),
          { type, data: structuredClone(descriptorOf(config.data)) },
        ];
      }
    )
  );

/** A workflow binding's `decisions`, as data. */
const checkedDecisions = (
  decisions: unknown
): Record<string, BoundWorkflowDecision> =>
  Object.fromEntries(
    checkedRecord(
      decisions,
      "decisions",
      workflowReferenceLimits.decisions
    ).map(([alias, decision]) => {
      const config = checkedConfig(decision, ["value", "context"]);
      return [
        checkedName(alias),
        {
          value: structuredClone(descriptorOf(config.value)),
          context: structuredClone(descriptorOf(config.context)),
        },
      ];
    })
  );

/**
 * A workflow binding's `listens`, as data: each task's path with the
 * events of `events` it listens for, each once, in name order.
 */
const checkedListens = (
  listens: unknown,
  events: Readonly<Record<string, BoundWorkflowEvent>>
): Record<string, string[]> =>
  Object.fromEntries(
    checkedRecord(listens, "listen tasks", workflowReferenceLimits.listens).map(
      ([task, aliases]) => {
        if (
          task.length === 0 ||
          task.length > workflowReferenceLimits.taskPathLength ||
          !Array.isArray(aliases) ||
          aliases.length === 0 ||
          aliases.some(
            (alias) =>
              typeof alias !== "string" || !Object.hasOwn(events, alias)
          ) ||
          new Set(aliases).size !== aliases.length
        ) {
          return refuse(
            `Listen task \`${task.slice(0, 64)}\` listens for events the workflow declares, each once.`
          );
        }
        const listed: readonly string[] = aliases;
        return [task, listed.toSorted()];
      }
    )
  );

/**
 * Binding declarations. Each answers a frozen declaration to list under
 * its key of the App's `bindings`; the host binds it.
 */
export const binding = Object.freeze({
  /**
   * Answers from the workspace's model, each at most `maxOutputTokens`
   * long. An App holds one (`ctx.ai`).
   */
  model: (config: ModelConfig): ModelBinding => {
    const checked = checkedConfig(config, ["maxOutputTokens"]);
    const { maxOutputTokens } = checked;
    if (
      typeof maxOutputTokens !== "number" ||
      !Number.isSafeInteger(maxOutputTokens) ||
      maxOutputTokens < 1 ||
      maxOutputTokens > 100_000
    ) {
      return refuse("`maxOutputTokens` is a whole number, 1 to 100 000.");
    }
    // SAFETY: built from what was checked, as `ModelBinding` holds it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return declared({
      "~binding": "model",
      alias: bindingAliases.model,
      maxOutputTokens,
    }) as ModelBinding;
  },
  /** Some of a connector's actions, by its contract (`ctx.connections.<alias>`). */
  connector: <
    const Alias extends string,
    const Contract extends ConnectorContract,
    const Actions extends readonly [
      ConnectorAction<Contract>,
      ...ConnectorAction<Contract>[],
    ],
  >(
    alias: Alias,
    config: ConnectorConfig<Contract, Actions>
  ): ConnectorBinding<Alias, Contract, Actions> => {
    const checked = checkedConfig(config, ["contract", "actions"]);
    // SAFETY: built from what was checked of the arguments the type is
    // inferred from: the alias given, and lists holding exactly the names
    // given, in order.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return declared({
      "~binding": "connectors",
      alias: checkedAlias(alias),
      contract: checkedContract(checked.contract),
      actions: checkedActions(checked.actions),
    }) as ConnectorBinding<Alias, Contract, Actions>;
  },
  /**
   * The Brain, each operation called by its name on `ctx.brain`: `"recall"`;
   * its skills, `"skills.select"` and `"skills.read"`; its entities and
   * their memories, `"entities.get"` and `"entities.find"`; and what the
   * App itself remembers, `"remember"` and `"forget"`. A recall reads
   * what everyone in the company may read and, when the permission an
   * admin binds it to names teams, what those teams may read, of the teams
   * the person a call acts for is in; skills, only what everyone in the
   * company may read. An App holds one.
   */
  brain: <
    const Operations extends readonly [BrainOperation, ...BrainOperation[]],
  >(
    config: BrainConfig<Operations>
  ): BrainBinding<Operations> => {
    const checked = checkedConfig(config, ["operations"]);
    // SAFETY: built from what was checked of the arguments the type is
    // inferred from: lists holding exactly the names given, in order.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return declared({
      "~binding": "brain",
      alias: bindingAliases.brain,
      operations: known(
        checkedList(checked.operations, "operations", appBrainOperations),
        appBrainOperations
      ),
    }) as BrainBinding<Operations>;
  },
  /**
   * An independent workflow the App starts with `args`, a completed run
   * returning `returns`: listed in the App's `bindings.workflows`, started
   * by its actions and staged by its mutations. Only ever what the App's
   * builders bind under the alias, started through the App's own
   * permission; never the engine.
   */
  workflow: <
    const Alias extends string,
    Args extends AnySchema,
    Returns extends AnySchema,
  >(
    alias: Alias,
    config: WorkflowConfig<Args, Returns>
  ): WorkflowBinding<Alias, InferInput<Args>, Infer<Returns>> => {
    const checked = checkedConfig(config, [
      "args",
      "returns",
      "events",
      "listens",
      "decisions",
    ]);
    const args = descriptorOf(checked.args);
    const returns = descriptorOf(checked.returns);
    // A start left without args takes the schema's default; args that may
    // be absent with none would be no JSON for the run to start with.
    if (args.presence === "optional") {
      refuse(
        "A workflow's args are required or have a default, never only optional."
      );
    }
    const events = checkedEvents(checked.events);
    // SAFETY: built from what was checked of the arguments the type is
    // inferred from: the alias given and the schemas' descriptors.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return declaredWorkflow({
      "~binding": "workflows",
      alias: checkedAlias(alias),
      // The descriptors, as data: what the host checks a start against.
      args: structuredClone(args),
      returns: structuredClone(returns),
      events,
      listens: checkedListens(checked.listens, events),
      decisions: checkedDecisions(checked.decisions),
    }) as WorkflowBinding<Alias, InferInput<Args>, Infer<Returns>>;
  },
  /**
   * What the App's pages may do with files through the host: upload,
   * read, attach, delete. Never a function's.
   */
  files: <
    const Operations extends readonly [FilesOperation, ...FilesOperation[]],
  >(config: {
    readonly operations: Operations;
  }): FilesBinding<Operations> => {
    const checked = checkedConfig(config, ["operations"]);
    // SAFETY: built from what was checked of the arguments the type is
    // inferred from: the operations given, in order.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return declaredForBrowser({
      "~binding": "files",
      alias: bindingAliases.files,
      operations: known(
        checkedList(checked.operations, "operations", filesOperations),
        filesOperations
      ),
    }) as FilesBinding<Operations>;
  },
  /**
   * The exact HTTPS origins the App's pages may link to. It grants no
   * network access: a page still has none.
   */
  links: <const Origins extends readonly [string, ...string[]]>(config: {
    readonly origins: Origins;
  }): LinksBinding<Origins> => {
    const checked = checkedConfig(config, ["origins"]);
    // SAFETY: built from what was checked of the arguments the type is
    // inferred from: the origins given, in order.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return declaredForBrowser({
      "~binding": "links",
      alias: bindingAliases.links,
      origins: checkedOrigins(checked.origins),
    }) as LinksBinding<Origins>;
  },
});
