import { isRecord } from "@grasp-os/shared/json";
import type {
  TriggerKind,
  TriggerSummary,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg, select } from "@lingui/core/macro";

import { eventNameOf } from "../connections/event-names.ts";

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

/** An email trigger's name, its label in the app, as its configuration keeps it; null for none. */
export const triggerLabel = ({
  kind,
  config,
}: Pick<WorkflowTrigger, "kind" | "config">): string | null =>
  kind === "email" ? (textAt(config, "name") ?? null) : null;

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
 * Where a connection trigger listens, as its reader may see it (core's
 * `ConnectionLabel`): by its integration and its account (`named`, its
 * `account` as `connectionName` words both); as the asker's own, by
 * that person (`asker`), or as someone's own (`someone`), never by the
 * account; as disconnected; or `unknown`, where core gave no label
 * (connect didn't answer). Never by its ID, which means nothing to whoever
 * decides.
 */
export type ConnectionPlace =
  | { where: "named"; account: string }
  | { where: "asker"; person: string }
  | { where: "someone" | "disconnected" | "unknown" };

/**
 * A place's values for a message that words each kind with a `select` on
 * `where`: each host sentence is one whole message, so each language picks
 * the form that fits it (German's dative after "bei", for one).
 */
export const placeValues = (
  place: ConnectionPlace
): { where: ConnectionPlace["where"]; account: string; person: string } => ({
  where: place.where,
  account: place.where === "named" ? place.account : "",
  person: place.where === "asker" ? place.person : "",
});

/**
 * What starts a run of the trigger `summary` says, in words: `connection`
 * is where a connection trigger listens (`unknown` otherwise). An email
 * trigger's address is shown on its own, to copy (workflow-triggers.tsx).
 */
export const triggerDescription = (
  summary: TriggerSummary,
  { connection = { where: "unknown" } }: { connection?: ConnectionPlace } = {}
): string => {
  const { kind, schedule } = summary;
  if (kind === "schedule") {
    const cron = schedule?.cron ?? "";
    const zone = schedule?.timeZone ?? "";
    return i18n._(msg`On the schedule ${cron}, in ${zone}`);
  }
  if (kind === "connector") {
    const { where, account, person } = placeValues(connection);
    // What its connector says happened: one of the release's own events in
    // the page's language, any other in the connector's own words as the
    // trigger kept them when it was made.
    const event = eventNameOf(summary.event, summary.eventDescription);
    if (event === null) {
      return i18n._(
        msg`When ${select(where, {
          named: account,
          asker: `${person}'s own account`,
          someone: "someone's own account",
          disconnected: "a connection that was disconnected",
          other: "a connection",
        })} reports an event`
      );
    }
    return i18n._(
      msg`${event}, at ${select(where, {
        named: account,
        asker: `${person}'s own account`,
        someone: "someone's own account",
        disconnected: "a connection that was disconnected",
        other: "a connection",
      })}`
    );
  }
  if (kind === "email") {
    return i18n._(msg`When an email arrives at its own address`);
  }
  const type = summary.event ?? "";
  if (summary.source === null || summary.source.deleted) {
    return i18n._(msg`On ${type} events from a deleted webhook source`);
  }
  const { name } = summary.source;
  return i18n._(msg`On ${type} events from ${name}`);
};
