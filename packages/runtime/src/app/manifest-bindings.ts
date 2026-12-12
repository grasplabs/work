import type { AppManifest } from "./app-types.ts";
import { bindingAliases } from "./binding-types.ts";
import type { AnyBinding, AppBinding, BrainBinding } from "./binding-types.ts";

/** A binding's kind, as a manifest files it (`~binding`). */
type AppBindingKind = AppBinding["~binding"];

/** The binding of kind `Kind`. */
type BindingOfKind<Kind extends AppBindingKind> = Extract<
  AppBinding,
  { readonly "~binding": Kind }
>;

/** Whether `declared` is of kind `kind`. */
const isOfKind = <Kind extends AppBindingKind>(
  declared: AppBinding,
  kind: Kind
): declared is BindingOfKind<Kind> => declared["~binding"] === kind;

/**
 * The binding `manifest` declares under `alias`, if it is of kind
 * `kind`: what the host checks a use against, so an alias of another kind
 * (a workflow named where a connector is asked for) is none.
 */
export const declaredBinding = <Kind extends AppBindingKind>(
  manifest: Pick<AppManifest, "bindings">,
  alias: unknown,
  kind: Kind
): BindingOfKind<Kind> | undefined => {
  const declared =
    typeof alias === "string" && Object.hasOwn(manifest.bindings, alias)
      ? manifest.bindings[alias]
      : undefined;
  return declared !== undefined && isOfKind(declared, kind)
    ? declared
    : undefined;
};

/** The bindings of kind `kind` that `manifest` declares, in alias order. */
export const declaredBindings = <Kind extends AppBindingKind>(
  manifest: Pick<AppManifest, "bindings">,
  kind: Kind
): BindingOfKind<Kind>[] =>
  Object.keys(manifest.bindings)
    .toSorted()
    .flatMap((alias) => declaredBinding(manifest, alias, kind) ?? []);

/** The kinds of binding an action reaches through `ctx`. */
const reachedKinds: ReadonlySet<AppBindingKind> = new Set([
  "model",
  "connectors",
  "brain",
]);

/** Whether `declared` is one an action reaches through `ctx`. */
export const isActionBinding = (declared: AppBinding): declared is AnyBinding =>
  reachedKinds.has(declared["~binding"]);

/**
 * The binding an action reaches under `alias` (`ctx.ai`,
 * `ctx.connections.<alias>`, …) that `manifest` declares, if any: never a
 * workflow, a pages' binding or `people`.
 */
export const actionBinding = (
  manifest: Pick<AppManifest, "bindings">,
  alias: unknown
): AnyBinding | undefined => {
  const declared =
    typeof alias === "string" && Object.hasOwn(manifest.bindings, alias)
      ? manifest.bindings[alias]
      : undefined;
  return declared !== undefined && isActionBinding(declared)
    ? declared
    : undefined;
};

/**
 * The Brain's reads: what an App that declares no `brain` binding
 * reads by default (GRA-2218), of only what everyone in the company may
 * read. Remembering, forgetting and a team's content need the
 * declaration, and an admin's approval of it.
 */
export const brainReads = [
  "recall",
  "skills.select",
  "skills.read",
  "entities.get",
  "entities.find",
] as const;

/** The Brain an App reaches when it declares none: its reads. */
export const brainByDefault: BrainBinding<typeof brainReads> = Object.freeze({
  "~binding": "brain",
  alias: bindingAliases.brain,
  operations: brainReads,
});

/**
 * The Brain an action reaches by default under `alias` (`brainByDefault`):
 * only when `alias` is the Brain's and `bindings` hold no binding
 * under it, so declaring one, of any kind, always wins.
 */
export const defaultBinding = (
  bindings: Readonly<Record<string, unknown>>,
  alias: unknown
): BrainBinding<typeof brainReads> | undefined =>
  alias === bindingAliases.brain && !Object.hasOwn(bindings, alias)
    ? brainByDefault
    : undefined;

/** The bindings an action reaches that `manifest` declares, in alias order. */
export const actionBindings = (
  manifest: Pick<AppManifest, "bindings">
): AnyBinding[] =>
  Object.keys(manifest.bindings)
    .toSorted()
    .flatMap((alias) => actionBinding(manifest, alias) ?? []);
