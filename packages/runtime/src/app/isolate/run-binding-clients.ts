import { isPlainObject } from "@grasp-os/shared/json";

import { memberName, membersOf } from "../../common/member-names.ts";
import { descriptorOf } from "../../common/sealed-descriptors.ts";
import type { AnyBinding, AppBinding } from "../bindings/binding-types.ts";
import {
  defaultBinding,
  isActionBinding,
} from "../bindings/manifest-bindings.ts";
import type { FunctionChannel } from "./function-channel.ts";

// The clients an action reaches the App's bindings through (`ctx.ai`,
// `ctx.brain`, `ctx.connections.<alias>`), built from the App's sealed
// declarations as frozen objects with no prototype: each declared action
// or operation a member, and
// nothing else. Never a `Proxy`, so a name is a member only
// if it was declared.
//
// What can go wrong, and what holds:
// - The members are names, never authority. Each member sends its alias,
//   its method and its declared name over the channel
//   (`permission(alias, "call", [action, args])`), and the host decides
//   every call there and then, against the release's sealed manifest:
//   the alias is declared, the action is among its actions, an admin bound
//   the binding and granted what it reaches, and the arguments and the
//   answer fit the contract the binding pinned. App code that builds its
//   own client, rewrites the channel's arguments or calls the channel
//   directly reaches nothing more than these members do.
// - An undeclared name isn't a member: undefined at run time (calling it
//   throws a `TypeError` before anything is sent), and a type error. With
//   no prototype, `constructor` and `hasOwnProperty` are undefined too,
//   unless declared, and `toString` always; TypeScript still lists `Object`'s own
//   members on every object type, a limit of the language, and calling one
//   throws the same way.
// - `__proto__` can't be declared (a name starts with a letter), and a
//   declared name becomes an own property, never the prototype.
// - A name that isn't an identifier (one with `-`) maps to a member as
//   member-names.ts says; two names with the same member are refused when
//   declared, so a member names exactly one action.
// - Frozen: App code can't add, replace or remove a member.
// - The runtime calls some members of a value unasked: `then` when it is
//   awaited, `toJSON` when it is stringified, `toString` and `valueOf`
//   when it becomes text or a number. An action whose member is one of
//   them is refused when declared (`checkedActions`), so no client runs an
//   action nobody called.

/**
 * `ctx.ai.generate`, over `call`: the request, and the descriptor of its
 * `output` when it asks for one, as data the host checks the answer
 * against.
 */
const generateOf =
  (call: (...args: unknown[]) => Promise<unknown>) =>
  async (request: unknown): Promise<unknown> => {
    const { output, ...rest } = isPlainObject(request) ? request : {};
    return output === undefined
      ? await call(rest)
      : await call(rest, descriptorOf(output));
  };

/**
 * The members of `names`, each a call of `call` with its own name first:
 * a connector's actions (`send-mail` as `sendMail`, member-names.ts).
 */
const callsOf = (
  names: readonly string[],
  call: (...args: unknown[]) => Promise<unknown>
): Readonly<Record<string, unknown>> =>
  membersOf(
    names.map((name) => [
      memberName(name),
      async (...args: unknown[]): Promise<unknown> => await call(name, ...args),
    ])
  );

/**
 * `ctx.brain`: its declared operations, each a call of its own name,
 * `recall` as `recall`, and a dotted one under its group: `skills.select`
 * as `skills.select`, `entities.get` as `entities.get`.
 */
const brainOf = (
  operations: readonly string[],
  call: (method: string) => (...args: unknown[]) => Promise<unknown>
): Readonly<Record<string, unknown>> => {
  const groups = new Map<string, [string, unknown][]>();
  const members: [string, unknown][] = [];
  for (const operation of operations) {
    const dot = operation.indexOf(".");
    if (dot === -1) {
      members.push([operation, call(operation)]);
    } else {
      const group = operation.slice(0, dot);
      groups.set(group, [
        ...(groups.get(group) ?? []),
        [operation.slice(dot + 1), call(operation)],
      ]);
    }
  }
  return membersOf<unknown>([
    ...members,
    ...[...groups].map(
      ([group, grouped]) => [group, membersOf(grouped)] as const
    ),
  ]);
};

/** The client of `declared`, over `channel`. */
const clientOf = (
  declared: AnyBinding,
  channel: FunctionChannel
): Readonly<Record<string, unknown>> => {
  const call =
    (method: string) =>
    async (...args: unknown[]): Promise<unknown> =>
      await channel.permission(declared.alias, method, args);
  const kind = declared["~binding"];
  if (kind === "model") {
    return membersOf([["generate", generateOf(call("generate"))]]);
  }
  if (kind === "brain") {
    return brainOf(declared.operations, call);
  }
  return callsOf(declared.actions, call("call"));
};

/**
 * The App's bindings as an action's context holds them: the model
 * (`ctx.ai`) and the Brain under their fixed aliases when declared, and
 * the connectors by alias (`ctx.connections`); and the Brain's reads
 * when it declares none (`defaultBinding`).
 */
export const bindingClientsOf = (
  bindings: readonly AppBinding[],
  channel: FunctionChannel
): Record<string, unknown> => {
  const connections: [string, unknown][] = [];
  const clients: Record<string, unknown> = {};
  const byDefault = defaultBinding(
    Object.fromEntries(bindings.map((declared) => [declared.alias, true])),
    "brain"
  );
  if (byDefault !== undefined) {
    clients.brain = clientOf(byDefault, channel);
  }
  for (const declared of bindings) {
    if (!isActionBinding(declared)) {
      continue;
    }
    const client = clientOf(declared, channel);
    if (declared["~binding"] === "connectors") {
      connections.push([declared.alias, client]);
    } else {
      clients[declared.alias] = client;
    }
  }
  return { ...clients, connections: membersOf(connections) };
};
