import { isRecord } from "@grasp-os/shared/json";
import { formatLimits } from "@grasp-os/workflow-schema/format";

import {
  StepEditError,
  allSteps,
  documentOf,
  expressionsIn,
  newStepId,
  own,
  sourceOf,
  stepWithId,
} from "./draft-document.ts";
import type { JsonRecord, NewStep } from "./draft-document.ts";
import type { Soul } from "./souls.ts";

// What a workflow's steps may use, its `bindings`: bound as a step needs it, and
// dropped with the last step that did.

/**
 * The contract of the workflow's own model, which every release ships (core's
 * builtins/release-contracts.ts).
 */
export const modelContract = "grasp/model-step";

/**
 * The contract of a person's approval, which every release ships (core's
 * builtins/release-contracts.ts).
 */
export const approvalContract = "grasp/approval";

/**
 * The contract of replies to a run's own mail, which every release ships, and
 * the event it sends (core's builtins/release-contracts.ts).
 */
export const emailReplyContract = "grasp/email-reply";
export const emailReplyType = "grasp.email.reply";

/**
 * The contract of a run's own files, which every release ships (core's
 * builtins/release-contracts.ts).
 */
const filesContract = "grasp/files";

/** The aliases `insertAction` gives the approval, the replies and the files it declares, numbered where taken. */
export const approvalAlias = "approval";
export const repliesAlias = "replies";
const filesAlias = "runFiles";

/** Whether `binding` says its `contract` and nothing more, as `insertAction` declares one. */
const isBare = (binding: unknown, contract: string): boolean =>
  isRecord(binding) &&
  Object.keys(binding).length === 1 &&
  binding.contract === contract;

/** Whether `alias` is `base`, or `base` numbered. */
const isAliasOf = (alias: string, base: string): boolean =>
  alias.startsWith(base) && /^\d*$/u.test(alias.slice(base.length));

/** Whether `expression` may read the reply address of `alias`: `inbox` with another's name is the one that can't. */
const readsInbox = (expression: string, alias: string): boolean =>
  [
    ...expression.matchAll(/\binbox\b(?:\s*(?:\?\s*)?\.\s*(?<name>[\w$]+))?/gu),
  ].some(({ groups }) => groups?.name === undefined || groups.name === alias);

/** Whether `step` calls through files binding `alias`, keeps a file in it or attaches files from it. */
const usesFiles = (step: JsonRecord, alias: string): boolean =>
  [step.files, step.into, step.from].includes(alias);

/**
 * Drops from `document` each declaration that was there for the steps in
 * `removed` alone, so a step added and deleted again leaves nothing to
 * approve at Publish: only one just as `insertAction` makes it, which says
 * nothing of its own. One nothing used before stays, as one with a title
 * or another name does: those are someone's own. An app's action, an App's
 * function and a Soul are dropped whatever they are called: each is there to
 * be called, and an admin would approve what no step calls any more.
 */
export const dropLastUses = (
  document: JsonRecord,
  removed: readonly JsonRecord[]
): void => {
  const bindings = own(document, "bindings");
  if (!isRecord(bindings)) {
    return;
  }
  const { bindings: _bindings, ...rest } = document;
  const left = allSteps(document);
  const lost = (used: (step: JsonRecord) => boolean): boolean =>
    removed.some(used) && !left.some(used);
  if (
    isBare(bindings.model, modelContract) &&
    lost(({ type }) => type === "generate")
  ) {
    Reflect.deleteProperty(bindings, "model");
  }
  /** Drops the bare bindings of `kind` that `isLost`, and the kind with its last. */
  const drop = (
    kind: "decisions" | "events" | "files",
    base: string,
    contract: string,
    isLost: (alias: string) => boolean
  ): void => {
    const held = own(bindings, kind);
    if (!isRecord(held)) {
      return;
    }
    const gone = Object.keys(held).filter(
      (alias) =>
        isAliasOf(alias, base) && isBare(held[alias], contract) && isLost(alias)
    );
    for (const alias of gone) {
      Reflect.deleteProperty(held, alias);
    }
    if (gone.length > 0 && Object.keys(held).length === 0) {
      Reflect.deleteProperty(bindings, kind);
    }
  };
  drop("decisions", approvalAlias, approvalContract, (alias) =>
    lost(({ decision }) => decision === alias)
  );
  drop("files", filesAlias, filesContract, (alias) =>
    lost((step) => usesFiles(step, alias))
  );
  for (const [kind, key] of [
    ["connectors", "connection"],
    ["teammates", "teammate"],
  ] as const) {
    const held = own(bindings, kind);
    if (!isRecord(held)) {
      continue;
    }
    const gone = Object.keys(held).filter((alias) =>
      lost((step) => step[key] === alias)
    );
    for (const alias of gone) {
      Reflect.deleteProperty(held, alias);
    }
    if (gone.length > 0 && Object.keys(held).length === 0) {
      Reflect.deleteProperty(bindings, kind);
    }
  }
  const apps = own(bindings, "apps");
  if (isRecord(apps)) {
    for (const [alias, binding] of Object.entries(apps)) {
      const functions = isRecord(binding) ? binding.functions : undefined;
      if (!isRecord(functions)) {
        continue;
      }
      const gone = Object.keys(functions).filter((id) =>
        lost((step) => step.app === alias && step.function === id)
      );
      for (const id of gone) {
        Reflect.deleteProperty(functions, id);
      }
      if (gone.length > 0 && Object.keys(functions).length === 0) {
        Reflect.deleteProperty(apps, alias);
      }
    }
    if (Object.keys(apps).length === 0) {
      Reflect.deleteProperty(bindings, "apps");
    }
  }
  drop("events", repliesAlias, emailReplyContract, (alias) => {
    const reads = (value: unknown) =>
      expressionsIn(value).some((each) => readsInbox(each, alias));
    const waits = ({ events }: JsonRecord) => events === alias;
    return (
      (removed.some(waits) || reads(removed)) &&
      !(left.some(waits) || reads(rest))
    );
  });
  if (Object.keys(bindings).length === 0) {
    Reflect.deleteProperty(document, "bindings");
  }
};

/** What a step does with the run's own files. */
export type FileAction = "read" | "write" | "list" | "delete";

/** What the action picker offers: a kind of step, or a call: of a binding's member, of the run's files, or of an action, a function or a Soul the workflow doesn't bind yet. */
export type ActionChoice =
  | {
      readonly kind:
        | "generate"
        | "recall"
        | "if"
        | "forEach"
        | "repeat"
        | "try"
        | "decide"
        | "wait"
        | "waitForEvent"
        | "end"
        | "value"
        | "raise";
    }
  | {
      readonly kind: "connection";
      readonly alias: string;
      readonly action: string;
    }
  | {
      readonly kind: "app";
      readonly alias: string;
      readonly function: string;
      readonly path: string;
    }
  | {
      readonly kind: "files";
      readonly action: FileAction;
      /** What its step is called. */
      readonly called: string;
    }
  | {
      /** An app's action, by the contract core made of it (`prepareAction`). */
      readonly kind: "action";
      readonly contract: string;
      /** What core calls the binding. */
      readonly title: string;
      readonly action: string;
      readonly called: string;
      /** It answers a file, which the run then keeps. */
      readonly answersFile: boolean;
    }
  | {
      /** A function of a Grasp App. */
      readonly kind: "function";
      readonly app: string;
      /** The App's own title. */
      readonly title: string;
      readonly function: string;
      readonly path: string;
      readonly called: string;
    }
  | {
      /** A draft of a Soul's. */
      readonly kind: "teammate";
      readonly teammate: Pick<Soul, "teammateId" | "name">;
      readonly called: string;
    };

/** A call of what the workflow may not bind yet: its binding and its step are made together (`insertAction`). */
export type NewCall = ActionChoice & {
  kind: "files" | "action" | "function" | "teammate";
};

/** Every alias `document` binds, of any kind, and those that name the workflow's model and the Brain without one. */
export const aliasesTaken = (document: JsonRecord): Set<string> => {
  const bindings = own(document, "bindings");
  return new Set([
    "ai",
    "brain",
    ...Object.values(isRecord(bindings) ? bindings : {}).flatMap((group) =>
      isRecord(group) ? Object.keys(group) : []
    ),
  ]);
};

/** The bindings of `kind` in `document`, made where there are none. */
const bindingsOf = (
  document: JsonRecord,
  kind: "connectors" | "files" | "apps" | "teammates"
): JsonRecord => {
  const bindings = isRecord(document.bindings) ? document.bindings : {};
  document.bindings = bindings;
  const held = isRecord(bindings[kind]) ? bindings[kind] : {};
  bindings[kind] = held;
  return held;
};

/** The files binding of `document`, the first it has, else one declared now. */
const boundFiles = (document: JsonRecord): string => {
  const taken = aliasesTaken(document);
  const held = bindingsOf(document, "files");
  const [first] = Object.keys(held);
  if (first !== undefined) {
    return first;
  }
  const alias = newStepId(filesAlias, taken);
  held[alias] = { contract: filesContract };
  return alias;
};

/** What `document` calls `soul`, declared now where it isn't yet. */
const boundSoul = (
  document: JsonRecord,
  { teammateId, name }: Pick<Soul, "teammateId" | "name">
): string => {
  const taken = aliasesTaken(document);
  const held = bindingsOf(document, "teammates");
  const known = Object.keys(held).find((each) => {
    const binding = held[each];
    return isRecord(binding) && binding.teammate === teammateId;
  });
  if (known !== undefined) {
    return known;
  }
  const alias = newStepId(name, taken);
  held[alias] = { teammate: teammateId };
  return alias;
};

/**
 * A call of `choice`, its binding declared in `document` unless it has it
 * already: an action by its contract, a function by its App, a draft by its
 * Soul. A declaration asks for access and gives none: an admin approves it,
 * but a Soul's, which any colleague may give work.
 */
export const bindCall = (document: JsonRecord, choice: NewCall): NewStep => {
  const title = choice.called.slice(0, formatLimits.titleLength);
  if (choice.kind === "files") {
    return {
      type: "call",
      title,
      files: boundFiles(document),
      action: choice.action,
      args: {},
    };
  }
  if (choice.kind === "teammate") {
    return {
      type: "call",
      title,
      teammate: boundSoul(document, choice.teammate),
      action: "draft",
      args: {},
    };
  }
  const taken = aliasesTaken(document);
  if (choice.kind === "action") {
    const held = bindingsOf(document, "connectors");
    let alias = Object.keys(held).find((each) => {
      const binding = held[each];
      return isRecord(binding) && binding.contract === choice.contract;
    });
    if (alias === undefined) {
      alias = newStepId(choice.title, taken);
      held[alias] = { contract: choice.contract, title: choice.title };
    }
    return {
      type: "call",
      title,
      connection: alias,
      action: choice.action,
      ...(choice.answersFile ? { into: boundFiles(document) } : {}),
      args: {},
    };
  }
  const held = bindingsOf(document, "apps");
  let alias = Object.keys(held).find((each) => {
    const binding = held[each];
    return isRecord(binding) && binding.app === choice.app;
  });
  alias ??= newStepId(choice.title, taken);
  const was = held[alias];
  const binding: JsonRecord = isRecord(was) ? was : { app: choice.app };
  held[alias] = {
    ...binding,
    functions: {
      ...(isRecord(binding.functions) ? binding.functions : {}),
      [choice.function]: choice.path,
    },
  };
  return {
    type: "call",
    title,
    app: alias,
    function: choice.function,
    args: {},
  };
};

/** `source` with step `id` asking `soul` instead; the one it asked goes with its last step. */
export const askSoul = (
  source: string,
  id: string,
  soul: Pick<Soul, "teammateId" | "name">
): string => {
  const document = documentOf(source);
  const step = stepWithId(document, id);
  if (step?.teammate === undefined) {
    throw new StepEditError("The step no longer asks a Soul.");
  }
  const was = { ...step };
  step.teammate = boundSoul(document, soul);
  dropLastUses(document, [was]);
  return sourceOf(document);
};

/** The ID of the Soul step `step` of `document` asks, where it asks one it declares. */
export const soulAsked = (
  step: Readonly<JsonRecord>,
  document: Readonly<JsonRecord>
): string | undefined => {
  const { bindings } = document;
  const held = isRecord(bindings) ? bindings.teammates : undefined;
  const binding =
    isRecord(held) && typeof step.teammate === "string"
      ? own(held, step.teammate)
      : undefined;
  return isRecord(binding) && typeof binding.teammate === "string"
    ? binding.teammate
    : undefined;
};

/** Whether `value` is details by name, no expression in their place. */
const isDetails = (value: unknown): boolean =>
  isRecord(value) && own(value, "$expr") === undefined;

/** Whether `args` attach a file of the run, as an action that takes files is given each (`{ file: <its ID> }`). */
const attachesFiles = (args: unknown): boolean => {
  const held = isRecord(args) ? own(args, "attachments") : undefined;
  return (
    Array.isArray(held) &&
    held.length > 0 &&
    held.every(
      (each) =>
        isRecord(each) && Object.keys(each).length === 1 && "file" in each
    )
  );
};

/**
 * `source` with step `id`'s call given the run's files to attach from once
 * it attaches one, declared where the workflow hasn't, and none once it
 * attaches none. Nothing else of it changes.
 */
export const withAttachedFiles = (source: string, id: string): string => {
  const document = documentOf(source);
  const step = stepWithId(document, id);
  if (step?.type !== "call" || step.connection === undefined) {
    return source;
  }
  const { args } = step;
  if (step.from === undefined && attachesFiles(args)) {
    step.from = boundFiles(document);
    return sourceOf(document);
  }
  const held = isRecord(args) ? own(args, "attachments") : undefined;
  const none =
    (args === undefined || isDetails(args)) &&
    (held === undefined || (Array.isArray(held) && held.length === 0));
  if (step.from === undefined || !none) {
    return source;
  }
  const was = { ...step };
  Reflect.deleteProperty(step, "from");
  dropLastUses(document, [was]);
  return sourceOf(document);
};
