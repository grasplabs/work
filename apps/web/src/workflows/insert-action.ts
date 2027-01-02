import { isRecord } from "@grasp-os/shared/json";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import {
  allSteps,
  documentOf,
  newStepId,
  own,
  sourceOf,
} from "./draft-document.ts";
import type {
  InsertAt,
  Inserted,
  JsonRecord,
  NewStep,
} from "./draft-document.ts";
import { errorCodesOf, newErrorCode } from "./error-codes.ts";
import {
  aliasesTaken,
  approvalAlias,
  approvalContract,
  bindCall,
  emailReplyContract,
  emailReplyType,
  modelContract,
  repliesAlias,
} from "./step-bindings.ts";
import type { ActionChoice, NewCall } from "./step-bindings.ts";
import { insertStep } from "./workflow-edit.ts";

// The steps a builder adds from the picker (canvas/action-picker.tsx): what
// each starts as, and what the draft lacks for it.

/** The first alias `document` binds of `kind`. */
const firstAlias = (document: JsonRecord, kind: "decisions"): string => {
  const bindings = own(document, "bindings");
  const held = isRecord(bindings) ? own(bindings, kind) : undefined;
  return isRecord(held) ? (Object.keys(held)[0] ?? "") : "";
};

/** An event a wait may take: the binding it comes through, and its type. */
export interface EventChoice {
  readonly alias: string;
  readonly type: string;
  /** What the binding is called: its title, else its alias. */
  readonly holder: string;
  /** A reply to the run's own mail. */
  readonly reply: boolean;
}

/**
 * The events the draft is known to take: replies to the run's own mail
 * through each binding of that contract, and the types its steps already
 * wait for through any other. Never a type nothing says a binding admits.
 */
export const eventChoices = (document: JsonRecord): EventChoice[] => {
  const bindings = own(document, "bindings");
  const events = isRecord(bindings) ? own(bindings, "events") : undefined;
  if (!isRecord(events)) {
    return [];
  }
  const waits = allSteps(document).filter(
    (step) => step.type === "waitForEvent"
  );
  return Object.entries(events).flatMap(([alias, binding]) => {
    const reply = isRecord(binding) && binding.contract === emailReplyContract;
    const holder =
      isRecord(binding) && typeof binding.title === "string"
        ? binding.title
        : alias;
    const types = reply
      ? [emailReplyType]
      : waits
          .filter((step) => step.events === alias)
          .flatMap((step): unknown[] =>
            Array.isArray(step.eventType) ? step.eventType : [step.eventType]
          )
          .filter(
            (type): type is string => typeof type === "string" && type !== ""
          );
    return [...new Set(types)].map((type) => ({ alias, type, holder, reply }));
  });
};

/**
 * What `source`'s workflow lacks for a step of `choice` to pass: the
 * workflow's model (`model`), or a decision or an event source it declares;
 * none when it has what the step needs.
 */
export const lackFor = (
  source: string,
  choice: ActionChoice
): "model" | "decisions" | "events" | null => {
  let document: JsonRecord;
  try {
    document = documentOf(source);
  } catch {
    return null;
  }
  const bindings = own(document, "bindings");
  const held = (kind: string) =>
    isRecord(bindings) && own(bindings, kind) !== undefined;
  if (choice.kind === "generate" && !held("model")) {
    return "model";
  }
  if (choice.kind === "decide" && firstAlias(document, "decisions") === "") {
    return "decisions";
  }
  // A binding no step waits on says nothing of the types it admits.
  if (choice.kind === "waitForEvent" && eventChoices(document).length === 0) {
    return "events";
  }
  return null;
};

/**
 * The step `choice` makes in `source`'s workflow, to fill in on its panel:
 * a branch with both its ways, a loop with no steps, a catch with none.
 * Where the workflow binds what the step needs, the first. Its words are in
 * the builder's language, and the draft's own from then on.
 */
export const stepFor = (
  source: string,
  choice: Exclude<ActionChoice, NewCall>,
  i18n: I18n
): NewStep => {
  const document = documentOf(source);
  switch (choice.kind) {
    case "recall": {
      return {
        type: "call",
        brain: "brain",
        action: "recall",
        args: { question: "", budget: { tokens: 1500 } },
      };
    }
    case "generate": {
      return {
        type: "generate",
        instructions: "",
        input: {},
        // Named fields, so later steps read each by its name and its
        // panel edits them; one to start with.
        returns: { kind: "object", fields: { answer: { kind: "string" } } },
      };
    }
    case "if": {
      return {
        type: "if",
        condition: { $expr: "true" },
        // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
        then: [],
        else: [],
      };
    }
    case "forEach": {
      return { type: "forEach", items: { $expr: "[]" }, do: [] };
    }
    case "repeat": {
      return { type: "repeat", do: [], until: { $expr: "true" } };
    }
    case "try": {
      return { type: "try", try: [], catch: { do: [] } };
    }
    case "decide": {
      return {
        type: "decide",
        decision: firstAlias(document, "decisions"),
        recipients: ["role:admin"],
        prompt: i18n._(msg`Can this go ahead?`),
        input: {},
        timeout: "1 day",
      };
    }
    case "wait": {
      return { type: "wait", for: "1 hour" };
    }
    case "waitForEvent": {
      const choices = eventChoices(document);
      const event = choices.find(({ reply }) => reply) ?? choices[0];
      return {
        type: "waitForEvent",
        events: event?.alias ?? "",
        eventType: event?.type ?? emailReplyType,
        timeout: "1 day",
      };
    }
    case "end": {
      // What it gives back is what the workflow says it does (early-ends.ts).
      return { type: "end" };
    }
    case "value": {
      return { type: "value", value: {} };
    }
    case "raise": {
      return {
        type: "raise",
        // The workflow's own namespace: never one of the platform's (`workflow.*`).
        error: {
          code: newErrorCode("run.stopped", errorCodesOf(document)),
          message: i18n._(msg`The run stopped here.`),
        },
      };
    }
    case "connection": {
      return {
        type: "call",
        connection: choice.alias,
        action: choice.action,
        args: {},
      };
    }
    case "app": {
      return {
        type: "call",
        app: choice.alias,
        function: choice.function,
        args: {},
      };
    }
    default: {
      return choice satisfies never;
    }
  }
};

/** A connection or an App the workflow may call, as the picker lists it. */
export interface CallableMember {
  readonly choice: ActionChoice & { kind: "connection" | "app" };
  /** The binding's title, else its alias. */
  readonly holder: string;
  /** The action or function, as its path reads. */
  readonly member: string;
  /** The binding's contract or App, which the catalog matches. */
  readonly contract: string;
}

/**
 * What `source`'s workflow may call: each App function its bindings
 * list, and each action its steps already call of each connector.
 */
export const callableMembers = (source: string): CallableMember[] => {
  let document: JsonRecord;
  try {
    document = documentOf(source);
  } catch {
    return [];
  }
  const bindings = own(document, "bindings");
  if (!isRecord(bindings)) {
    return [];
  }
  const members: CallableMember[] = [];
  const connectors = own(bindings, "connectors");
  if (isRecord(connectors)) {
    const steps = allSteps(document);
    for (const [alias, binding] of Object.entries(connectors)) {
      const title =
        isRecord(binding) && typeof binding.title === "string"
          ? binding.title
          : alias;
      const contract =
        isRecord(binding) && typeof binding.contract === "string"
          ? binding.contract
          : "";
      const actions = [
        ...new Set(
          steps.flatMap((step) =>
            step.connection === alias && typeof step.action === "string"
              ? [step.action]
              : []
          )
        ),
      ];
      for (const action of actions) {
        members.push({
          choice: { kind: "connection", alias, action },
          holder: title,
          member: action,
          contract,
        });
      }
    }
  }
  const apps = own(bindings, "apps");
  if (isRecord(apps)) {
    for (const [alias, binding] of Object.entries(apps)) {
      if (!isRecord(binding) || !isRecord(binding.functions)) {
        continue;
      }
      const title = typeof binding.title === "string" ? binding.title : alias;
      for (const [id, path] of Object.entries(binding.functions)) {
        members.push({
          choice: {
            kind: "app",
            alias,
            function: id,
            path: typeof path === "string" ? path : id,
          },
          holder: title,
          member: typeof path === "string" ? path : id,
          contract: typeof binding.app === "string" ? binding.app : "",
        });
      }
    }
  }
  return members;
};

/** Prepare a draft declaration, never an approval, together with the step that needs it. */
export const insertAction = (
  source: string,
  target: InsertAt,
  choice: ActionChoice,
  i18n: I18n
): Inserted => {
  const lack = lackFor(source, choice);
  const document = documentOf(source);
  const bindings = isRecord(document.bindings) ? document.bindings : {};
  if (lack !== null) {
    const taken = aliasesTaken(document);
    if (lack === "model") {
      bindings.model = { contract: modelContract };
    } else if (lack === "decisions") {
      bindings.decisions = {
        [newStepId(approvalAlias, taken)]: { contract: approvalContract },
      };
    } else {
      bindings.events = {
        ...(isRecord(bindings.events) ? bindings.events : {}),
        [newStepId(repliesAlias, taken)]: { contract: emailReplyContract },
      };
    }
    document.bindings = bindings;
  }
  // A call's binding and its step are one edit, so neither is there alone.
  const step =
    choice.kind === "files" ||
    choice.kind === "action" ||
    choice.kind === "function" ||
    choice.kind === "teammate"
      ? bindCall(document, choice)
      : stepFor(sourceOf(document), choice, i18n);
  return insertStep(sourceOf(document), target, step);
};
