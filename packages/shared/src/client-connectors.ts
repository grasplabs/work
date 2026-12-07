import { z } from "zod";

import { appLimits } from "./app-limits.ts";
import { appPathSchema } from "./apps.ts";
import { askLine } from "./chat.ts";
import { defineErrorFamily } from "./errors.ts";

// A client's own connector, built in Grasp by its builders and their
// agents for a system no catalogue connector covers: seen by that client
// alone. Its source is a draft in its own object, as an App's and a
// workflow's are (core's client-connectors.ts), written as files.

/**
 * A client connector's ID: `cc_` and 32 lowercase hex digits, minted by
 * core. Its connector's name and provider are this ID too, so no title a
 * person gives it can collide with a catalogue connector's name.
 */
export const clientConnectorIdSchema = z
  .string()
  .regex(/^cc_[\da-f]{32}$/u)
  .brand<"ClientConnectorId">();
export type ClientConnectorId = z.infer<typeof clientConnectorIdSchema>;

/** The most characters of a client connector's title. */
export const clientConnectorTitleMaxLength = 100;

/** What people call a client connector: free text on one line. */
export const clientConnectorTitleSchema = z
  .string()
  .trim()
  .pipe(askLine(clientConnectorTitleMaxLength));

/**
 * The most characters of one file of a connector's draft. Larger than an
 * App's (`appLimits.fileLength`): a connector's draft holds the vendor's
 * API description it is written from, and an OpenAPI document runs to a
 * megabyte or more. Bounded by the draft's store, which keeps a content
 * of at most 7 MB of UTF-8 (core's draft-store.ts, `maxRowBytes`): a
 * UTF-16 code unit takes at most 3 bytes, so this many always fit.
 */
export const clientConnectorFileLength = 2_000_000;

/**
 * Changes to a connector's draft: a file's new content by path, or null to
 * delete it. Paths as an App's (`appPathSchema`), as many at once.
 */
export const clientConnectorFileChangesSchema = z
  .record(appPathSchema, z.string().max(clientConnectorFileLength).nullable())
  .refine((changes) => Object.keys(changes).length > 0, {
    message: "At least one file",
  })
  .refine((changes) => Object.keys(changes).length <= appLimits.files, {
    message: `At most ${appLimits.files} files at once`,
  });

/** Why a call about a client connector was refused. */
export const clientConnectorErrors = defineErrorFamily({
  "connector.not_found": "This connector doesn't exist or was deleted.",
  "connector.invalid": "That isn't a valid request for a connector.",
  "connector.version_not_found":
    "This connector has no such version. It has none until it is published.",
});
