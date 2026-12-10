import type {
  ConnectionEvent,
  ListedConnection,
} from "@grasp-os/shared/connect";
import type { EventSource } from "@grasp-os/shared/event-sources";
import { taggedAddress } from "@grasp-os/shared/inbound-mail";
import type { PermissionRequest } from "@grasp-os/shared/permissions";
import type { WorkflowStartForm } from "@grasp-os/shared/workflow-resources";
import type { WorkflowTrigger } from "@grasp-os/shared/workflow-triggers";
import {
  triggerEventsRequest,
  triggerStartRequest,
} from "@grasp-os/shared/workflow-triggers";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@grasp-os/ui/components/empty";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Form, FormRow } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  CableIcon,
  CalendarIcon,
  Icon,
  LinkIcon,
  MailIcon,
  PlusIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg, ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useState } from "react";
import { z } from "zod";

import { eventNameOf } from "../connections/event-names.ts";
import type { CoreConnection } from "../core-connection.ts";
import { ErrorText } from "../error-text.tsx";
import { codeOf, failureText } from "../error-words.ts";
import { formatDateTime } from "../format.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { useHeldDialog } from "./held-dialog.ts";
import { workflowVersions } from "./reads.ts";
import { SectionCard } from "./section-card.tsx";
import { inputSketchOf } from "./start-input.ts";
import { ExpectedInput } from "./start-run.tsx";
import {
  summaryOf,
  triggerDescription,
  triggerLabel,
} from "./trigger-description.ts";

// An independent workflow's Triggers, in its Settings (GRA-1303): what starts it on
// its own, as core lists its triggers (`workflowResources.triggers`):
// every one to its builders and the organization's admins, a person's own
// to anyone else. Its builders add a schedule (a cron expression in a time
// zone, with the input each run starts with) or a connection's event (a
// connection first, then one of the events it reports, in its connector's
// words, with how the event becomes the run's input)
// or an email to an address of its own (the organization's inbox with
// `+` and a code nobody can guess, which core makes; the name they give
// it is only its label), with how the message becomes the run's input,
// shown by its label and its whole address, with a button to copy it;
// where the deployment has no inbox, each says inbound mail isn't set
// up. A trigger starts the workflow's live version, whichever
// that is as it starts, and acts for whoever made it: they alone turn it
// on again; its builders
// and admins turn it off and delete it (deleting asks first). A schedule
// whose starts kept failing stopped, and says so, with Turn on again for
// its owner. Core decides every change again (trigger-resources.ts) and
// what it refuses is said where it was asked; nothing starts until an
// admin grants the trigger `start` on the workflow, and a connector
// trigger hears nothing until one grants it its event's read on its
// connection; core asks for both as the trigger is created. Each trigger
// says while it waits for either, and once refused offers to ask again
// for whatever was refused. A connection's trigger whose connection now
// reports its event otherwise (a release of its connector changed how)
// says it no longer listens, and to add it again. One compact card, a
// row per trigger with its
// kind's mark (a provider's mark waits for the product's brand logos,
// which Damsko draws none of); a new trigger is added in a dialog.
//
// A webhook trigger (GRA-1560) starts on the events of one of the
// workspace's event sources, of one type, chosen by name: an admin makes
// the sources, with their URLs and secrets, in Settings › Incoming events.

/** What starts a run of `trigger`, in words; an email trigger by its name when it has one. */
const TriggerWhat = ({
  trigger,
  connections,
}: {
  trigger: WorkflowTrigger;
  connections: readonly ListedConnection[];
}) => {
  const label = triggerLabel(trigger);
  if (label !== null) {
    return label;
  }
  const summary = summaryOf(trigger);
  const found = connections.find(
    (each) => each.id === summary.connection?.connectionId
  );
  // The builder's own connections list names it; where that list hasn't
  // it (connect didn't answer), its ID, as this tab always has.
  const account =
    found?.accountName ?? found?.provider ?? summary.connection?.connectionId;
  return triggerDescription(
    summary,
    account === undefined ? {} : { connection: { where: "named", account } }
  );
};

const styles = stylex.create({
  triggers: { display: "flex", flexDirection: "column", gap: space["4"] },
  // Under a row's title: its state, and what it waits for.
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  lines: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
    paddingTop: space["1"],
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["1"],
  },
  // What core said is wrong with a config it refused, one line each.
  issues: {
    margin: 0,
    paddingInlineStart: space["5"],
    color: colors.destructive,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
});

/** The kind of trigger's icon. */
const kindIcons: Record<WorkflowTrigger["kind"], IconData> = {
  schedule: CalendarIcon,
  email: MailIcon,
  webhook: LinkIcon,
  connector: CableIcon,
};

/**
 * Where an email trigger's mail goes: its whole address, the
 * organization's inbox with its tag, with a button to copy it; or that no
 * email reaches it while the organization has no inbox.
 */
const TriggerAddress = ({
  trigger,
  inbox,
}: {
  trigger: WorkflowTrigger;
  inbox: string | null;
}) => {
  const { t } = useLingui();
  if (inbox === null || trigger.address === null) {
    return (
      <Text as="span" color="muted" size="sm">
        {t`Incoming email isn't set up for this organization, so no email reaches it.`}
      </Text>
    );
  }
  const address = taggedAddress(inbox, trigger.address);
  return (
    <span {...stylex.props(styles.line)}>
      <Text as="span" size="sm">
        {address}
      </Text>
      <CopyButton aria-label={t`Copy the address`} value={address} />
    </span>
  );
};

/** A trigger's mark: its kind's icon. */
const TriggerMark = ({ trigger }: { trigger: WorkflowTrigger }) => (
  <ItemMedia>
    <Icon icon={kindIcons[trigger.kind]} />
  </ItemMedia>
);

/**
 * Where `trigger` stands: off, stopped, or when it next starts a run. Off
 * wins: a stopped trigger someone turned off says so, not that it stopped.
 */
const TriggerState = ({ trigger }: { trigger: WorkflowTrigger }) => {
  const { t } = useLingui();
  if (!trigger.enabled) {
    return (
      <Badge size="sm">
        {t({ message: "Off", context: "a trigger that is turned off" })}
      </Badge>
    );
  }
  if (trigger.stopped) {
    return (
      <Badge size="sm" variant="warning">
        {t`Stopped`}
      </Badge>
    );
  }
  if (trigger.eventChanged) {
    return (
      <Badge size="sm" variant="warning">
        {t`Not listening`}
      </Badge>
    );
  }
  const next =
    trigger.nextAt === null ? undefined : formatDateTime(trigger.nextAt);
  return next === undefined ? (
    <Badge size="sm" variant="success">
      {t({ message: "On", context: "a trigger that is turned on" })}
    </Badge>
  ) : (
    t`Next run: ${next}`
  );
};

/** A permission a trigger asks an admin for, and where it stands. */
interface Asked {
  what: "start" | "events";
  status: WorkflowTrigger["start"];
}

/** What waiting for, being refused or never asking for `what` means, in words. */
const askedTexts = {
  start: {
    requested: msg`It starts nothing until an admin allows it to start this workflow.`,
    revoked: msg`An admin declined or withdrew this trigger, so it starts nothing.`,
    never: msg`No admin has been asked to let it start this workflow: it starts nothing until one allows it.`,
  },
  events: {
    requested: msg`It hears nothing until an admin allows it to read these events on its connection.`,
    revoked: msg`An admin declined or withdrew this trigger's access to these events, so it doesn't react to them.`,
    never: msg`No admin has been asked to let it read these events on its connection: it hears nothing until one allows it.`,
  },
} as const satisfies Record<
  Asked["what"],
  Record<"requested" | "revoked" | "never", MessageDescriptor>
>;

/** Each status of a permission not granted, as its badge says it. */
const askedBadge = (
  status: Asked["status"]
): { variant: BadgeVariant; words: MessageDescriptor } => {
  if (status === "requested") {
    return { variant: "warning", words: msg`Waiting for an admin` };
  }
  // Never asked (a trigger made before triggers asked as they were
  // created): nobody refused it, so it isn't said to be refused.
  if (status === null) {
    return { variant: "warning", words: msg`Not requested yet` };
  }
  return { variant: "destructive", words: msg`Not allowed` };
};

/** Where one of a trigger's permissions that isn't granted stands. */
const AskedLine = ({ what, status }: Asked) => {
  const { t } = useLingui();
  const { variant, words } = askedBadge(status);
  let text: MessageDescriptor = askedTexts[what].revoked;
  if (status === "requested") {
    text = askedTexts[what].requested;
  } else if (status === null) {
    text = askedTexts[what].never;
  }
  return (
    <span {...stylex.props(styles.line)}>
      <Badge size="sm" variant={variant}>
        {t(words)}
      </Badge>
      <Text as="span" color="muted" size="sm">
        {t(text)}
      </Text>
    </span>
  );
};

/**
 * What `trigger` asks an admin for as it is created: to start its
 * workflow, and for a connector trigger to read its event on its
 * connection. Each it holds says nothing; each else says that it waits,
 * was refused or taken back, or was never asked. Whoever manages it may
 * ask again for each refused or never asked, at once (`onAsk`).
 */
const TriggerAccess = ({
  asked,
  manages,
  busy,
  onAsk,
}: {
  asked: readonly Asked[];
  manages: boolean;
  busy: boolean;
  onAsk: () => void;
}) => {
  const { t } = useLingui();
  const open = asked.filter(({ status }) => status !== "active");
  if (open.length === 0) {
    return null;
  }
  const refused = open.some(({ status }) => status === "revoked");
  const askable = open.some(
    ({ status }) => status === "revoked" || status === null
  );
  return (
    <>
      {open.map(({ what, status }) => (
        <AskedLine key={what} status={status} what={what} />
      ))}
      {manages && askable ? (
        <Button disabled={busy} onClick={onAsk} size="xs" variant="outline">
          {refused
            ? t`Request again`
            : t({
                message: "Request",
                context: "ask an admin to let a trigger start",
              })}
        </Button>
      ) : null}
    </>
  );
};

/**
 * What `trigger` asks an admin for, and where each stands. A connection's
 * trigger that no longer hears its event says nothing of either: what an
 * admin allows changes nothing for it, and asking again would only renew
 * its read of the event as it was. The one thing to do is add it again.
 */
const askedOf = (trigger: WorkflowTrigger): Asked[] => {
  if (trigger.eventChanged) {
    return [];
  }
  return [
    { what: "start", status: trigger.start },
    ...(trigger.kind === "connector"
      ? [{ what: "events" as const, status: trigger.events }]
      : []),
  ];
};

/**
 * The requests that ask again for what `trigger` was refused or never
 * asked for, under the names it asked with as it was created: a refused
 * or revoked one no longer holds them.
 */
const requestsAgain = (trigger: WorkflowTrigger): PermissionRequest[] =>
  askedOf(trigger).flatMap(({ what, status }) => {
    if (status !== "revoked" && status !== null) {
      return [];
    }
    if (what === "start") {
      return [triggerStartRequest(trigger.id, trigger.workflowId)];
    }
    const { connection, eventAction } = summaryOf(trigger);
    return connection === null || eventAction === null
      ? []
      : [
          triggerEventsRequest(
            trigger.id,
            {
              connectionId: connection.connectionId,
              resource: connection.resource ?? undefined,
            },
            eventAction
          ),
        ];
  });

/** What a row's change asks of core's triggers. */
type TriggersApi = Parameters<
  Parameters<ReturnType<typeof useCoreAction>["run"]>[0]
>[0]["workflowResources"]["triggers"];

/** One trigger: what starts it, where it stands, and what the reader may change. */
const TriggerRow = ({
  trigger,
  connections,
  inbox,
  me,
  builder,
  onChanged,
}: {
  trigger: WorkflowTrigger;
  connections: readonly ListedConnection[];
  /** The organization's inbox; null where none is set. */
  inbox: string | null;
  me: string;
  builder: boolean;
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const own = trigger.owner === me;
  const manages = own || builder;
  const deleting = useHeldDialog();

  // Whether core made the change; read again whatever came of it, as a
  // change core made can still fail as it reads the trigger back.
  const change = async (
    action: (triggers: TriggersApi) => Promise<unknown>
  ): Promise<boolean> => {
    const done = await run(async (session) => {
      await action(session.workflowResources.triggers);
      return true;
    });
    await onChanged();
    return done === true;
  };

  const askAgain = async (): Promise<void> => {
    await run(async (session) => {
      for (const request of requestsAgain(trigger)) {
        // oxlint-disable-next-line no-await-in-loop -- one request after another, as an admin sees them
        await session.permissions.request(request);
      }
    });
    await onChanged();
  };

  const deleted = async (): Promise<void> => {
    const done = await change(async (triggers) => {
      await triggers.delete(trigger.id);
    });
    if (!done) {
      // The dialog stays open; why is said in the row.
      throw new Error("It wasn't deleted.");
    }
  };

  return (
    <Item size="sm">
      <TriggerMark trigger={trigger} />
      <ItemContent>
        <ItemTitle>
          <TriggerWhat connections={connections} trigger={trigger} />
        </ItemTitle>
        <ItemDescription>
          {/* Each in its own box: two runs of text side by side would
              merge into one and lose the gap between them. */}
          <span {...stylex.props(styles.line)}>
            <span>
              <TriggerState trigger={trigger} />
            </span>
          </span>
        </ItemDescription>
        <div {...stylex.props(styles.lines)}>
          {trigger.stopped ? (
            <Text as="span" color="muted" size="sm">
              {t`Its runs kept failing to start, so it starts no more until whoever made it turns it on again.`}
            </Text>
          ) : null}
          {trigger.eventChanged ? (
            <Text as="span" color="muted" size="sm">
              {t`This connection no longer reports this event as it did when the trigger was added, so the trigger no longer reacts to it. If the connection still offers the event, add the trigger again. Then delete this one.`}
            </Text>
          ) : null}
          {trigger.kind === "email" ? (
            <TriggerAddress inbox={inbox} trigger={trigger} />
          ) : null}
          {trigger.source?.deleted === true ? (
            <Text as="span" color="muted" size="sm">
              {t`Its source was deleted, so it starts nothing: delete it, or add a trigger on another source.`}
            </Text>
          ) : null}
          <TriggerAccess
            asked={askedOf(trigger)}
            busy={busy}
            manages={manages}
            onAsk={() => {
              void askAgain();
            }}
          />
          <ErrorText>{failure}</ErrorText>
        </div>
      </ItemContent>
      {manages ? (
        <ItemActions>
          <div {...stylex.props(styles.actions)}>
            {/* Turning it on runs it as its owner, so core asks them to
                build the workflow still; turning off and deleting don't. */}
            {own && builder && (trigger.stopped || !trigger.enabled) ? (
              <Button
                disabled={busy}
                onClick={() => {
                  void change(
                    async (triggers) =>
                      await triggers.setEnabled(trigger.id, true)
                  );
                }}
                size="sm"
                variant="outline"
              >
                {trigger.stopped ? t`Turn on again` : t`Turn on`}
              </Button>
            ) : null}
            {/* A stopped trigger is still on in core: turned off, it stays
                off once someone turns it on again elsewhere. */}
            {trigger.enabled ? (
              <Button
                disabled={busy}
                onClick={() => {
                  void change(
                    async (triggers) =>
                      await triggers.setEnabled(trigger.id, false)
                  );
                }}
                size="sm"
                variant="outline"
              >
                {t({ message: "Turn off", context: "turn a trigger off" })}
              </Button>
            ) : null}
            <AlertDialog
              onOpenChange={deleting.handleOpenChange}
              open={deleting.open}
            >
              <AlertDialogTrigger asChild>
                <Button disabled={busy} size="sm" variant="ghost">
                  <Icon icon={TrashIcon} />
                  {t({ message: "Delete", context: "delete a trigger" })}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t`Delete this trigger?`}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {t`It starts no more runs. Runs it already started go on. This can't be undone.`}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel />
                  <Button
                    errorText={t`Not deleted`}
                    onClick={async () => {
                      await deleting.hold(deleted);
                    }}
                    variant="destructive"
                  >
                    {t`Delete the trigger`}
                  </Button>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </ItemActions>
      ) : null}
    </Item>
  );
};

/** JSON typed into a field, or why it isn't. */
const jsonOf = (text: string): { ok: true; value: unknown } | { ok: false } => {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
};

const refusalSchema = z.object({
  details: z.object({ issues: z.array(z.string()) }),
});

/**
 * What core said is wrong with a config it refused, field by field
 * (`details.issues`, core's own words): nothing for any other failure.
 */
const issuesIn = (error: unknown): string[] => {
  const refusal = refusalSchema.safeParse(error);
  return refusal.success ? refusal.data.details.issues : [];
};

/** The person's own time zone, as the browser has it. */
const ownTimeZone = (): string =>
  Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * A mapping, as the help text of a connection's trigger and of an email
 * trigger shows one: JSON, never translated. One example for every event
 * a connection reports, as the web knows no event's fields.
 */
const eventMappingExample = '{"subject": "/payload/subject"}';
const messageMappingExample = '{"subject": "/subject"}';

/** The kinds of trigger a builder adds here. */
const addedKinds = ["schedule", "connector", "email", "webhook"] as const;

type AddedKind = (typeof addedKinds)[number];

/** The kinds of trigger a builder adds here, in words. */
const kindLabels = {
  schedule: msg`A schedule`,
  connector: msg`An event at a connection`,
  email: msg`An email to its own address`,
  webhook: msg`An event from a webhook source`,
} as const satisfies Record<AddedKind, MessageDescriptor>;

/**
 * The input's shape, for the live version new runs run, to start a schedule's
 * JSON from; undefined when it can't be read, and the JSON starts empty.
 */
const startFormOf = async (
  core: CoreConnection,
  workflow: string
): Promise<WorkflowStartForm | undefined> => {
  try {
    return await core.withSession(
      async (session) => await session.workflowResources.startForm(workflow),
      undefined,
      { repeatable: true }
    );
  } catch {
    return undefined;
  }
};

/**
 * What a connection offers a trigger to start on, as core listed it for
 * the connection chosen: its events once read (none, if it reports
 * none), `failed` when they couldn't be read just now, `refused` when
 * core won't list them for a reason reading again doesn't change, and
 * none of these while they are being read.
 */
interface Offered {
  connection: string;
  /** The read of `connection` this is, or awaits, the answer of: the latest. */
  read: symbol;
  events?: ConnectionEvent[];
  failed?: true;
  /** Why, and what to do instead, in the picker's words for its code. */
  refused?: MessageDescriptor;
}

/**
 * What the picker says for each code core refuses to list a connection's
 * events with, for a reason reading again doesn't change. Here, where
 * all that is sent is the workflow and a connection, each code means
 * one thing, so the picker says it plainly instead of the page's words for
 * the code, or core's issue line, which name no connection: the
 * connection was disconnected or isn't the reader's
 * (`workflow.resource_invalid`), the workflow was deleted or is no longer
 * shared with them (`workflow.resource_unavailable`), it was never
 * published (`workflow.version_not_found`), or they no longer build it
 * (`role.forbidden`: no longer shared with them as a builder, or no longer
 * a builder in the company at all, so its sentence names who can help
 * with each).
 */
const refusalWords: Readonly<Partial<Record<string, MessageDescriptor>>> = {
  "workflow.resource_invalid": msg`You can't use this connection any more: it was disconnected, or it's someone else's. Choose another connection.`,
  "workflow.resource_unavailable": msg`This workflow was deleted or is no longer shared with you, so you can't add a trigger to it. Close this and go back to your workflows.`,
  "workflow.version_not_found": msg`This workflow hasn't been published yet, so nothing can start it. Publish it, then add the trigger.`,
  "role.forbidden": msg`You can no longer build this workflow, so you can't add a trigger to it. Ask its owner to share it with you as a builder, or ask an admin if you can no longer build any workflows.`,
};

/**
 * The event a connection's trigger starts on, from what its connection
 * reports (`offered`), each in words (`eventNameOf`): while they are
 * read, a list that waits; when they couldn't be read just now, that,
 * and a way to ask again (`onRetry`); when core refused them, why, and
 * nothing to ask again; when there are none, that, so another connection
 * is chosen.
 */
const EventField = ({
  offered,
  event,
  onChoose,
  onRetry,
}: {
  offered: Offered | undefined;
  event: string;
  onChoose: (type: string) => void;
  onRetry: () => void;
}) => {
  const { t } = useLingui();
  if (offered?.refused !== undefined) {
    return <ErrorText>{t(offered.refused)}</ErrorText>;
  }
  if (offered?.failed === true) {
    return (
      <span {...stylex.props(styles.line)}>
        <ErrorText>{t`Grasp couldn't read this connection's events just now.`}</ErrorText>
        <Button onClick={onRetry} size="xs" variant="outline">
          {t`Try again`}
        </Button>
      </span>
    );
  }
  const events = offered?.events;
  if (events?.length === 0) {
    return (
      <Text color="muted" size="sm">
        {t`This connection has no events that can start a workflow. Choose another connection.`}
      </Text>
    );
  }
  return (
    <Field>
      <FieldLabel>{t`Event`}</FieldLabel>
      <Select
        disabled={events === undefined}
        items={(events ?? []).map(({ type, description }) => ({
          value: type,
          label: eventNameOf(type, description),
        }))}
        onValueChange={(value) => {
          onChoose(value ?? "");
        }}
        value={event === "" ? null : event}
      >
        <SelectTrigger truncate>
          <SelectValue
            placeholder={events === undefined ? t`Loading…` : t`Choose…`}
          />
        </SelectTrigger>
        <SelectContent />
      </Select>
    </Field>
  );
};

/** A connection's trigger's connection, event and part, as a builder picks them. */
interface EventPick {
  /** The connection chosen, or "" for none yet. */
  connection: string;
  /** What it offers, once asked for: undefined while none is chosen. */
  offered: Offered | undefined;
  /** The event chosen, or "" for none yet. */
  event: string;
  /** The part of the connection typed, if the event takes one. */
  resource: string;
  /** The event chosen, as the connection reports it now. */
  chosen: ConnectionEvent | undefined;
  /** Whether the chosen event takes a part of the connection, and how. */
  part: "optional" | "required" | undefined;
  /** Chooses connection `id`, and reads what it offers. */
  choose: (id: string) => void;
  handleEvent: (type: string) => void;
  handleResource: (resource: string) => void;
  /** Reads what the chosen connection offers again. */
  handleReadAgain: () => void;
}

/**
 * Picks a connection's trigger's connection, then one of the events it
 * reports, as core lists them to a builder of `workflow`, and the part of
 * the connection where that event takes one. Read again for the
 * connection already shown, its list stays until the answer is in; only
 * the latest read's answer is taken, so an answer for a connection no
 * longer chosen, or an older read of the one chosen again, is dropped.
 * The event chosen is the one picked as the shown list has it, so a list
 * that no longer has it, or a late answer for another connection, never
 * leaves an event chosen that the shown connection doesn't report.
 */
const useEventPick = (workflow: string): EventPick => {
  const core = useCore();
  const [connection, setConnection] = useState("");
  const [offered, setOffered] = useState<Offered>();
  const [event, setEvent] = useState("");
  const [resource, setResource] = useState("");
  const shown = offered?.connection === connection ? offered : undefined;
  const chosen = shown?.events?.find(({ type }) => type === event);
  const readEvents = async (id: string): Promise<void> => {
    const read = Symbol("read");
    setOffered((now) =>
      now?.connection === id && now.events !== undefined
        ? { ...now, read }
        : { connection: id, read }
    );
    try {
      const events = await core.withSession(
        async (session) =>
          await session.workflowResources.triggers.connectionEvents(
            workflow,
            id
          ),
        undefined,
        { repeatable: true }
      );
      setOffered((now) =>
        now?.read === read ? { connection: id, read, events } : now
      );
    } catch (error) {
      const code = codeOf(error);
      const refused = code === undefined ? undefined : refusalWords[code];
      const failed: Offered =
        refused === undefined
          ? { connection: id, read, failed: true }
          : { connection: id, read, refused };
      setOffered((now) => (now?.read === read ? failed : now));
    }
  };
  return {
    connection,
    offered: shown,
    event: chosen?.type ?? "",
    resource,
    chosen,
    part:
      chosen === undefined || chosen.resource === "none"
        ? undefined
        : chosen.resource,
    choose: (id) => {
      setConnection(id);
      setEvent("");
      setResource("");
      if (id !== "") {
        void readEvents(id);
      }
    },
    handleEvent: setEvent,
    handleResource: setResource,
    handleReadAgain: () => {
      if (connection !== "") {
        void readEvents(connection);
      }
    },
  };
};

/**
 * What a builder fills in for a connection's trigger: any native, active
 * connection first (which events it reports, it says), then one of its
 * events, the part of the connection where the event takes one, and how
 * the event becomes the run's input.
 */
const ConnectionTriggerFields = ({
  picked,
  connections,
  connectionsFailure,
  mapping,
  onMapping,
}: {
  picked: EventPick;
  connections: readonly ListedConnection[];
  connectionsFailure: string | undefined;
  mapping: string;
  onMapping: (mapping: string) => void;
}) => {
  const { t } = useLingui();
  const usable = connections.filter(
    (each) => each.source === "native" && each.status === "active"
  );
  let none: string | undefined;
  if (connectionsFailure !== undefined) {
    none = t`Grasp couldn't read your connections just now. Close this and try again in a moment.`;
  } else if (
    usable.length === 0 &&
    connections.some(
      (each) => each.source === "native" && each.status === "needs_reauth"
    )
  ) {
    // One could start a run once its account is signed in to again.
    none = t`An account that can start a workflow needs you to sign in to it again. Sign in again under Connectors, then come back here.`;
  } else if (usable.length === 0 && connections.length > 0) {
    // Accounts connected, but none of them can start a run: their apps'
    // servers tell Grasp nothing of what changes.
    none = t`None of your connected accounts can start a workflow. Connect an account of an app that can under Connectors, then come back here.`;
  } else if (usable.length === 0) {
    none = t`You have no connected account that can start a workflow yet. Connect one under Connectors, then come back here.`;
  }
  return (
    <>
      <Field>
        <FieldLabel>{t`Connection`}</FieldLabel>
        <Select
          items={usable.map((each) => ({
            value: each.id,
            label: each.name,
            ...(each.accountName === null
              ? {}
              : { description: each.accountName }),
          }))}
          onValueChange={(value) => {
            picked.choose(value ?? "");
          }}
          value={picked.connection === "" ? null : picked.connection}
        >
          <SelectTrigger truncate>
            <SelectValue placeholder={t`Choose…`} />
          </SelectTrigger>
          <SelectContent />
        </Select>
        {none === undefined ? null : (
          <FieldDescription>{none}</FieldDescription>
        )}
      </Field>
      {picked.connection === "" ? null : (
        <EventField
          event={picked.event}
          offered={picked.offered}
          onChoose={picked.handleEvent}
          onRetry={picked.handleReadAgain}
        />
      )}
      {picked.part === undefined ? null : (
        <Field>
          <FieldLabel>
            {picked.part === "optional"
              ? t`ID of the mailbox or drive (optional)`
              : t`ID of the place where it happens`}
          </FieldLabel>
          <Input
            onValueChange={picked.handleResource}
            spellCheck={false}
            value={picked.resource}
          />
          <FieldDescription>
            {picked.part === "optional"
              ? t`Leave it empty for the account's own mailbox or drive. Otherwise enter the ID of the one you mean.`
              : t`This event happens in one place, such as a shared drive or a pipeline. Enter its ID.`}
          </FieldDescription>
        </Field>
      )}
      <Field>
        <FieldLabel>{t`What each run gets from the event`}</FieldLabel>
        <Textarea
          mono
          onValueChange={onMapping}
          placeholder='{ "subject": "/payload/subject" }'
          spellCheck={false}
          value={mapping}
        />
        <FieldDescription>
          {t`Name each of the workflow's input fields and the place in the event its value comes from, as JSON, such as ${ph({ example: eventMappingExample })}. Each place is a path (a JSON Pointer).`}
        </FieldDescription>
      </Field>
    </>
  );
};

/**
 * Where a new email trigger's mail will go: an address core makes as it
 * is added, the organization's inbox with `+` and a code nobody can
 * guess, shown as its shape; that no email reaches it while the
 * organization has no inbox.
 */
const AddressPreview = ({ inbox }: { inbox: string | null }) => {
  const { t } = useLingui();
  if (inbox === null) {
    return t`Incoming email isn't set up for this organization, so no email reaches it.`;
  }
  const address = taggedAddress(inbox, "t-…");
  return t`Its address is made when you add it: ${address}, with a code nobody can guess.`;
};

/**
 * A new trigger, for a builder, in a dialog: a schedule, a connection's
 * event, an email or an event from a webhook source.
 * What is typed stays while the list behind it is read again, and when
 * the dialog closes without adding.
 */
const AddTrigger = ({
  workflow,
  connections,
  connectionsFailure,
  sources,
  inbox,
  onAdded,
}: {
  workflow: string;
  connections: readonly ListedConnection[];
  /** Why the connections couldn't be read, if they couldn't. */
  connectionsFailure: string | undefined;
  sources: readonly EventSource[];
  /** The organization's inbox, an email trigger's address before its name; null where none is set. */
  inbox: string | null;
  onAdded: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const formId = useId();
  const { busy, failure, run } = useCoreAction();
  const [open, setOpen] = useState(false);
  const [shape, setShape] = useState<WorkflowStartForm>();
  const [problem, setProblem] = useState<string>();
  const [issues, setIssues] = useState<string[]>([]);
  const [kind, setKind] = useState<AddedKind>("schedule");
  const [cron, setCron] = useState("");
  const [timeZone, setTimeZone] = useState(ownTimeZone);
  const [input, setInput] = useState("{}");
  const picked = useEventPick(workflow);
  const [mapping, setMapping] = useState("{}");
  const [name, setName] = useState("");
  const [source, setSource] = useState("");
  const [sourceType, setSourceType] = useState("");
  // The shape of the live version, which new runs run.
  const sketch = shape === undefined ? undefined : inputSketchOf(shape.args);
  /** Opens the dialog, and starts an input not typed yet from the shape. */
  const opened = async (): Promise<void> => {
    setOpen(true);
    const given = await startFormOf(core, workflow);
    setShape(given);
    const next = given === undefined ? undefined : inputSketchOf(given.args);
    if (next !== undefined) {
      setInput((typed) => (typed === "{}" ? next.json : typed));
    }
  };
  const configOf = (): unknown => {
    // Each event's data is its run's input, as is.
    if (kind === "webhook") {
      if (source === "") {
        setProblem(t`Choose a source.`);
        return undefined;
      }
      return { source, type: sourceType.trim() };
    }
    if (kind === "schedule") {
      const parsed = jsonOf(input);
      if (!parsed.ok) {
        setProblem(t`The input isn't JSON.`);
        return undefined;
      }
      return {
        schedule: { cron: cron.trim(), timeZone: timeZone.trim() },
        input: parsed.value,
        missedOccurrences: "coalesce",
      };
    }
    const fields = jsonOf(mapping);
    if (!fields.ok) {
      setProblem(t`The input fields aren't JSON.`);
      return undefined;
    }
    if (kind === "email") {
      // Its name is its label; core gives it an address of its own.
      const label = name.trim();
      return {
        input: { fields: fields.value, defaults: {} },
        ...(label === "" ? {} : { name: label }),
      };
    }
    if (picked.connection === "") {
      setProblem(t`Choose a connection.`);
      return undefined;
    }
    if (picked.chosen === undefined) {
      setProblem(t`Choose an event.`);
      return undefined;
    }
    const named = picked.part === undefined ? "" : picked.resource.trim();
    return {
      connection: {
        connectionId: picked.connection,
        ...(named === "" ? {} : { resource: named }),
      },
      event: picked.chosen.type,
      input: { fields: fields.value, defaults: {} },
    };
  };

  const add = async (): Promise<void> => {
    setProblem(undefined);
    setIssues([]);
    const config = configOf();
    if (config === undefined) {
      return;
    }
    const created = await run(async (session) => {
      try {
        return await session.workflowResources.triggers.create({
          kind,
          workflowId: workflow,
          config,
        });
      } catch (error) {
        setIssues(issuesIn(error));
        throw error;
      }
    });
    if (created === undefined && kind === "connector") {
      // Refused, maybe for an event the connection no longer reports:
      // what it reports now.
      picked.handleReadAgain();
    }
    if (created !== undefined) {
      setCron("");
      setInput(sketch?.json ?? "{}");
      setMapping("{}");
      setName("");
      setSourceType("");
      setOpen(false);
    }
    // Read again however it ended, as the rows' own changes are: a trigger
    // core saved before its answer was lost shows, rather than being added
    // twice on a retry.
    await onAdded();
  };

  return (
    <>
      <Button
        onClick={() => {
          void opened();
        }}
        size="sm"
        variant="outline"
      >
        <Icon icon={PlusIcon} />
        {t`Add a trigger`}
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t`Add a trigger`}</DialogTitle>
            <DialogDescription>
              {t`It runs as you, and starts nothing until an admin allows it.`}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Form
              id={formId}
              onSubmit={(submitted) => {
                submitted.preventDefault();
                void add();
              }}
            >
              <Field>
                <FieldLabel>{t`What starts it`}</FieldLabel>
                <Select
                  items={addedKinds.map((each) => ({
                    value: each,
                    label: t(kindLabels[each]),
                  }))}
                  onValueChange={(value) => {
                    setKind(
                      addedKinds.find((each) => each === value) ?? "schedule"
                    );
                  }}
                  value={kind}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent />
                </Select>
              </Field>
              {kind === "schedule" ? (
                <>
                  <FormRow>
                    <Field>
                      <FieldLabel>{t`When, as a cron expression`}</FieldLabel>
                      <Input
                        mono
                        onValueChange={setCron}
                        placeholder="0 9 * * 1-5"
                        spellCheck={false}
                        value={cron}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>{t`Time zone`}</FieldLabel>
                      <Input
                        onValueChange={setTimeZone}
                        spellCheck={false}
                        value={timeZone}
                      />
                    </Field>
                  </FormRow>
                  <Field>
                    <FieldLabel>
                      {t`The input each run starts with, as JSON`}
                    </FieldLabel>
                    <Textarea
                      mono
                      onValueChange={setInput}
                      spellCheck={false}
                      value={input}
                    />
                    {sketch === undefined ? null : (
                      <ExpectedInput keys={sketch.keys} />
                    )}
                  </Field>
                </>
              ) : null}
              {kind === "email" ? (
                <>
                  <Field>
                    <FieldLabel>{t`Name`}</FieldLabel>
                    <Input
                      maxLength={80}
                      onValueChange={setName}
                      placeholder={t`Invoices`}
                      value={name}
                    />
                    <FieldDescription>
                      {t`What it's called in Grasp, never part of its address.`}{" "}
                      <AddressPreview inbox={inbox} />
                    </FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel>
                      {t`What each run gets from the message`}
                    </FieldLabel>
                    <Textarea
                      mono
                      onValueChange={setMapping}
                      placeholder='{ "subject": "/subject", "from": "/from/address", "attachments": "/attachments" }'
                      spellCheck={false}
                      value={mapping}
                    />
                    <FieldDescription>
                      {t`Name each of the workflow's input fields and the place in the message its value comes from, as JSON, such as ${ph({ example: messageMappingExample })}. Each place is a path (a JSON Pointer).`}
                    </FieldDescription>
                  </Field>
                </>
              ) : null}
              {kind === "connector" ? (
                <ConnectionTriggerFields
                  connections={connections}
                  connectionsFailure={connectionsFailure}
                  mapping={mapping}
                  onMapping={setMapping}
                  picked={picked}
                />
              ) : null}
              {kind === "webhook" ? (
                <>
                  <FormRow>
                    <Field>
                      <FieldLabel>{t`Source`}</FieldLabel>
                      <Select
                        items={sources.map((each) => ({
                          value: each.id,
                          label: each.name,
                        }))}
                        onValueChange={(value) => {
                          setSource(value ?? "");
                        }}
                        value={source === "" ? null : source}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder={t`Choose…`} />
                        </SelectTrigger>
                        <SelectContent />
                      </Select>
                    </Field>
                    <Field>
                      <FieldLabel>{t`Event type`}</FieldLabel>
                      <Input
                        onValueChange={setSourceType}
                        placeholder="payment.paid"
                        spellCheck={false}
                        value={sourceType}
                      />
                    </Field>
                  </FormRow>
                  {sources.length === 0 ? (
                    <Text color="muted" size="sm">
                      {t`No webhook source yet: an admin adds one in Settings, with the URL and secret its sender uses.`}
                    </Text>
                  ) : null}
                </>
              ) : null}
              <ErrorText>{problem ?? failure}</ErrorText>
              {issues.length === 0 ? null : (
                <ul {...stylex.props(styles.issues)}>
                  {issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              )}
            </Form>
          </DialogBody>
          <DialogFooter>
            <DialogClose>{t`Cancel`}</DialogClose>
            <Button disabled={busy} form={formId} type="submit">
              {t`Add the trigger`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

/** What the tab read from core. */
interface Read {
  triggers: WorkflowTrigger[];
  /** The organization's inbox, which email triggers receive mail at; null where none is set. */
  inbox: string | null;
  /** Whether a version of the workflow is live, for its triggers to start. */
  live: boolean;
  connections: ListedConnection[];
  /** The workspace's webhook sources, for a builder to add a trigger on. */
  sources: EventSource[];
  /** Why the connections couldn't be read: its rows name a connection by its id then. */
  connectionsFailure?: string;
}

/**
 * The connections Connect lists, asked only for the accounts' names: when
 * it can't answer, none, and why, so the triggers still show, by
 * connection id.
 */
const accountsOf = async (
  list: () => Promise<ListedConnection[]>
): Promise<Pick<Read, "connections" | "connectionsFailure">> => {
  try {
    return { connections: await list() };
  } catch (error) {
    return { connections: [], connectionsFailure: failureText(error) };
  }
};

/**
 * Workflow `workflow`'s triggers, read as it mounts and again for each
 * `generation`, which a change asks for with `onChanged`. The list shown
 * stays until the next read is in, so the Add dialog keeps what was typed.
 */
const TriggersRead = ({
  workflow,
  me,
  builder,
  generation,
  onChanged,
}: {
  workflow: string;
  me: string;
  builder: boolean;
  generation: number;
  onChanged: () => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const [read, setRead] = useState<Read>();
  const [failure, setFailure] = useState<string>();

  useEffect(() => {
    let stopped = false;
    const readAll = async (): Promise<void> => {
      try {
        const [triggers, versions, sources, accounts, organization] =
          await core.withSession(
            async (session) =>
              await Promise.all([
                session.workflowResources.triggers.list(workflow),
                builder
                  ? workflowVersions(session, workflow)
                  : Promise.resolve([]),
                builder
                  ? session.workflowResources.sources.list()
                  : Promise.resolve([]),
                accountsOf(async () => await session.connections.list()),
                session.organization.get(),
              ]),
            undefined,
            { repeatable: true }
          );
        if (!stopped) {
          setFailure(undefined);
          setRead({
            triggers,
            inbox: organization.inbox,
            live: versions.some(({ label }) => label !== null),
            sources,
            ...accounts,
          });
        }
      } catch (error) {
        if (!stopped) {
          setFailure(failureText(error));
        }
      }
    };
    void readAll();
    return () => {
      stopped = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `generation` says when to read again
  }, [builder, core, generation, workflow]);

  const changed = async (): Promise<void> => {
    onChanged();
    await Promise.resolve();
  };

  if (failure !== undefined) {
    return <ErrorText>{failure}</ErrorText>;
  }
  if (read === undefined) {
    return null;
  }
  return (
    <>
      <ErrorText>{read.connectionsFailure}</ErrorText>
      <SectionCard
        aria-label={t`Triggers`}
        flush
        {...(builder && read.live
          ? {
              footer: (
                <AddTrigger
                  connections={read.connections}
                  connectionsFailure={read.connectionsFailure}
                  inbox={read.inbox}
                  onAdded={changed}
                  sources={read.sources}
                  workflow={workflow}
                />
              ),
            }
          : {})}
      >
        {read.triggers.length === 0 ? (
          <Empty size="sm">
            <EmptyHeader>
              <EmptyDescription>{t`Nothing starts it on its own yet.`}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ItemGroup separated>
            {read.triggers.map((trigger) => (
              <TriggerRow
                key={trigger.id}
                builder={builder}
                connections={read.connections}
                inbox={read.inbox}
                me={me}
                onChanged={changed}
                trigger={trigger}
              />
            ))}
          </ItemGroup>
        )}
      </SectionCard>
    </>
  );
};

/** Workflow `workflow`'s triggers, in its Settings, for `me`, who builds it when `builder`. */
export const WorkflowTriggers = ({
  workflow,
  me,
  builder,
}: {
  workflow: string;
  me: string;
  builder: boolean;
}) => {
  // One more each time a change asks for the triggers to be read again.
  const [generation, setGeneration] = useState(0);
  return (
    <div {...stylex.props(styles.triggers)}>
      <TriggersRead
        builder={builder}
        // Read again, as core has them now, after each change.
        generation={generation}
        me={me}
        onChanged={() => {
          setGeneration((current) => current + 1);
        }}
        workflow={workflow}
      />
    </div>
  );
};
