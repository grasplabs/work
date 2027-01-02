import { isPlainObject } from "@grasp-os/shared/json";
import { peopleAlias } from "@grasp-os/shared/notifications";
import type { ReadRequest, WriteRequest } from "@grasp-os/shared/store-reads";

import { KnownError } from "../../common/known-error.ts";
import type { JsonValue } from "../../common/value-descriptor.ts";
import { inspectApp } from "../app.ts";
import type { AppBinding } from "../bindings/binding-types.ts";
import { referenceName } from "../functions/function-references.ts";
import type { FunctionKind } from "../functions/server-function.ts";
import { peopleDirectory } from "../people.ts";
import { databaseReader } from "../queries/database-reader.ts";
import { databaseWriter } from "../queries/database-writer.ts";
import { eventReferenceName } from "../workflows/workflow-events.ts";
import type { EventName } from "../workflows/workflow-events.ts";
import type { FunctionChannel } from "./function-channel.ts";
import { bindingClientsOf } from "./run-binding-clients.ts";

// How an App's server functions run where its code runs: the runner looks
// a registered function up by path, builds the context of its kind over
// the invocation's channel to the trusted host, and calls its handler.
// Everything the handler does through its context is one call on the
// channel (a read, a staged write, a call of another of the App's
// functions, a permission), and the host decides each: the channel is the
// only authority App code is handed, and a context only shapes calls on
// it. The host validates the arguments before it asks for a run and the
// return after, so the runner validates neither; nor does it trust that
// a context it built limits anything (the host refuses a query's write
// whatever the runner sends).

/** Why the runner couldn't run what it was asked to. */
const unknownFunction = (): Error =>
  Object.assign(new Error("There is no such function."), {
    code: "function.not_found",
  });

/**
 * A called function's domain failure as this code's own `KnownError` class,
 * which App code catches with `instanceof`: the host sends it as an error
 * named `KnownError`, which crossing an isolate leaves a plain `Error`.
 * Anything else as it came.
 */
const asKnownError = (error: unknown): unknown => {
  if (
    !(error instanceof Error) ||
    error.name !== "KnownError" ||
    error instanceof KnownError
  ) {
    return error;
  }
  const code: unknown = Reflect.get(error, "code");
  const details: unknown = Reflect.get(error, "details");
  try {
    // SAFETY: the constructor checks every part, and throws for any it
    // refuses, which leaves the error as it came.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return new KnownError(code as string, error.message, details as JsonValue);
  } catch {
    return error;
  }
};

/**
 * The path `reference` names, or a refusal: a definition by the path it
 * is registered at, a generated reference (`api.…`, `internal.…`) by its
 * own. Which function it is, and whether the caller's kind may call it,
 * is the host's to decide.
 */
const calledPath = (
  paths: ReadonlyMap<unknown, string>,
  reference: unknown
): string => {
  const path = paths.get(reference) ?? referenceName(reference);
  if (path === undefined) {
    throw Object.assign(
      new Error("A function calls the App's functions by their references."),
      { code: "function.not_found" }
    );
  }
  return path;
};

/** The event the generated reference `event` names, or a refusal. */
const sentEvent = (event: unknown): EventName => {
  const read = eventReferenceName(event);
  if (read === undefined) {
    throw Object.assign(
      new Error(
        "A mutation sends events with its workflows' generated event references."
      ),
      { code: "function.not_found" }
    );
  }
  return read;
};

/**
 * A mutation's `ctx.sendEvent`, over `channel`: staged by the host as the
 * handler calls it, as a start is, so its place among the commit's intents
 * is the call's and its refusal the handler's to catch. The host resolves
 * the event's alias in the release it runs.
 */
const sendEventOf =
  (channel: FunctionChannel) =>
  async (event: unknown, options: unknown): Promise<void> => {
    const sent = sentEvent(event);
    const given = isPlainObject(options) ? options : {};
    await channel.permission(sent.workflow, "sendEvent", [
      sent.alias,
      given.runId,
      given.data,
    ]);
  };

/**
 * `ctx.workflows`: each of the App's workflows, by alias, whose `start`
 * is, over `channel`, for an action the start itself and for a mutation
 * its start staged with the commit. The host tells them apart by the
 * function it runs, never by this call.
 */
const workflowsOf = (
  bindings: readonly AppBinding[],
  channel: FunctionChannel
): Readonly<Record<string, unknown>> => {
  const workflows: Record<string, unknown> = {};
  for (const declared of bindings) {
    if (declared["~binding"] === "workflows") {
      workflows[declared.alias] = Object.freeze({
        start: async (args?: unknown): Promise<unknown> =>
          await channel.permission(
            declared.alias,
            "start",
            // No args travel as no argument, which JSON can carry: the
            // host applies the workflow's declared default.
            args === undefined ? [] : [args]
          ),
      });
    }
  }
  return Object.freeze(workflows);
};

/**
 * A send to people (`ctx.notifyPeople`, of an action or a mutation), over
 * `channel`: the host tells them apart by the function
 * it runs, as it does starts.
 */
const notifyPeopleOf =
  (channel: FunctionChannel) =>
  async (to: unknown, notification: unknown): Promise<unknown> =>
    await channel.permission(peopleAlias, "notify", [to, notification]);

/**
 * Runs the function registered at `path` in `registered` (an App `app`
 * made) with `args`, as the host validated them, over `channel`: its
 * handler's answer, or its failure, as thrown.
 */
export const runFunction = async (
  registered: unknown,
  path: string,
  args: unknown,
  channel: FunctionChannel
): Promise<unknown> => {
  const inspection = inspectApp(registered);
  const fn =
    typeof path === "string" ? inspection.functions.get(path) : undefined;
  if (fn === undefined) {
    throw unknownFunction();
  }
  const paths = new Map<unknown, string>();
  for (const [registeredPath, registeredFn] of inspection.functions) {
    paths.set(registeredFn, registeredPath);
  }
  const { schema } = inspection;
  const bindings = Object.values(inspection.manifest.bindings);
  const read = async (request: ReadRequest) => await channel.read(request);
  const caller =
    (kind: FunctionKind) => async (reference: unknown, callArgs: unknown) => {
      try {
        return await channel.call(kind, calledPath(paths, reference), callArgs);
      } catch (error) {
        throw asKnownError(error);
      }
    };
  // The directory, each read of which the host answers on its own.
  const common = {
    people: peopleDirectory(
      async (name, readArgs) => await channel.people(name, readArgs)
    ),
  };
  let ctx: object;
  if (fn.kind === "query") {
    ctx = { ...common, db: databaseReader(schema, read) };
  } else if (fn.kind === "mutation") {
    ctx = {
      ...common,
      db: databaseWriter(
        schema,
        read,
        async (request: WriteRequest) => await channel.write(request)
      ),
      runQuery: caller("query"),
      // Staged with the commit: the host tells a mutation's starts and
      // sends from an action's by the function it runs.
      workflows: workflowsOf(bindings, channel),
      notifyPeople: async (
        to: unknown,
        notification: unknown
      ): Promise<void> => {
        await notifyPeopleOf(channel)(to, notification);
      },
      sendEvent: sendEventOf(channel),
    };
  } else {
    ctx = {
      ...common,
      runQuery: caller("query"),
      runMutation: caller("mutation"),
      runAction: caller("action"),
      ...bindingClientsOf(bindings, channel),
      workflows: workflowsOf(bindings, channel),
      // Only a streaming action has `emit`; the host refuses any other's
      // use of the channel's `emit` all the same (`function.no_stream`).
      ...(fn.stream === null
        ? {}
        : {
            emit: async (progress: unknown): Promise<void> => {
              await channel.emit(progress);
            },
          }),
      notifyPeople: notifyPeopleOf(channel),
    };
  }
  // SAFETY: the context is the one of the function's kind, and the
  // arguments are what the host validated against its `args`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const handler = fn.handler as (ctx: object, args: unknown) => unknown;
  // Who calls, for every kind: read from the host the first time the
  // handler asks, and kept for this call, so a function that never asks
  // costs the host nothing. A host that tells it nothing fails only the
  // function that asks, with why.
  let whoCalls: Promise<unknown> | undefined;
  Object.defineProperty(ctx, "auth", {
    enumerable: true,
    value: Object.freeze({
      getUser: async (): Promise<unknown> => {
        whoCalls ??= channel.people("user", {});
        return await whoCalls;
      },
    }),
  });
  return await handler(Object.freeze(ctx), args);
};
