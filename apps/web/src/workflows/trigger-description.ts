import type { ConnectorEventType } from "@grasp-os/shared/connect";
import { connectorEventActions } from "@grasp-os/shared/connect";
import { isRecord } from "@grasp-os/shared/json";
import type {
  TriggerKind,
  TriggerSummary,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg, select } from "@lingui/core/macro";

// What starts a trigger's runs, in words: one wording for the workflow's
// Triggers tab and for an admin deciding what a trigger asked for
// (activity/pending.tsx), from what the trigger is (`TriggerSummary`).

/**
 * Connect's own event types, which the trigger picker lists until it lists
 * a connection's events (`ConnectApi.connectionEvents`): GRA-2400 makes
 * that change and removes `connectorEventActions`.
 */
export const eventTypes = Object.keys(connectorEventActions).filter(
  (type): type is ConnectorEventType =>
    Object.hasOwn(connectorEventActions, type)
);

/** `value` as a connector event type, if it is one. */
export const eventTypeOf = (value: unknown): ConnectorEventType | undefined =>
  eventTypes.find((type) => type === value);

/** Each event type, in words. */
export const eventLabels = {
  "m365.mail.received": msg`New mail in Microsoft 365`,
  "m365.file.created": msg`A new file in Microsoft 365`,
  "google.mail.received": msg`New mail in Google`,
  "google.file.created": msg`A new file in Google Drive`,
} as const satisfies Record<ConnectorEventType, MessageDescriptor>;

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
 * Where a connection trigger listens, as its reader may see it (core's
 * `ConnectionLabel`): by its account (`named`); as the asker's own, by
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
 * is where a connection trigger listens (`unknown` otherwise), and
 * `address` an email trigger's address, for whoever may see it.
 */
export const triggerDescription = (
  summary: TriggerSummary,
  {
    connection = { where: "unknown" },
    address,
  }: { connection?: ConnectionPlace; address?: string | null } = {}
): string => {
  const { kind, schedule } = summary;
  if (kind === "schedule") {
    const cron = schedule?.cron ?? "";
    const zone = schedule?.timeZone ?? "";
    return i18n._(msg`On the schedule ${cron}, in ${zone}`);
  }
  if (kind === "connector") {
    const type = eventTypeOf(summary.event);
    const { where, account, person } = placeValues(connection);
    if (type === undefined) {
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
    const event = i18n._(eventLabels[type]);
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
