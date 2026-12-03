import type {
  ConnectorEventType,
  ListedConnection,
} from "@grasp-os/shared/connect";
import type { EventSource } from "@grasp-os/shared/event-sources";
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
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useState } from "react";
import { z } from "zod";

import type { CoreConnection } from "../core-connection.ts";
import { ErrorText } from "../error-text.tsx";
import { failureText } from "../error-words.ts";
import { formatDateTime } from "../format.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { useHeldDialog } from "./held-dialog.ts";
import { workflowVersions } from "./reads.ts";
import { SectionCard } from "./section-card.tsx";
import { inputSketchOf } from "./start-input.ts";
import { ExpectedInput } from "./start-run.tsx";
import {
  eventLabels,
  eventTypeOf,
  eventTypes,
  summaryOf,
  triggerDescription,
} from "./trigger-description.ts";

// An independent workflow's Triggers, in its Settings (GRA-1303): what starts it on
// its own, as core lists its triggers (`workflowResources.triggers`):
// every one to its builders and the organization's admins, a person's own
// to anyone else. Its builders add a schedule (a cron expression in a time
// zone, with the input each run starts with) or a connection's event (an
// account's new mail or file, with how the event becomes the run's input)
// or an email to an address of its own (a name they choose, as an App's
// email trigger has, or a random one when they leave it empty, with how
// the message becomes the run's input, shown by the part of its address
// before the @). A trigger starts the workflow's live version, whichever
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
// for whatever was refused. One compact card, a row per trigger with its
// kind's mark (a provider's mark waits for the product's brand logos,
// which Damsko draws none of); a new trigger is added in a dialog.
//
// A webhook trigger (GRA-1560) starts on the events of one of the
// workspace's event sources, of one type, chosen by name: an admin makes
// the sources, with their URLs and secrets, in Settings › Incoming events.

/** The provider whose connections report events of `type`. */
const providerOf = (type: ConnectorEventType): string =>
  type.startsWith("m365.") ? "microsoft" : "google";

/** What starts a run of `trigger`, in words. */
const TriggerWhat = ({
  trigger,
  connections,
}: {
  trigger: WorkflowTrigger;
  connections: readonly ListedConnection[];
}) => {
  const summary = summaryOf(trigger);
  const found = connections.find(
    (each) => each.id === summary.connection?.connectionId
  );
  return triggerDescription(summary, {
    accountName: found?.accountName ?? found?.provider,
    address: trigger.address,
  });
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

/** What `trigger` asks an admin for, and where each stands. */
const askedOf = (trigger: WorkflowTrigger): Asked[] => [
  { what: "start", status: trigger.start },
  ...(trigger.kind === "connector"
    ? [{ what: "events" as const, status: trigger.events }]
    : []),
];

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
  me,
  builder,
  onChanged,
}: {
  trigger: WorkflowTrigger;
  connections: readonly ListedConnection[];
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
 * A new trigger, for a builder, in a dialog: a schedule, a connection's
 * event, an email or an event from a webhook source.
 * What is typed stays while the list behind it is read again, and when
 * the dialog closes without adding.
 */
const AddTrigger = ({
  workflow,
  connections,
  sources,
  onAdded,
}: {
  workflow: string;
  connections: readonly ListedConnection[];
  sources: readonly EventSource[];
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
  const [event, setEvent] = useState<ConnectorEventType>("m365.mail.received");
  const [connection, setConnection] = useState("");
  const [resource, setResource] = useState("");
  const [mapping, setMapping] = useState("{}");
  const [address, setAddress] = useState("");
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
  const reporting = connections.filter(
    (each) =>
      each.source === "native" &&
      each.status === "active" &&
      each.provider === providerOf(event)
  );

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
      // Without a name, core gives it a random address of its own.
      const name = address.trim();
      return {
        input: { fields: fields.value, defaults: {} },
        ...(name === "" ? {} : { address: name }),
      };
    }
    if (connection === "") {
      setProblem(t`Choose a connection.`);
      return undefined;
    }
    return {
      connection: {
        connectionId: connection,
        ...(resource.trim() === "" ? {} : { resource: resource.trim() }),
      },
      event,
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
    if (created !== undefined) {
      setCron("");
      setInput(sketch?.json ?? "{}");
      setMapping("{}");
      setAddress("");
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
                    <FieldLabel>{t`Address, the part before the @`}</FieldLabel>
                    <Input
                      autoCapitalize="none"
                      onValueChange={setAddress}
                      placeholder="invoices"
                      spellCheck={false}
                      value={address}
                    />
                    <FieldDescription>
                      {t`Lower case letters, digits, dots, dashes, underscores and plus signs. Leave it empty for a random address of its own, which is harder to guess.`}
                    </FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel>
                      {t`The run's input fields, each from the message as a JSON Pointer, as JSON`}
                    </FieldLabel>
                    <Textarea
                      mono
                      onValueChange={setMapping}
                      placeholder='{ "subject": "/subject", "from": "/from/address", "attachments": "/attachments" }'
                      spellCheck={false}
                      value={mapping}
                    />
                  </Field>
                </>
              ) : null}
              {kind === "connector" ? (
                <>
                  <FormRow>
                    <Field>
                      <FieldLabel>{t`Event`}</FieldLabel>
                      <Select
                        items={eventTypes.map((type) => ({
                          value: type,
                          label: t(eventLabels[type]),
                        }))}
                        onValueChange={(value) => {
                          const type = eventTypeOf(value ?? "");
                          if (type !== undefined) {
                            setEvent(type);
                            setConnection("");
                          }
                        }}
                        value={event}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent />
                      </Select>
                    </Field>
                    <Field>
                      <FieldLabel>{t`Connection`}</FieldLabel>
                      <Select
                        items={reporting.map((each) => ({
                          value: each.id,
                          label: each.accountName ?? each.provider,
                        }))}
                        onValueChange={(value) => {
                          setConnection(value ?? "");
                        }}
                        value={connection === "" ? null : connection}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder={t`Choose…`} />
                        </SelectTrigger>
                        <SelectContent />
                      </Select>
                    </Field>
                  </FormRow>
                  <Field>
                    <FieldLabel>
                      {t`Mailbox or drive, if not the account's own`}
                    </FieldLabel>
                    <Input
                      onValueChange={setResource}
                      spellCheck={false}
                      value={resource}
                    />
                  </Field>
                  <Field>
                    <FieldLabel>
                      {t`The run's input fields, each from the event as a JSON Pointer, as JSON`}
                    </FieldLabel>
                    <Textarea
                      mono
                      onValueChange={setMapping}
                      placeholder='{ "subject": "/payload/subject" }'
                      spellCheck={false}
                      value={mapping}
                    />
                  </Field>
                </>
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
  staff,
  generation,
  onChanged,
}: {
  workflow: string;
  me: string;
  builder: boolean;
  /** Whether the reader is one of Grasp's staff, who add no trigger: it runs as whoever adds it. */
  staff: boolean;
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
        const [triggers, versions, sources, accounts] = await core.withSession(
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
            ]),
          undefined,
          { repeatable: true }
        );
        if (!stopped) {
          setFailure(undefined);
          setRead({
            triggers,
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
              footer: staff ? (
                <Text as="p" color="muted" size="sm">
                  {t`Ask one of this organization's own admins to add the trigger: it runs as the person who adds it.`}
                </Text>
              ) : (
                <AddTrigger
                  connections={read.connections}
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

/**
 * Workflow `workflow`'s triggers, in its Settings, for `me`, who builds it
 * when `builder`, and is one of Grasp's staff when `staff`.
 */
export const WorkflowTriggers = ({
  workflow,
  me,
  builder,
  staff,
}: {
  workflow: string;
  me: string;
  builder: boolean;
  staff: boolean;
}) => {
  // One more each time a change asks for the triggers to be read again.
  const [generation, setGeneration] = useState(0);
  return (
    <div {...stylex.props(styles.triggers)}>
      <TriggersRead
        builder={builder}
        staff={staff}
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
