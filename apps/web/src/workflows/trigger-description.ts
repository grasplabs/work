import { isRecord } from "@grasp-os/shared/json";
import type {
  TriggerKind,
  TriggerSummary,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// What starts a trigger's runs, in words: one wording for the workflow's
// Triggers tab and for an admin deciding what a trigger asked for
// (activity/pending.tsx), from what the trigger is (`TriggerSummary`).

/** Each kind of trigger, in words. */
export const kindLabels = {
  schedule: msg`Schedule trigger`,
  connector: msg`Connection trigger`,
  email: msg`Email trigger`,
  webhook: msg`Webhook trigger`,
} as const satisfies Record<TriggerKind, MessageDescriptor>;

/** A field of `config` at `path`, if it is text. */
const textAt = (config: unknown, ...path: string[]): string | undefined => {
  let node: unknown = config;
  for (const key of path) {
    node = isRecord(node) ? node[key] : undefined;
  }
  return typeof node === "string" ? node : undefined;
};

/** What `trigger` is, from its configuration as its listing has it. */
export const summaryOf = ({
  kind,
  config,
  source,
  eventAction,
  eventDescription,
}: WorkflowTrigger): TriggerSummary => {
  const cron = textAt(config, "schedule", "cron");
  const timeZone = textAt(config, "schedule", "timeZone");
  const connectionId = textAt(config, "connection", "connectionId");
  return {
    kind,
    schedule:
      cron === undefined || timeZone === undefined ? null : { cron, timeZone },
    event: textAt(config, "event") ?? textAt(config, "type") ?? null,
    connection:
      connectionId === undefined
        ? null
        : {
            connectionId,
            resource: textAt(config, "connection", "resource") ?? null,
          },
    source,
    eventAction,
    eventDescription,
  };
};

/**
 * What starts a run of the trigger `summary` says, in words: `accountName`
 * names its connection (its ID otherwise), and `address` an email
 * trigger's address, for whoever may see it.
 */
export const triggerDescription = (
  summary: TriggerSummary,
  {
    accountName,
    address,
  }: { accountName?: string; address?: string | null } = {}
): string => {
  const { kind, schedule, connection } = summary;
  if (kind === "schedule") {
    const cron = schedule?.cron ?? "";
    const zone = schedule?.timeZone ?? "";
    return i18n._(msg`On the schedule ${cron}, in ${zone}`);
  }
  if (kind === "connector") {
    const account = accountName ?? connection?.connectionId ?? "";
    // What its connector says happened, in the connector's own words
    // (English), as the trigger kept it when it was made.
    const event = summary.eventDescription;
    if (event === null) {
      return i18n._(msg`When ${account} reports an event`);
    }
    return i18n._(msg`${event}, at ${account}`);
  }
  if (kind === "email") {
    if (address === undefined || address === null) {
      return i18n._(msg`When an email arrives at its own address`);
    }
    const localPart = address;
    return i18n._(msg`When an email arrives for ${localPart}`);
  }
  const type = summary.event ?? "";
  if (summary.source === null || summary.source.deleted) {
    return i18n._(msg`On ${type} events from a deleted webhook source`);
  }
  const { name } = summary.source;
  return i18n._(msg`On ${type} events from ${name}`);
};
