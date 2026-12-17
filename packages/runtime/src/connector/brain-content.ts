import { syncAboutSchema, syncContentSchema } from "@grasp-os/shared/sync";
import { syncItemLimits } from "@grasp-os/shared/sync-limits";
import { z } from "zod";

import { contentBytes, hasBody } from "./brain-item.ts";
import { maxContentBytes } from "./content.ts";

// What connect takes as a sync of Brain items' content (brain-item.ts,
// event.ts `ContentDeclaration`): with Zod, which a connector's isolate
// never loads, so apart from what the isolate's SDK is built of.

/** A record's ID, as a content read names one. */
const recordIdSchema = z
  .string()
  .min(1)
  .max(syncItemLimits.idLength)
  .refine((id) => id.isWellFormed(), "Not well-formed text");

/**
 * What a connector answers to `syncContentMethod` for `ids`, as connect
 * takes it, never on the isolate's word: each entry an ID asked for, each
 * once, with its content (shared/sync.ts `syncContentSchema`) or null, and
 * the version the content is of where the connector says it (or, with
 * `moved`, the one the item changed to while it was read), and
 * their content together at most `maxContentBytes` as JSON, the bound of a
 * sync's page (event.ts `syncPageLimits.contentBytes`), the server having
 * answered one alone past it with none (`fitContents`). IDs not answered
 * are the Brain's to ask for again.
 */
export const syncContentResultSchemaOf = (ids: readonly string[]) =>
  z
    .strictObject({
      resultType: z.literal("complete"),
      contents: z
        .array(
          z
            .strictObject({
              id: recordIdSchema,
              content: syncContentSchema.nullable(),
              about: syncAboutSchema.optional(),
              version: z
                .string()
                .min(1)
                .max(syncItemLimits.versionLength)
                .optional(),
              moved: z.literal(true).optional(),
              unavailable: z.literal(true).optional(),
            })
            .refine(
              ({ unavailable, content, version, moved }) =>
                unavailable === undefined ||
                (content === null &&
                  version === undefined &&
                  moved === undefined),
              "An unavailable item has no content or version"
            )
            .refine(
              ({ about, content }) =>
                about === undefined || hasBody(content, about),
              "Facts must describe the body of this text or HTML mail"
            )
        )
        .max(ids.length),
    })
    .refine(({ contents }) => {
      const answered = contents.map(({ id }) => id);
      return (
        answered.every((id) => ids.includes(id)) &&
        new Set(answered).size === answered.length
      );
    }, "Only the IDs asked for, each once")
    .refine(
      ({ contents }) =>
        contents.reduce(
          (size, { content, about }) => size + contentBytes(content, about),
          0
        ) <= maxContentBytes,
      `Their content together at most ${maxContentBytes} bytes of JSON`
    );
export type SyncContentResult = z.infer<
  ReturnType<typeof syncContentResultSchemaOf>
>;
