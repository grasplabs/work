import type { ViewedApp } from "@grasp-os/shared/apps";
import { isRecord } from "@grasp-os/shared/json";
import type {
  WorkflowAction,
  WorkflowActionInput,
  WorkflowAppFunction,
  workflowActionInputSchema,
} from "@grasp-os/shared/workflow-actions";
import { createContext, use } from "react";
import type { z } from "zod";

import { toolWords } from "../connections/tool-choices.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { readSouls } from "./souls.ts";
import type { Soul } from "./souls.ts";
import type { FileAction } from "./step-bindings.ts";

// The actions a workflow's steps may call, as core's one catalog has them
// (`workflowResources.actions`, which Grasp's chat reads too): what the
// picker lists, what an action asks for, and the words each goes by. An
// action is known by what its app says of it; nothing here lists any app's.

/** A Grasp App whose functions a step may call. */
export type CallableApp = Pick<ViewedApp, "id" | "name">;

/** Whose input is read: a bound action's, or an App's function's. */
export type WorkflowActionCall = z.infer<typeof workflowActionInputSchema>;

/** Where the actions come from: core, or a test's own. */
export interface ActionSource {
  /** What was read last, shown while it is read again: none before a first read. */
  readonly seen: () => ActionList | null;
  /** Reads what a step may call now: an app connected since is there. */
  readonly list: () => Promise<ActionList>;
  /** The Souls a step may ask for a draft. */
  readonly souls: () => Promise<readonly Soul[]>;
  /** Those read last, shown while they are read again: none before a first read. */
  readonly soulsSeen: () => readonly Soul[] | null;
  /** What an App's functions are, for whoever may use it. */
  readonly functions: (app: string) => Promise<readonly WorkflowAppFunction[]>;
  /** The contract a binding names `action` by. It gives no access. */
  readonly prepare: (
    action: WorkflowAction
  ) => Promise<{ contract: string; title: string }>;
  /** What a call asks for and answers. */
  readonly input: (call: WorkflowActionCall) => Promise<WorkflowActionInput>;
}

/** What a step may call: apps' actions, and the Apps that have functions. */
export interface ActionList {
  readonly actions: readonly WorkflowAction[];
  readonly apps: readonly CallableApp[];
}

const sources = new WeakMap<CoreConnection, ActionSource>();

/** The actions as core has them, for the builder on `core`: one for a tab, which keeps what it read. */
export const coreActions = (core: CoreConnection): ActionSource => {
  const made = sources.get(core);
  if (made !== undefined) {
    return made;
  }
  let seen: ActionList | null = null;
  let soulsSeen: readonly Soul[] | null = null;
  // A contract never changes, so what one asks for is read once.
  const inputs = new Map<string, WorkflowActionInput>();
  const read: ActionSource = {
    seen: () => seen,
    list: async () => {
      const [actions, apps] = await core.withSession(
        async (session) =>
          await Promise.all([
            session.workflowResources.actions(),
            session.apps.list(),
          ])
      );
      seen = { actions, apps };
      return seen;
    },
    souls: async () => {
      soulsSeen = await readSouls(core);
      return soulsSeen;
    },
    soulsSeen: () => soulsSeen,
    functions: async (app) =>
      await core.withSession(
        async (session) => await session.workflowResources.appFunctions(app)
      ),
    prepare: async ({ source, connector, action }) =>
      await core.withSession(
        async (session) =>
          await session.workflowResources.prepareAction({
            source,
            connector,
            action,
          })
      ),
    input: async (call) => {
      const key = "contract" in call ? `${call.contract} ${call.action}` : null;
      const known = key === null ? undefined : inputs.get(key);
      if (known !== undefined) {
        return known;
      }
      const answer = await core.withSession(
        async (session) => await session.workflowResources.actionInput(call)
      );
      if (key !== null) {
        inputs.set(key, answer);
      }
      return answer;
    },
  };
  sources.set(core, read);
  return read;
};

const Actions = createContext<ActionSource | undefined>(undefined);

/**
 * What step `step` of `document` calls, by what its binding names: an
 * app's action, one on the run's files, or an App's function; none for
 * any other step, or one whose binding isn't there.
 */
export const callOf = (
  step: Readonly<Record<string, unknown>>,
  document: Readonly<Record<string, unknown>>
): WorkflowActionCall | undefined => {
  const bindings = isRecord(document.bindings) ? document.bindings : {};
  const bound = (kind: string, alias: unknown, key: string) => {
    const held = bindings[kind];
    const binding =
      isRecord(held) && typeof alias === "string" ? held[alias] : undefined;
    const value = isRecord(binding) ? binding[key] : undefined;
    return typeof value === "string" ? value : undefined;
  };
  const app = bound("apps", step.app, "app");
  if (app !== undefined && typeof step.function === "string") {
    return { app, function: step.function };
  }
  const contract =
    bound("connectors", step.connection, "contract") ??
    bound("files", step.files, "contract");
  return contract === undefined || typeof step.action !== "string"
    ? undefined
    : { contract, action: step.action };
};

/** What `document` calls App `app`, where it binds it. */
export const appAliasOf = (
  app: string,
  document: Readonly<Record<string, unknown>>
): string => {
  const bindings = isRecord(document.bindings) ? document.bindings : {};
  const apps = isRecord(bindings.apps) ? bindings.apps : {};
  return (
    Object.keys(apps).find((alias) => {
      const binding = apps[alias];
      return isRecord(binding) && binding.app === app;
    }) ?? "app"
  );
};

/** Gives the canvas and its panels the actions. */
export const ActionsProvider = Actions.Provider;

/** The actions, where the page has them: none for who only reads the workflow. */
export const useActions = (): ActionSource | undefined => use(Actions);

/** `run`'s answer, or why it failed. Outside the components, as the React Compiler can't compile `try`. */
export const settled = async <T>(
  run: () => T | Promise<T>
): Promise<{ value: T } | { error: unknown }> => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};

/** The first sentence of what an app says an action does. */
export const firstSentence = (text: string): string => {
  const line = text.replaceAll(/\s+/gu, " ").trim();
  return /^.*?[.!?](?= |$)/u.exec(line)?.[0] ?? line;
};

/**
 * What an action is called. One of Grasp's own connectors goes by what it
 * says it does, up to its first aside, as its name is a path of its
 * vendor's ("Sends a message from a mailbox", not "Users send mail"); any
 * other by its name in words, as its description may say anything.
 */
export const actionName = ({
  source,
  action,
  app,
  description,
}: Pick<
  WorkflowAction,
  "source" | "action" | "app" | "description"
>): string => {
  if (source !== "native") {
    return toolWords(action, app);
  }
  const said = /^[^,;:.(]+/u.exec(firstSentence(description))?.[0].trim() ?? "";
  return said === "" ? toolWords(action, app) : said;
};

/** What the run's own files offer, in the order the picker lists them. */
export const fileActions = [
  "read",
  "write",
  "list",
  "delete",
] as const satisfies readonly FileAction[];

/** `text` as the words a search compares: lower case, without accents or marks. */
const wordsIn = (text: string): string[] =>
  text
    .replaceAll(/(?<lower>[a-z])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");

/** What a search looks through of one choice. */
export interface Searched {
  readonly label: string;
  /** Other words it is found by. */
  readonly words: readonly string[];
}

/**
 * Those of `choices` every word of `query` starts a word of, those whose
 * name has them all first; otherwise in the order they were. A vendor's
 * long description finds an action by a whole word of it, never by letters
 * scattered through it.
 */
export const found = <Choice extends Searched>(
  choices: readonly Choice[],
  query: string
): Choice[] => {
  const asked = wordsIn(query.replaceAll(/\be-mail/giu, "email"));
  const starts = (words: readonly string[]) =>
    asked.every((each) => words.some((word) => word.startsWith(each)));
  const named: Choice[] = [];
  const said: Choice[] = [];
  for (const choice of choices) {
    const name = wordsIn(choice.label);
    if (starts(name)) {
      named.push(choice);
    } else if (starts([...name, ...choice.words.flatMap(wordsIn)])) {
      said.push(choice);
    }
  }
  return [...named, ...said];
};
