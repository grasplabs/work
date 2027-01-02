import type {
  ListedTrigger,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { formatDateTime, formatList } from "../format.ts";
import { humanized } from "../humanized.ts";
import { isUnmet, unmetBy } from "./trigger-inputs.ts";
import type { Unmet } from "./trigger-inputs.ts";

// Whether something can start a workflow now, in one state: the first
// thing that keeps it from it, so a row never says it is on beside why it
// starts nothing (workflow-triggers.tsx). Pure: from the trigger as core
// lists it and what its workflow is.

/** What of its workflow a trigger's readiness rests on. */
export interface StartedWorkflow {
  /** Its live version; null before the first is published. */
  live: number | null;
  paused: boolean;
  /** How many of the things its live version uses wait for approval, so its runs are refused; undefined while that isn't known. */
  unapproved: number | undefined;
  /** The organization's inbox; null where incoming email isn't set up, undefined where that isn't known. */
  inbox: string | null | undefined;
  /** What a run asks for as it starts; undefined when it couldn't be read. */
  args: Record<string, unknown> | null | undefined;
}

export type Readiness =
  | { is: "unmet"; unmet: Unmet }
  | {
      is:
        | "off"
        | "stopped"
        | "changed"
        | "sourceless"
        | "refused"
        | "unasked"
        | "inboxless"
        | "draft"
        | "waiting"
        | "paused"
        | "unapproved"
        | "unchecked"
        | "ready";
    };

/**
 * A trigger as its own read has it, or as its workflow's listing does,
 * which lists only those that are on and doesn't ask connect whether an
 * event changed.
 */
export type ReadTrigger = ListedTrigger &
  Partial<Pick<WorkflowTrigger, "enabled" | "eventChanged">>;

/** Whether everything that could keep `trigger` from starting a run is known. */
const isKnown = (
  { kind }: ReadTrigger,
  {
    unapproved,
    inbox,
    args,
  }: Pick<StartedWorkflow, "unapproved" | "inbox" | "args">
): boolean =>
  unapproved !== undefined &&
  args !== undefined &&
  (kind !== "email" || inbox !== undefined);

/**
 * Where `trigger` stands: `ready` once what arrives, or its time, starts a
 * run; `unchecked` where nothing is known to keep it from that, but not
 * everything that could is known.
 */
export const readinessOf = (
  trigger: ReadTrigger,
  { live, paused, unapproved, inbox, args }: StartedWorkflow
): Readiness => {
  if (trigger.enabled === false) {
    return { is: "off" };
  }
  if (trigger.stopped) {
    return { is: "stopped" };
  }
  if (trigger.eventChanged === true) {
    return { is: "changed" };
  }
  if (trigger.source?.deleted === true) {
    return { is: "sourceless" };
  }
  const unmet = unmetBy(trigger, args ?? null);
  if (isUnmet(unmet)) {
    return { is: "unmet", unmet };
  }
  const asked =
    trigger.kind === "connector"
      ? [trigger.start, trigger.events]
      : [trigger.start];
  if (asked.includes("revoked")) {
    return { is: "refused" };
  }
  if (asked.includes(null)) {
    return { is: "unasked" };
  }
  if (trigger.kind === "email" && inbox === null) {
    return { is: "inboxless" };
  }
  if (live === null) {
    return { is: "draft" };
  }
  if (asked.includes("requested")) {
    return { is: "waiting" };
  }
  if (paused) {
    return { is: "paused" };
  }
  if (unapproved !== undefined && unapproved > 0) {
    return { is: "unapproved" };
  }
  return {
    is: isKnown(trigger, { unapproved, inbox, args }) ? "ready" : "unchecked",
  };
};

/**
 * What of its own keeps a trigger from starting its workflow, whether that
 * may run or not: it waits for an approval, no email reaches it, it doesn't
 * fill in what a run asks for, or it can't for another reason (`refused`).
 */
export type Blocked = "waiting" | "inboxless" | "unmet" | "refused";

/** What of its own keeps a trigger that is on, standing as `readiness` says, from starting its workflow; null for nothing known. */
export const blockOf = ({ is }: Readiness): Blocked | null => {
  switch (is) {
    case "waiting":
    case "inboxless":
    case "unmet": {
      return is;
    }
    case "stopped":
    case "changed":
    case "sourceless":
    case "refused":
    case "unasked": {
      return "refused";
    }
    case "off":
    case "draft":
    case "paused":
    case "unapproved":
    case "unchecked":
    case "ready": {
      return null;
    }
    default: {
      return is satisfies never;
    }
  }
};

/** Whether an approval is what `trigger` still waits for, before its workflow is published or its mail set up too. */
export const awaitsApproval = (
  trigger: Pick<WorkflowTrigger, "start" | "events">,
  { is }: Readiness
): boolean =>
  (is === "waiting" || is === "draft" || is === "inboxless") &&
  (trigger.start === "requested" || trigger.events === "requested");

/** On, where what its workflow uses isn't known yet: nothing says it can start a run. */
const on = msg({ message: "On", context: "a trigger that is turned on" });

const needsAttention = msg`Needs attention`;
const needsApproval = msg`Needs approval`;

/** Each state as its badge says it; `ready` by its kind. */
const badges: Readonly<
  Record<
    Exclude<Readiness["is"], "ready">,
    { words: MessageDescriptor; variant?: BadgeVariant }
  >
> = {
  off: { words: msg({ message: "Off", context: "a trigger that is off" }) },
  stopped: { words: msg`Stopped`, variant: "warning" },
  changed: { words: needsAttention, variant: "warning" },
  sourceless: { words: needsAttention, variant: "warning" },
  unmet: { words: needsAttention, variant: "warning" },
  refused: { words: msg`Not allowed`, variant: "destructive" },
  unasked: { words: needsApproval, variant: "warning" },
  inboxless: { words: msg`Not receiving email`, variant: "warning" },
  draft: {
    words: msg({
      message: "Not published",
      context: "what starts a workflow no version of which is live",
    }),
  },
  waiting: { words: needsApproval, variant: "warning" },
  paused: {
    words: msg({ message: "Paused", context: "a workflow someone paused" }),
    variant: "warning",
  },
  unapproved: { words: needsApproval, variant: "warning" },
  unchecked: { words: on },
};

const readyWords: Readonly<Record<WorkflowTrigger["kind"], MessageDescriptor>> =
  {
    email: msg`Receiving email`,
    schedule: on,
    connector: msg`Listening`,
    webhook: msg`Listening`,
  };

/** Where `trigger` stands, as its badge says it. */
export const readinessBadge = (
  { kind }: Pick<WorkflowTrigger, "kind">,
  { is }: Readiness
): { words: MessageDescriptor; variant?: BadgeVariant } =>
  is === "ready" ? { words: readyWords[kind], variant: "success" } : badges[is];

/** Why each state but the ones below starts nothing, and what to do. */
const reasons: Readonly<Partial<Record<Readiness["is"], MessageDescriptor>>> = {
  stopped: msg`Its runs kept failing to start, so it starts no more until whoever made it turns it on again.`,
  changed: msg`This connection no longer reports this event as it did when this was set up. If the connection still offers the event, add it again. Then delete this one.`,
  sourceless: msg`Its webhook was deleted, so it starts nothing. Delete this, or add one on another webhook.`,
  refused: msg`Its approval was declined or withdrawn, so it starts nothing.`,
  unasked: msg`Nobody has been asked to approve it yet, so it starts nothing.`,
  inboxless: msg`Incoming email isn't set up for this company yet, so no email reaches it.`,
  paused: msg`It starts nothing while the workflow is paused.`,
  unapproved: msg`Something the workflow uses still needs approval, so it starts nothing.`,
};

/** What an address that starts nothing yet does with mail: said before someone forwards any to it. */
const idleAddress: Readonly<
  Partial<Record<Readiness["is"], MessageDescriptor>>
> = {
  off: msg`Emails sent to it start nothing while it's off.`,
  waiting: msg`Emails sent to it before it's approved start nothing.`,
  paused: msg`Emails sent to it while the workflow is paused start nothing.`,
  unapproved: msg`Something the workflow uses still needs approval. Emails sent to it before that start nothing.`,
};

/** Why what `unmet` names keeps its trigger from starting a run, and what to do. */
export const unmetText = (
  { missing, surplus, unfit }: Unmet,
  i18n: I18n
): string => {
  const named = [missing, unfit, surplus].find(({ length }) => length > 0);
  const fields = formatList((named ?? []).map(humanized));
  if (named === missing) {
    return i18n._(
      msg`Nothing fills in ${fields}, so it can't start a run. Edit it to choose what does.`
    );
  }
  return i18n._(
    named === unfit
      ? msg`${fields} no longer takes what fills it in, so it can't start a run. Edit it to choose what does.`
      : msg`The workflow no longer takes ${fields}, so it can't start a run. Edit it and save to leave that out.`
  );
};

/** Why `trigger` starts nothing, or when it next does, in a sentence; none where its badge says it all. */
export const readinessText = (
  trigger: WorkflowTrigger,
  readiness: Readiness,
  i18n: I18n
): string | undefined => {
  const { is } = readiness;
  if (is === "unmet") {
    return unmetText(readiness.unmet, i18n);
  }
  if (is === "draft" && trigger.kind === "email") {
    return i18n._(
      awaitsApproval(trigger, readiness)
        ? msg`It receives email once the workflow is published and this is approved. Emails sent to it before that start nothing.`
        : msg`It receives email once the workflow is published. Emails sent to it before that start nothing.`
    );
  }
  if (is === "draft") {
    return i18n._(
      awaitsApproval(trigger, readiness)
        ? msg`It starts runs once the workflow is published and this is approved.`
        : msg`It starts runs once the workflow is published.`
    );
  }
  if (is === "ready" || is === "unchecked") {
    const next =
      trigger.nextAt === null ? undefined : formatDateTime(trigger.nextAt);
    return next === undefined ? undefined : i18n._(msg`Next run: ${next}`);
  }
  if (is === "inboxless" && awaitsApproval(trigger, readiness)) {
    return i18n._(
      msg`Incoming email isn't set up for this company yet, and this trigger still needs approval. No email reaches it until both are done.`
    );
  }
  const text =
    (trigger.kind === "email" ? idleAddress[is] : undefined) ??
    (is === "waiting"
      ? msg`It starts nothing until it's approved.`
      : undefined) ??
    reasons[is];
  return text === undefined ? undefined : i18n._(text);
};
