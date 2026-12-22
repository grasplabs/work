import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { sampleRunFileId } from "@grasp-os/shared/run-files";
import { mappedInput } from "@grasp-os/shared/workflow-triggers";
import type {
  InputMapping,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import type { InboundEmail } from "@grasp-os/shared/workflows";

import { draftOf, sampleOf, shapeOfDescriptor } from "./sample-values.ts";
import { mustBeGiven, sampleFile } from "./test-samples.ts";

// A test of a draft on a sample email: what someone types stands in for a
// message to one of the workflow's email triggers, and that trigger's kept
// mapping makes the run's input of it, by the function core maps real mail
// with. A field the email doesn't fill in is said, never made up: a real
// one wouldn't start the workflow either. Pure: nothing is sent or read,
// and the attachment names the file a test's run stands on, where a real
// start names the run's own copy.

/** What someone types of a sample email. */
export interface SampleEmail {
  readonly from: string;
  readonly subject: string;
  readonly message: string;
  /** Whether it comes with one attachment. */
  readonly attachment: boolean;
}

/** An email trigger a sample email may come in at. */
export interface EmailStart {
  readonly id: string;
  /** What its builder calls it, if anything. */
  readonly name: string | undefined;
  readonly mapping: InputMapping;
}

/** The email triggers of `triggers`, active yet or not, whose mapping is known. */
export const emailStartsOf = (
  triggers: readonly WorkflowTrigger[]
): EmailStart[] =>
  triggers.flatMap(({ id, ...trigger }) =>
    trigger.kind === "email" && trigger.config !== null
      ? [{ id, name: trigger.config.name, mapping: trigger.config.input }]
      : []
  );

/** Whether `mapping` takes anything of an email's attachments. */
export const readsAttachment = ({ fields }: InputMapping): boolean =>
  Object.values(fields).some((pointer) =>
    `${pointer}/`.startsWith("/attachments/")
  );

/** `email`, sent at `at`, as core hands a trigger a message. */
const messageOf = (
  { from, subject, message, attachment }: SampleEmail,
  at: Date
): InboundEmail => ({
  id: "sample-email",
  stored: null,
  from: { name: "Alex", address: from },
  to: [{ name: "", address: "workflow@example.com" }],
  cc: [],
  subject,
  date: at.toISOString(),
  text: message,
  truncated: false,
  attachments: attachment
    ? [
        {
          filename: sampleFile,
          mimeType: "text/plain",
          size: 1024,
          file: { id: sampleRunFileId },
        },
      ]
    : [],
});

/**
 * What an email gives a run to start with, or the field that keeps it from
 * starting: one it must give and doesn't (`missing`), one that can't take
 * what it gives (`unfit`), or one the draft doesn't ask for (`surplus`).
 */
export type EmailArgs =
  | { readonly ok: true; readonly args: Readonly<Record<string, Json>> }
  | {
      readonly ok: false;
      readonly field: string;
      readonly why: "missing" | "unfit" | "surplus";
    };

/** Whether a field of `descriptor` takes `value`. */
const fits = (descriptor: Record<string, unknown>, value: Json): boolean => {
  if (value === null && descriptor.nullable === true) {
    return true;
  }
  const shape = shapeOfDescriptor(descriptor);
  const draft = draftOf(shape, value);
  return draft !== undefined && sampleOf(shape, draft).ok;
};

/** What `mapping` makes of `email` for a draft whose `args` descriptor is `descriptor`. */
export const emailArgsOf = (
  descriptor: unknown,
  mapping: InputMapping,
  email: SampleEmail,
  at: Date
): EmailArgs => {
  const fields =
    isRecord(descriptor) && isRecord(descriptor.fields)
      ? descriptor.fields
      : {};
  const args = mappedInput(mapping, messageOf(email, at));
  const surplus = Object.keys(args).find(
    (name) => !Object.hasOwn(fields, name)
  );
  if (surplus !== undefined) {
    return { ok: false, field: surplus, why: "surplus" };
  }
  for (const [field, asked] of Object.entries(fields)) {
    const value = Object.hasOwn(args, field) ? args[field] : undefined;
    if (!isRecord(asked)) {
      continue;
    }
    if (value === undefined) {
      if (mustBeGiven(asked)) {
        return { ok: false, field, why: "missing" };
      }
    } else if (!fits(asked, value)) {
      return { ok: false, field, why: "unfit" };
    }
  }
  return { ok: true, args };
};
