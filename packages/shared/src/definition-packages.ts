import { z } from "zod";

import { packageSchemaUrl } from "./definition-formats.ts";
import { resourceAliasPattern } from "./function-limits.ts";
import {
  catalogBindingKinds,
  workflowNamePattern,
  workflowNamespace,
} from "./workflow-resources.ts";

// A definition package: an App's current sealed release and
// the exact workflow versions it binds, as portable source another
// deployment can build and activate again. What it may carry is this
// schema and nothing else: every object is strict, so a field core
// didn't list here fails the export instead of travelling with it. No
// platform-held secret has a field here: no connection, credential,
// approval, catalog target, parameter value, store, member, record or
// audit data; bindings are their aliases and kinds, which the destination
// binds anew. What builders wrote into source is theirs, scanned for
// known secret formats before it leaves (definition-export.ts).

/** The most workflow versions one package holds. */
export const definitionPackageMaxWorkflows = 64;

/** The most bytes of text one package holds (16 MiB). */
export const definitionPackageMaxBytes = 16 * 1024 * 1024;

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/u);
const aliasSchema = z.string().regex(resourceAliasPattern);

/**
 * A workflow version's key in a package: `workspace/<name>/<version>`, the
 * contract key definitions bind it by, its contract's semantic version.
 */
const workflowKeySchema = z
  .string()
  .max(256)
  .regex(
    new RegExp(
      `^${workflowNamespace}/${workflowNamePattern.source.slice(1, -1)}/(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)$`,
      "u"
    )
  );

/** Text files by path. */
const filesSchema = z.record(z.string().min(1).max(512), z.string());

/**
 * The binding kinds an App declares that an admin binds or grants, by
 * `~binding`: neither its workflows, which the package carries itself,
 * nor its people, which need no binding.
 */
export const appBindingKinds = [
  "model",
  "connectors",
  "brain",
  "files",
  "links",
] as const;

/**
 * Why a binding a package names isn't in it, so the destination can't
 * activate it until someone binds it:
 *
 * - `unbound`: the App's alias was bound to no workflow when it sealed;
 * - `missing`: the workflow, or the version pinned, is gone;
 * - `forbidden`: whoever exported doesn't build the workflow.
 */
export const unresolvedReasons = ["unbound", "missing", "forbidden"] as const;
export type UnresolvedReason = (typeof unresolvedReasons)[number];

/**
 * A definition package, marked by its `$schema` (D4): a package of another
 * format is refused, to be exported again, rather than read as this one.
 */
export const definitionPackageSchema = z
  .strictObject({
    $schema: z.literal(packageSchemaUrl),
    app: z.strictObject({
      /** The App's version the release sealed. */
      version: z.int().min(1),
      /** What the release's manifest says of it, by hash and version. */
      provenance: z.strictObject({
        manifestHash: sha256Schema,
        sourceTreeHash: sha256Schema,
        /** The SHA-256 of `definition`'s text, as the release names it. */
        definitionHash: sha256Schema,
        contractHash: sha256Schema,
        schemaHash: sha256Schema,
        sdkVersion: z.string().min(1).max(128),
        uiVersion: z.string().min(1).max(128),
        compilerVersion: z.string().min(1).max(128),
        /**
         * Each file the seal generated, by path: its SHA-256 only. The
         * destination generates its own, for its own IDs and bindings.
         */
        generated: z.record(z.string().min(1).max(512), sha256Schema),
      }),
      /**
       * The version's source tree, but what Grasp generates under
       * `server/_generated/`, which the destination generates anew: with it,
       * the tree hashes to `sourceTreeHash`.
       */
      files: filesSchema,
      /**
       * The version's App definition (@grasp-os/runtime's definition-types.ts), which
       * its config and schema were generated from: its tables, with their
       * stable IDs, access and bindings, as data. Its text hashes to
       * `definitionHash`. A developer's project needs none of it, and none
       * of it is code; a destination that imports the App takes it whole.
       */
      definition: z.json(),
      /**
       * The App's registration as the host read and sealed it, canonical
       * text, which the SDK reads back strictly (`readAppManifest`): what
       * a destination generates the App's references from, with its own
       * identity, without running the App's code. Derived from its source
       * alone: no ID of this deployment. Never trusted: an import seals the
       * App again from its source, and takes nothing from this but what a
       * developer's project generates for its own build.
       */
      manifest: z.string().min(1),
      /** The store contract the release was sealed against, without the store. */
      store: z
        .strictObject({
          alias: aliasSchema,
          schemaVersion: z.int().min(1),
          functionManifestHash: sha256Schema,
        })
        .nullable(),
      /** Each binding the App declares, by alias: its kind. */
      bindings: z.record(aliasSchema, z.enum(appBindingKinds)),
      /** Each workflow the App declares, by alias: its version's key, if packaged. */
      workflows: z.record(aliasSchema, workflowKeySchema.nullable()),
    }),
    /** Each workflow version reached from the App, once, by key. */
    workflows: z.record(
      workflowKeySchema,
      z.strictObject({
        provenance: z.strictObject({
          /** The version's manifest hash. */
          manifestHash: sha256Schema,
          /**
           * The SHA-256 of its workflow/1 definition as published,
           * which stays with the version: the code was generated from it.
           */
          definitionHash: sha256Schema,
          /** The build's identity. */
          buildHash: sha256Schema,
        }),
        /**
         * The TypeScript generated from its definition, as published. A
         * sensitive parameter has no value in it: the format keeps none in
         * the document.
         */
        files: filesSchema,
        /** Each catalog contract it binds, by alias: its kind. */
        bindings: z.record(aliasSchema, z.enum(catalogBindingKinds)),
      })
    ),
    /** Every workflow the App names that the package doesn't resolve. */
    unresolved: z.array(
      z.strictObject({
        alias: aliasSchema,
        reason: z.enum(unresolvedReasons),
      })
    ),
  })
  .superRefine((parsed, ctx) => {
    // The three lists say one thing: each of the App's workflows is
    // packaged under the key it names, or unresolved when it names none,
    // and the package holds nothing else.
    const unresolved = new Set(parsed.unresolved.map(({ alias }) => alias));
    const named = new Set<string>();
    for (const [alias, key] of Object.entries(parsed.app.workflows)) {
      if (
        key === null
          ? !unresolved.has(alias)
          : !Object.hasOwn(parsed.workflows, key)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["app", "workflows", alias],
          message:
            key === null
              ? "A workflow the package doesn't hold is listed as unresolved."
              : "A workflow's key names a version the package holds.",
        });
      }
      if (key !== null) {
        named.add(key);
      }
    }
    for (const key of Object.keys(parsed.workflows)) {
      if (!named.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["workflows", key],
          message: "Each workflow version is one the App's workflows name.",
        });
      }
    }
    const seenUnresolved = new Set<string>();
    for (const [index, { alias }] of parsed.unresolved.entries()) {
      if (
        !Object.hasOwn(parsed.app.workflows, alias) ||
        parsed.app.workflows[alias] !== null
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["unresolved", index, "alias"],
          message:
            "Only a workflow of the App's that names no version is unresolved.",
        });
      } else if (seenUnresolved.has(alias)) {
        ctx.addIssue({
          code: "custom",
          path: ["unresolved", index, "alias"],
          message: "Each unresolved workflow alias appears at most once.",
        });
      }
      seenUnresolved.add(alias);
    }
  })
  .meta({
    title: "Grasp definition package",
    description:
      "An App's sealed release and the workflow versions it binds, as portable source. This schema describes the shape for editors and agents; Grasp's own check of a package stays the authority.",
  });
export type DefinitionPackage = z.infer<typeof definitionPackageSchema>;
