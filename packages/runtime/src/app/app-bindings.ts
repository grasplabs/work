import { isPlainObject } from "@grasp-os/shared/json";

import { refuser } from "../common/declaration.ts";
import { AppDefinitionError } from "./app-definition-error.ts";
import {
  isBrowserBinding,
  isBinding,
  isWorkflowBinding,
} from "./binding-checks.ts";
import { bindingAliases, peopleDeclaration } from "./binding-types.ts";
import type { AppBinding } from "./binding-types.ts";

const refuse: (message: string) => never = refuser(AppDefinitionError);

/** The kinds of an App's bindings, each its key in `bindings`, and what each holds. */
const bindingKeys: ReadonlyMap<string, string> = new Map([
  ["model", "one `binding.model`"],
  ["connectors", "a list of `binding.connector`"],
  ["brain", "one `binding.brain`"],
  ["workflows", "a list of `binding.workflow`"],
  ["people", "`true` when it reads the organization's people"],
  ["files", "one `binding.files`"],
  ["links", "one `binding.links`"],
]);

/**
 * The kinds an App holds several of, each under an alias of its own: a
 * list in its config, and an object by alias in its definition. Every
 * other kind it holds once, under its fixed alias (`bindingAliases`).
 */
export const aliasedKinds: ReadonlySet<string> = new Set([
  "connectors",
  "workflows",
]);

/** The declarations `bindings[key]` holds: one, or a list. */
const declarationsUnder = (
  bindings: Readonly<Record<string, unknown>>,
  key: string
): readonly unknown[] => {
  const held = bindings[key];
  if (held === undefined) {
    return [];
  }
  if (aliasedKinds.has(key) !== Array.isArray(held)) {
    return refuse(
      `An App's \`bindings.${key}\` is ${bindingKeys.get(key) ?? "a binding"}.`
    );
  }
  const listed: readonly unknown[] = Array.isArray(held) ? held : [held];
  return listed;
};

/** The alias of `declaration`, if `bindings[key]` may hold it. */
const aliasUnder = (declaration: unknown, key: string): string | undefined => {
  if (isWorkflowBinding(declaration)) {
    return key === "workflows" ? declaration.alias : undefined;
  }
  if (isBinding(declaration) || isBrowserBinding(declaration)) {
    return declaration["~binding"] === key ? declaration.alias : undefined;
  }
  return undefined;
};

/** `bindings`, refused unless an object of the kinds there are. */
const checkedKeys = (bindings: unknown): Readonly<Record<string, unknown>> => {
  if (!isPlainObject(bindings)) {
    return refuse("An App's `bindings` is an object of its bindings by kind.");
  }
  for (const key of Object.keys(bindings)) {
    if (!bindingKeys.has(key)) {
      refuse(
        `An App's \`bindings\` has no \`${key}\`: its kinds are ${[...bindingKeys.keys()].join(", ")}.`
      );
    }
  }
  const { people } = bindings;
  if (people !== undefined && typeof people !== "boolean") {
    refuse(
      "An App's `bindings.people` is `true` when it reads the organization's people."
    );
  }
  return bindings;
};

/**
 * Refuses a fixed alias held by another kind: no connector or workflow
 * takes one, so the host never mistakes `ai` for a connector.
 */
const requireFixedAliases = (
  bindings: ReadonlyMap<string, AppBinding>
): void => {
  for (const [kind, alias] of Object.entries(bindingAliases)) {
    const held = bindings.get(alias);
    if (held !== undefined && held["~binding"] !== kind) {
      refuse(`\`${alias}\` is the alias of the App's \`${kind}\` binding.`);
    }
  }
};

/**
 * The App's bindings, each kind under its key, as one map by alias, each
 * alias once: `people: true` as the `people` binding.
 */
export const bindingsOf = (given: unknown): Map<string, AppBinding> => {
  const declared = new Map<string, AppBinding>();
  if (given === undefined) {
    return declared;
  }
  const bindings = checkedKeys(given);
  for (const key of bindingKeys.keys()) {
    for (const declaration of key === "people"
      ? []
      : declarationsUnder(bindings, key)) {
      const alias = aliasUnder(declaration, key);
      if (
        alias === undefined ||
        !(
          isWorkflowBinding(declaration) ||
          isBinding(declaration) ||
          isBrowserBinding(declaration)
        )
      ) {
        refuse(
          `An App's \`bindings.${key}\` is ${bindingKeys.get(key) ?? "a binding"}.`
        );
      }
      if (declared.has(alias)) {
        refuse(`Two of the App's bindings have alias \`${alias}\`.`);
      }
      declared.set(alias, declaration);
    }
  }
  requireFixedAliases(declared);
  if (bindings.people === true) {
    declared.set(peopleDeclaration.alias, peopleDeclaration);
  }
  return declared;
};
