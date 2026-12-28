import { z } from "zod";

import { appLimits } from "./app-limits.ts";
import { appPathSchema } from "./apps.ts";
import {
  specSchemeSchema,
  specUrlSchema,
  toolReachSchema,
} from "./connector-specs.ts";
import type { clientConnectorIdSchema } from "./connectors.ts";
import type { DraftProblem } from "./drafts.ts";
import { defineErrorFamily } from "./errors.ts";
import { askLine } from "./visible-text.ts";

// A client's own connector, built in Grasp by its builders and their
// agents for a system no catalogue connector covers: seen by that client
// alone. Its source is a draft in its own object, as an App's and a
// workflow's are (core's connections/client-connectors.ts), written as files.

/** A client connector's ID (`clientConnectorIdSchema`, @grasp-os/shared/connectors). */
export type ClientConnectorId = z.infer<typeof clientConnectorIdSchema>;

/** The most characters of a client connector's title. */
export const clientConnectorTitleMaxLength = 100;

/** What people call a client connector: free text on one line. */
export const clientConnectorTitleSchema = z
  .string()
  .trim()
  .pipe(askLine(clientConnectorTitleMaxLength));

/**
 * How large a connector's draft may grow: as many files as an App, and at
 * most `totalLength` characters in all of them together, which bounds one
 * file too.
 *
 * Larger than an App's (`appLimits`): a connector's draft holds the
 * vendor's API description it is written from, and an OpenAPI document
 * runs to a megabyte or more (a 1.06 MB one, with the connector's source
 * beside it, fits). Bounded by what one read of the whole draft carries:
 * `drafts.files` answers it in one message to the browser, of at most
 * 14 MiB in UTF-16 code units (core's rpc/target.ts), and JSON escapes a
 * character to at most 6 of them, so a draft at this limit always fits
 * (measured in core's connector-drafts.test.ts). And by the draft's
 * store, which keeps a content of at most 7 MB of UTF-8 (core's
 * apps/drafts/store.ts): a UTF-16 code unit takes at most 3 bytes.
 */
export const clientConnectorLimits = {
  files: appLimits.files,
  totalLength: 2_000_000,
} as const;

/**
 * Changes to a connector's draft: a file's new content by path, or null to
 * delete it. Paths as an App's (`appPathSchema`), as many at once.
 */
export const clientConnectorFileChangesSchema = z
  .record(
    appPathSchema,
    z.string().max(clientConnectorLimits.totalLength).nullable()
  )
  .refine((changes) => Object.keys(changes).length > 0, {
    message: "At least one file",
  })
  .refine(
    (changes) => Object.keys(changes).length <= clientConnectorLimits.files,
    { message: `At most ${clientConnectorLimits.files} files at once` }
  );

/**
 * Where a connector's draft keeps what it is made of: the module that
 * exports it (`entry`), which its builders write; the tools generated from
 * its vendor's spec (`tools`), which regeneration replaces; and the spec
 * itself, as JSON or YAML, which is no part of its code (`specs`).
 */
export const clientConnectorFiles = {
  entry: "connector.ts",
  tools: "tools.gen.ts",
  specs: { json: "openapi.json", yaml: "openapi.yaml" },
} as const;

/** The path a spec is kept at in a connector's draft: JSON as itself, anything else as YAML. */
export const specPathOf = (spec: string): string =>
  spec.trimStart().startsWith("{")
    ? clientConnectorFiles.specs.json
    : clientConnectorFiles.specs.yaml;

/** Whether `path` is where a draft keeps its spec, which is checked as no code. */
export const isSpecPath = (path: string): boolean =>
  Object.values<string>(clientConnectorFiles.specs).includes(path);

/** A client connector, as its builders list it. */
export interface ClientConnector {
  id: ClientConnectorId;
  title: string;
  /** The member who created it. */
  createdBy: string;
  createdAt: string;
}

/**
 * A connector to create from its vendor's OpenAPI spec (`spec`, its text),
 * read from `url`, an HTTPS address its relative servers are read against
 * and its generated tools record. `scheme` names the spec's security
 * scheme where it offers several; `reach` says whom its tools reach, which
 * no spec says (`others` unless it is less).
 */
export const clientConnectorFromSpecSchema = z.strictObject({
  title: clientConnectorTitleSchema,
  spec: z.string().min(1).max(clientConnectorLimits.totalLength),
  url: specUrlSchema,
  scheme: specSchemeSchema.optional(),
  reach: toolReachSchema.optional(),
});
export type ClientConnectorFromSpec = z.input<
  typeof clientConnectorFromSpecSchema
>;

/**
 * What creating a connector from a spec made: the connector, its draft
 * holding the spec and the tools generated from it (`tools` of them, the
 * operations left out listed up to 50 and the rest counted); or, with
 * nothing created, what is wrong with the spec.
 */
export type ClientConnectorFromSpecAnswer =
  | {
      ok: true;
      connector: ClientConnector;
      tools: number;
      skipped: { operation: string; reason: string }[];
      moreSkipped: number;
    }
  | { ok: false; problems: DraftProblem[] };

/**
 * The company's own connectors (`session.clientConnectors`), for its
 * admins and builders, who read and write every one of them; anyone else
 * is refused (`role.forbidden`). A connector's draft is read, written and
 * checked through `drafts` (subject kind `connector`).
 */
export interface ClientConnectorsApi {
  /** Every connector not deleted, newest first. */
  list: () => Promise<ClientConnector[]>;
  /** One connector; `connector.not_found` for one deleted or never made. */
  get: (connector: string) => Promise<ClientConnector>;
  /** A new connector titled `title`, its draft empty. */
  create: (title: string) => Promise<ClientConnector>;
  /**
   * A new connector from its vendor's spec, its tools generated into its
   * draft beside the spec; nothing is created when the spec gives none.
   */
  createFromSpec: (
    request: ClientConnectorFromSpec
  ) => Promise<ClientConnectorFromSpecAnswer>;
  /** Deletes a connector and erases its draft. */
  delete: (connector: string) => Promise<void>;
}

/** Why a call about a client connector was refused. */
export const clientConnectorErrors = defineErrorFamily({
  "connector.not_found": "This connector doesn't exist or was deleted.",
  "connector.invalid": "That isn't a valid request for a connector.",
  "connector.too_large":
    "This connector's files are too large together. Remove or shorten a file, then save again.",
  "connector.version_not_found":
    "This connector has no such version. It has none until it is published.",
});
