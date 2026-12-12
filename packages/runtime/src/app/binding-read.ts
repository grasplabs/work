import { isPlainObject } from "@grasp-os/shared/json";

import { readDescriptor } from "../common/value-read.ts";
import { schemaOf } from "../common/value-schema.ts";
import { refuse } from "./binding-checks.ts";
import { peopleDeclaration, bindingAliases } from "./binding-types.ts";
import type { AnyBinding, AppBinding } from "./binding-types.ts";
import { binding } from "./binding.ts";

/** `descriptor`, data a manifest holds, as the schema it describes. */
const schemaFrom = (descriptor: unknown) =>
  schemaOf(readDescriptor(descriptor, 1, { nodes: 0 }));

/** `record`'s entries each mapped by `map`; anything else as it is. */
const mappedEntries = (
  record: unknown,
  map: (entry: unknown) => unknown
): unknown =>
  isPlainObject(record)
    ? Object.fromEntries(
        Object.entries(record).map(([key, entry]) => [key, map(entry)])
      )
    : record;

/** Refuses `alias` for a binding whose alias is `fixed`. */
const fixedAlias = (alias: unknown, fixed: string): void => {
  if (alias !== fixed) {
    refuse(`A binding of this kind is always \`${fixed}\`.`);
  }
};

/**
 * The declaration `data` describes, as a manifest holds it, declared
 * again through `binding`: it passes exactly the checks a declaration
 * in code does, and anything else (an unknown kind or key, a value out of
 * bounds) throws `BindingDefinitionError` or `ValueDefinitionError`.
 * Only the host reads declarations back (host.ts).
 */
export const readBindingDeclaration = (data: unknown): AppBinding => {
  if (!isPlainObject(data)) {
    return refuse("A binding declaration is an object.");
  }
  const { "~binding": kind, alias, ...config } = data;
  if (typeof alias !== "string") {
    return refuse("A binding declaration has an alias.");
  }
  // Each constructor refuses keys its kind hasn't; `~binding` and the
  // alias are read here, the rest is its config.
  // SAFETY: each constructor checks its config at run time.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const loose = config as never;
  if (
    kind === "model" ||
    kind === "brain" ||
    kind === "files" ||
    kind === "links"
  ) {
    fixedAlias(alias, bindingAliases[kind]);
    const constructors = {
      model: binding.model,
      brain: binding.brain,
      files: binding.files,
      links: binding.links,
    } as const;
    // SAFETY: each constructor checks its config at run time, as above.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const construct = constructors[kind] as (config: never) => AnyBinding;
    return construct(loose);
  }
  if (kind === "connectors") {
    return binding.connector(alias, loose);
  }
  if (kind === "people") {
    fixedAlias(alias, bindingAliases.people);
    if (Object.keys(config).length > 0) {
      return refuse("`people` declares nothing but itself.");
    }
    return peopleDeclaration;
  }
  if (kind === "workflows") {
    const { args, returns, events, decisions, ...rest } = config;
    // SAFETY: as above: `workflow` refuses any key it doesn't take, and
    // checks every event's and decision's shape again.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const workflowConfig = {
      ...rest,
      args: schemaFrom(args),
      returns: schemaFrom(returns),
      events: mappedEntries(events, (event) =>
        isPlainObject(event)
          ? { ...event, data: schemaFrom(event.data) }
          : event
      ),
      decisions: mappedEntries(decisions, (decision) =>
        isPlainObject(decision)
          ? {
              ...decision,
              value: schemaFrom(decision.value),
              context: schemaFrom(decision.context),
            }
          : decision
      ),
    } as never;
    return binding.workflow(alias, workflowConfig);
  }
  return refuse("A binding declaration's kind isn't one this SDK knows.");
};
