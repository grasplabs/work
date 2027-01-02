import type { ListedConnection } from "@grasp-os/shared/connections";
import type { ConnectionEvent } from "@grasp-os/shared/connector-events";
import { errorCodeOf } from "@grasp-os/shared/errors";
import type { EventSource } from "@grasp-os/shared/event-sources";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import type { StartPrefill } from "@grasp-os/shared/start-prefill";
import type { WorkflowStartForm } from "@grasp-os/shared/workflow-resources";
import type {
  ConnectorTriggerConfig,
  InputMapping,
  TriggerConfig,
  TriggerKind,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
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
import {
  CableIcon,
  CalendarIcon,
  ChevronRightIcon,
  Icon,
  LinkIcon,
  MailIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";
import { z } from "zod";

import { eventNameOf } from "../connections/event-names.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { useCore } from "../core/use-core.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { WithInfo } from "../frame/info-tip.tsx";
import { Mark } from "./canvas/step-mark.tsx";
import { useStartPeople } from "./people-names.ts";
import { asksPerson, shapeOfSchema } from "./sample-values.ts";
import type { SampleFault } from "./sample-values.ts";
import { ScheduleFields } from "./schedule-fields.tsx";
import { firstCron, ownTimeZone } from "./schedule.ts";
import { FixedInputFields, MappingFields } from "./trigger-input-fields.tsx";
import {
  asksOf,
  blankOf,
  emailFieldsMapping,
  emailValues,
  eventValuesOf,
  fixedInputFrom,
  fixedInputOf,
  fixedShapeOf,
  lacksMessage,
  mappingOf,
  sourcesOf,
} from "./trigger-inputs.ts";
import type { EventValue, FixedInput, Sources } from "./trigger-inputs.ts";

// What starts a workflow, set by its builders (workflow-triggers.tsx): what
// kind of thing it is (`KindChoice`), then what that needs (`TriggerForm`),
// all of it picked: a schedule by its days and time, an event by its
// connection, and what each run starts with field by field, from the live
// version's own, or the draft's before the first is published
// (trigger-input-fields.tsx). The same form changes one there is, but for
// what its approval was given for: a connection and its event stay.

/** In a panel (panel-frame.tsx), whose body scrolls to its very edges. */
const IN_PANEL = ":is([data-slot='panel-body'] *)";

const styles = stylex.create({
  whole: { hyphens: "none" },
  // A refused read and its way to try again, on one line.
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  head: { display: "grid", rowGap: space["1"] },
  // The form: what is filled in, then its foot. In a step's panel it takes
  // all the room the panel gives it, the foot at the panel's end however
  // little is above it, as on a phone.
  form: { flexGrow: { default: null, [IN_PANEL]: 1 } },
  fields: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space.formGap,
    alignSelf: "start",
  },
  // Its buttons, with why it wasn't saved. In a step's panel they stay in view
  // at its foot, on the panel's own ground from edge to edge, as what is over
  // them scrolls under them: a line parts the two while there is more below.
  // The panel's own room is the foot's there, so it stands still to the end.
  foot: {
    display: "grid",
    rowGap: space["2"],
    alignSelf: "end",
    position: { default: null, [IN_PANEL]: "sticky" },
    insetBlockEnd: 0,
    zIndex: { default: null, [IN_PANEL]: 1 },
    marginBlockStart: {
      default: null,
      [IN_PANEL]: `calc(-1 * ${space["3"]})`,
    },
    marginBlockEnd: {
      default: null,
      [IN_PANEL]: `calc(-1 * ${space.sidePanelPad})`,
    },
    marginInline: {
      default: null,
      [IN_PANEL]: `calc(-1 * ${space.sidePanelPad})`,
    },
    paddingBlockStart: { default: null, [IN_PANEL]: space["3"] },
    paddingBlockEnd: { default: null, [IN_PANEL]: space.sidePanelPad },
    paddingInline: { default: null, [IN_PANEL]: space.sidePanelPad },
    backgroundColor: { default: null, [IN_PANEL]: colors.card },
    boxShadow: {
      default: null,
      ":is([data-slot='panel-body'][data-under-end] *)": `inset 0 ${size.hairline} ${colors.border}`,
    },
  },
  buttons: {
    display: "flex",
    justifyContent: "flex-end",
    gap: space["2"],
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
export const kindIcons: Record<TriggerKind, IconData> = {
  schedule: CalendarIcon,
  email: MailIcon,
  webhook: LinkIcon,
  connector: CableIcon,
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

/** The kinds of trigger a builder adds here. */
const addedKinds = ["email", "schedule", "connector", "webhook"] as const;

export type AddedKind = (typeof addedKinds)[number];

/** The kinds of trigger a builder adds here, in words: what starts a run, and an example. */
const kindWords = {
  email: {
    title: msg`Email this workflow`,
    about: msg`Send it to an address of its own.`,
  },
  schedule: {
    title: msg`On a schedule`,
    about: msg`Such as every weekday at 09:00.`,
  },
  connector: {
    title: msg`From a connected app`,
    about: msg`Such as new mail in a mailbox, or a file.`,
  },
  webhook: {
    title: msg`From a webhook`,
    about: msg`When another system sends an event.`,
  },
} as const satisfies Record<
  AddedKind,
  { title: MessageDescriptor; about: MessageDescriptor }
>;

/** What sets each up, on its form's button. */
const setUpWords: Readonly<Record<AddedKind, MessageDescriptor>> = {
  email: msg`Set up email`,
  schedule: msg`Set up schedule`,
  connector: msg`Set up`,
  webhook: msg`Set up webhook`,
};

/**
 * What a run asks for as it starts, by the version `read` asks of; undefined
 * when it can't be read, which the page says, to read it again.
 */
export const startFormOf = async (
  read: () => Promise<WorkflowStartForm>
): Promise<WorkflowStartForm | undefined> => {
  try {
    return await read();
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
 * shared with them (`workflow.resource_unavailable`), or they no longer build it
 * (`role.forbidden`: no longer shared with them as a builder, or no longer
 * a builder in the company at all, so its sentence names who can help
 * with each).
 */
const refusalWords: Readonly<Partial<Record<string, MessageDescriptor>>> = {
  "workflow.resource_invalid": msg`You can't use this connection any more: it was disconnected, or it's someone else's. Choose another connection.`,
  "workflow.resource_unavailable": msg`This workflow was deleted or is no longer shared with you, so you can't add a trigger to it. Close this and go back to your workflows.`,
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
      const code = errorCodeOf(error);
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

/** The connections a builder may choose from, as far as they were read. */
interface ConnectionsRead {
  connections: readonly ListedConnection[];
  /** Why the connections couldn't be read, if they couldn't. */
  connectionsFailure: string | undefined;
}

/** Whether a connection may report an event that starts a run: a native, active one. */
const startsRuns = ({ source, status }: ListedConnection): boolean =>
  source === "native" && status === "active";

/**
 * Why a new connection's trigger has no connection to be set up on: none of
 * them can start a run (`none`), or none was chosen before they couldn't be
 * read (`unread`).
 */
const lacksConnection = (
  { connections, connectionsFailure }: ConnectionsRead,
  picked: EventPick
): "none" | "unread" | undefined => {
  if (connectionsFailure !== undefined) {
    return picked.connection === "" ? "unread" : undefined;
  }
  return connections.some(startsRuns) ? undefined : "none";
};

/**
 * What a form holds out of the way until wanted: a row across the form,
 * its name at the start and its chevron at the end, as a step's More
 * options.
 */
const OptionalRow = ({
  label,
  defaultOpen = false,
  children,
}: {
  label: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) => (
  <Collapsible defaultOpen={defaultOpen}>
    <CollapsibleTrigger weight="normal">{label}</CollapsibleTrigger>
    <CollapsibleContent>{children}</CollapsibleContent>
  </Collapsible>
);

/**
 * What a builder fills in for a connection's trigger: any native, active
 * connection first (which events it reports, it says), then one of its
 * events, and the part of the connection where the event takes one: out of
 * the way where the account's own does. With none to choose, only why, and
 * what to do instead.
 */
const ConnectionTriggerFields = ({
  picked,
  connections,
  connectionsFailure,
}: ConnectionsRead & { picked: EventPick }) => {
  const { t } = useLingui();
  const usable = connections.filter(startsRuns);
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
  if (lacksConnection({ connections, connectionsFailure }, picked)) {
    return (
      <Text color="muted" size="sm">
        {none}
      </Text>
    );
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
      {picked.part === "required" ? (
        <Field>
          <WithInfo
            info={t`This event happens in one place, such as a shared drive or a pipeline. Enter its ID.`}
            label={t`More about this setting`}
          >
            <FieldLabel>{t`ID of the place where it happens`}</FieldLabel>
          </WithInfo>
          <Input
            onValueChange={picked.handleResource}
            spellCheck={false}
            value={picked.resource}
          />
        </Field>
      ) : null}
      {picked.part === "optional" ? (
        <OptionalRow label={t`Use another mailbox or drive`}>
          <Field>
            <WithInfo
              info={t`Leave it empty for the account's own mailbox or drive. Otherwise enter the ID of the one you mean.`}
              label={t`More about this setting`}
            >
              <FieldLabel>{t`ID of the mailbox or drive (optional)`}</FieldLabel>
            </WithInfo>
            <Input
              onValueChange={picked.handleResource}
              spellCheck={false}
              value={picked.resource}
            />
          </Field>
        </OptionalRow>
      ) : null}
    </>
  );
};

/**
 * What there is to know before an email trigger is added: where its mail
 * will go (an address core makes as it is added, the organization's inbox
 * with `+` and a code nobody can guess), or that no email reaches it while
 * the organization has no inbox; and which mail starts nothing.
 */
const AddressNotes = ({
  inbox,
  kind,
  editing,
}: {
  inbox: string | null;
  kind: AddedKind;
  /** An address being changed keeps its own: nothing to know of it anew. */
  editing: boolean;
}) => {
  const { t } = useLingui();
  if (kind !== "email" || editing) {
    return null;
  }
  return (
    <Alert variant="warning">
      <AlertDescription>
        {/* Whole words: a narrow sheet would break a long one in two. */}
        <span {...stylex.props(styles.whole)}>
          {inbox === null
            ? t`Incoming email isn't set up for this company yet, so no email reaches it.`
            : t`Anyone who has the address can send to it. Automatic messages, such as out-of-office replies, start nothing.`}
        </span>
      </AlertDescription>
    </Alert>
  );
};

/** The name of an address: out of the way until wanted, as only several need telling apart. */
const AddressName = ({
  value,
  onChange,
}: {
  value: string;
  onChange: (name: string) => void;
}) => {
  const { t } = useLingui();
  return (
    <OptionalRow defaultOpen={value !== ""} label={t`Name this address`}>
      <Field>
        <WithInfo
          info={t`What it's called in Grasp, never part of its address.`}
          label={t`More about this setting`}
        >
          <FieldLabel>{t`Name (optional)`}</FieldLabel>
        </WithInfo>
        <Input
          maxLength={80}
          onValueChange={onChange}
          placeholder={t`Invoices`}
          value={value}
        />
      </Field>
    </OptionalRow>
  );
};

/** The kinds of trigger, each a row to press. */
export const KindChoice = ({
  onPick,
}: {
  onPick: (kind: AddedKind) => void;
}) => {
  const { t } = useLingui();
  return (
    <ItemGroup separated>
      {addedKinds.map((kind) => (
        <Item
          key={kind}
          onClick={() => {
            onPick(kind);
          }}
          size="xs"
        >
          {/* On the tile a step's card has, in the green wash of what is done in an app: the solid green stays the head's. A tile, in the middle of its two lines as the chevron is. */}
          <ItemMedia align="center">
            <Mark icon={kindIcons[kind]} tone="apps" />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t(kindWords[kind].title)}</ItemTitle>
            <ItemDescription>{t(kindWords[kind].about)}</ItemDescription>
          </ItemContent>
          {/* It leads on to its form, which the way by hand beside it doesn't. */}
          <ItemMedia align="center">
            <Icon icon={ChevronRightIcon} />
          </ItemMedia>
        </Item>
      ))}
    </ItemGroup>
  );
};

/** What a builder has picked for an event from one of the workspace's webhooks. */
interface WebhookPick {
  source: string;
  type: string;
}

/** Which webhook, and which of its events. */
const WebhookFields = ({
  sources,
  admin,
  value,
  onChange,
}: {
  sources: readonly EventSource[];
  /** Whether the reader adds webhooks, in Workflows › Webhooks. */
  admin: boolean;
  value: WebhookPick;
  onChange: (value: WebhookPick) => void;
}) => {
  const { t } = useLingui();
  if (sources.length === 0) {
    return (
      <Text color="muted" size="sm">
        {admin
          ? t`No webhook is set up yet. Add one under Workflows\u00A0›\u00A0Webhooks first, then come back here.`
          : t`No webhook is set up yet. Once one is added under Workflows\u00A0›\u00A0Webhooks, this workflow can start from it.`}
      </Text>
    );
  }
  return (
    <>
      <Field>
        <FieldLabel>{t`Webhook`}</FieldLabel>
        <Select
          items={sources.map((each) => ({ value: each.id, label: each.name }))}
          onValueChange={(source) => {
            onChange({ ...value, source: source ?? "" });
          }}
          value={value.source === "" ? null : value.source}
        >
          <SelectTrigger>
            <SelectValue placeholder={t`Choose…`} />
          </SelectTrigger>
          <SelectContent />
        </Select>
      </Field>
      <Field>
        <WithInfo
          info={t`As the other system names it. What it sends along becomes the run's starting information.`}
          label={t`More about this setting`}
        >
          <FieldLabel>{t`Event name`}</FieldLabel>
        </WithInfo>
        <Input
          onValueChange={(type) => {
            onChange({ ...value, type });
          }}
          placeholder="payment.paid"
          spellCheck={false}
          value={value.type}
        />
      </Field>
    </>
  );
};

/** What a new trigger is made of so far, whichever its kind. */
interface NewTrigger {
  schedule: { cron: string; timeZone: string };
  /** What each scheduled run starts with, for the input it was filled in for (`askedKey`); undefined until touched. */
  fixed: { asked: string; input: FixedInput } | undefined;
  /** What fills in each field, by what arrives (an event's type, or an email). */
  sources: Readonly<Record<string, Sources>>;
  name: string;
  webhook: WebhookPick;
  /** The kind a link filled in, for its builder to check. */
  prefilled?: AddedKind;
}

/** What an email's sources stand under, beside each event's under its type. */
const emailKey = "email";

/** Where an event's own values stand in it. */
const eventRoot = "/payload";

const newTrigger = (): NewTrigger => ({
  schedule: { cron: firstCron, timeZone: ownTimeZone() },
  fixed: undefined,
  sources: {},
  name: "",
  webhook: { source: "", type: "" },
});

/** Which input values were filled in for: a draft's changes without a version of its own. */
export const askedKey = (form: WorkflowStartForm | undefined): string =>
  JSON.stringify(form?.args ?? null);

/** `trigger` as the form holds it, to change it: what it keeps, read for what `form` asks. */
export const heldTrigger = (
  trigger: TriggerConfig,
  form: WorkflowStartForm | undefined
): NewTrigger => {
  const blank = newTrigger();
  const args = form?.args ?? null;
  const asks = asksOf(args) ?? [];
  const { kind, config } = trigger;
  if (config === null || kind === "webhook") {
    return blank;
  }
  if (kind === "schedule") {
    return {
      ...blank,
      schedule: config.schedule,
      fixed: {
        asked: askedKey(form),
        input: fixedInputFrom(args, config.input),
      },
    };
  }
  if (kind === "email") {
    return {
      ...blank,
      name: config.name ?? "",
      sources: { [emailKey]: sourcesOf(config.input, asks, emailValues, "") },
    };
  }
  const { event, input } = config;
  return {
    ...blank,
    sources: {
      [event]: sourcesOf(input, asks, eventValuesOf(event), eventRoot),
    },
  };
};

/**
 * What a link fills the form in with (`StartPrefill`), as if it had been
 * typed: nothing in it is taken as given, as anyone may write a link.
 */
const prefilledTrigger = (
  prefill: StartPrefill,
  { form, sources }: Pick<FormOf, "form" | "sources">
): NewTrigger => {
  const { kind } = prefill;
  const blank = { ...newTrigger(), prefilled: kind };
  if (kind === "schedule") {
    const { cron, timeZone } = prefill;
    return { ...blank, schedule: { cron, timeZone } };
  }
  if (kind === "webhook") {
    const { source, type } = prefill;
    const known = sources.some(({ id }) => id === source);
    return { ...blank, webhook: { source: known ? source : "", type } };
  }
  const input = { fields: prefill.fields, defaults: {} };
  const held =
    prefill.kind === "email"
      ? heldTrigger(
          { kind: "email", config: { input, name: prefill.name } },
          form
        )
      : heldTrigger(
          {
            kind: "connector",
            config: {
              connection: { connectionId: prefill.connectionId },
              event: prefill.event,
              input,
            },
          },
          form
        );
  return { ...held, prefilled: kind };
};

/**
 * A trigger being made or changed, from `first`, held by the page rather
 * than its form, so what was picked stays while its builder looks at the
 * list or at another kind.
 */
export const useTriggerDraft = (workflow: string, first = newTrigger) => {
  const [made, setMade] = useState(first);
  const picked = useEventPick(workflow);
  return {
    made,
    picked,
    update: (patch: Partial<NewTrigger>): void => {
      setMade((before) => ({ ...before, ...patch }));
    },
    /** Fills it in from a link, over what was picked; its connection only where it is one to choose. */
    fill: (prefill: StartPrefill, told: FormOf): void => {
      setMade(prefilledTrigger(prefill, told));
      const connection =
        prefill.kind === "connector"
          ? told.connections.find(
              (each) => each.id === prefill.connectionId && startsRuns(each)
            )
          : undefined;
      picked.choose(connection?.id ?? "");
      if (prefill.kind === "connector" && connection !== undefined) {
        picked.handleEvent(prefill.event);
      }
    },
    /** Starts afresh, once it was added. */
    clear: (): void => {
      setMade(newTrigger());
      picked.choose("");
    },
  };
};

/** Why a trigger can't be added yet: a line of its own, or a field to look at. */
interface Refused {
  problem?: MessageDescriptor;
  fault?: SampleFault;
}

/** Everything a trigger's configuration is made of. */
interface Given {
  made: NewTrigger;
  /** What a run asks for. */
  args: Record<string, unknown> | null;
  fixed: FixedInput;
  picked: EventPick;
  /** The connection and event of one being changed, which stay as they are. */
  kept: ConnectorTriggerConfig | undefined;
  /** What arrives: an event's type, or an email (`emailKey`). */
  arrives: string;
  /** What fills in each field from it, and what it holds. */
  mapped: Sources;
  values: readonly EventValue[];
}

type Configured = { config: unknown } | Refused;

const webhookConfig = ({ made: { webhook } }: Given): Configured => {
  const type = webhook.type.trim();
  if (webhook.source === "") {
    return { problem: msg`Choose a webhook.` };
  }
  return type === ""
    ? { problem: msg`Enter the event's name.` }
    : { config: { source: webhook.source, type } };
};

const scheduleConfig = ({ made, args, fixed }: Given): Configured => {
  const cron = made.schedule.cron.trim();
  if (cron === "") {
    return { problem: msg`Choose when it runs.` };
  }
  const read = fixedInputOf(args, fixed);
  return read.ok
    ? {
        config: {
          schedule: { cron, timeZone: made.schedule.timeZone },
          input: read.input,
          missedOccurrences: "coalesce",
        },
      }
    : { fault: read.fault };
};

/** An email trigger's configuration. Its name is its label; core gives it an address of its own. */
const emailConfigOf = (label: string, input: InputMapping) => {
  const name = label.trim();
  return { input, ...(name === "" ? {} : { name }) };
};

const emailConfig = ({ made, args, mapped, values }: Given): Configured => {
  const mapping = mappingOf(asksOf(args) ?? [], mapped, values, "");
  return mapping.ok
    ? { config: emailConfigOf(made.name, mapping.mapping) }
    : { fault: mapping.fault };
};

/** The connection and event picked, or the ones kept; why there are none yet. */
const heardOf = ({
  picked,
  kept,
}: Given): Pick<ConnectorTriggerConfig, "connection" | "event"> | Refused => {
  if (kept !== undefined) {
    return { connection: kept.connection, event: kept.event };
  }
  if (picked.connection === "") {
    return { problem: msg`Choose a connection.` };
  }
  if (picked.chosen === undefined) {
    return { problem: msg`Choose an event.` };
  }
  const resource = picked.part === undefined ? "" : picked.resource.trim();
  return {
    connection: {
      connectionId: connectionIdSchema.parse(picked.connection),
      ...(resource === "" ? {} : { resource }),
    },
    event: picked.chosen.type,
  };
};

const connectorConfig = (given: Given): Configured => {
  const heard = heardOf(given);
  if (!("event" in heard)) {
    return heard;
  }
  const { args, mapped, values } = given;
  const mapping = mappingOf(asksOf(args) ?? [], mapped, values, eventRoot);
  return mapping.ok
    ? { config: { ...heard, input: mapping.mapping } }
    : { fault: mapping.fault };
};

/** The configuration of a trigger of each kind, or why there is none yet. */
const configFor: Record<AddedKind, (given: Given) => Configured> = {
  schedule: scheduleConfig,
  email: emailConfig,
  connector: connectorConfig,
  webhook: webhookConfig,
};

/** What each run of the trigger starts with; nothing for a webhook, whose event is it. */
const TriggerInputFields = ({
  kind,
  given: { args, fixed, mapped, values, picked, kept, arrives },
  workflow,
  of,
  about,
  fault,
  onFixed,
  onSources,
  onEditFields,
}: {
  kind: AddedKind;
  given: Given;
  workflow: string;
  /** Whose fields these are: the live version's, or the draft's before the first. */
  of: "live" | "draft";
  about: string | undefined;
  fault: SampleFault | undefined;
  onFixed: (fixed: FixedInput) => void;
  onSources: (sources: Sources) => void;
  onEditFields: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  // A schedule's people are all picked here; an event's, once one is to be
  // the same for every run.
  const picksPerson =
    kind === "schedule"
      ? asksPerson(shapeOfSchema(args))
      : kind !== "webhook" &&
        asksOf(args)?.some(
          ({ name, shape }) =>
            mapped[name]?.from === "fixed" && asksPerson(shape)
        ) === true;
  const names = useStartPeople(workflow, picksPerson, of);
  if (kind === "schedule") {
    return (
      <FixedInputFields
        about={about}
        args={args}
        fault={fault}
        names={names}
        onChange={onFixed}
        onEditFields={onEditFields}
        value={fixed}
      />
    );
  }
  // An event's fields once it is chosen: which values it has, it says.
  if (
    kind === "webhook" ||
    (kind === "connector" && picked.chosen === undefined && kept === undefined)
  ) {
    return null;
  }
  return (
    <>
      {kind === "connector" && lacksMessage(arrives) ? (
        <Text color="muted" size="sm">
          {t`This tells the workflow who wrote and the subject, not the message itself. To start with the message and its attachments, use an email address of its own instead.`}
        </Text>
      ) : null}
      <MappingFields
        about={about}
        args={args}
        fault={fault}
        names={names}
        onChange={onSources}
        onEditFields={onEditFields}
        sources={mapped}
        values={values}
      />
    </>
  );
};

/** What a form is told of the workflow its trigger starts. */
export interface FormOf extends ConnectionsRead {
  workflow: string;
  /** What a run asks for, as last read; undefined when it never could be. */
  form: WorkflowStartForm | undefined;
  /** Whether it couldn't be read the last time, so it may have changed: nothing is saved then. */
  formUnread: boolean;
  /** Whose that is: the live version's, or the draft's before the first is published. */
  of: "live" | "draft";
  /** Whether the draft asks for something else than the live version. */
  ahead: boolean;
  sources: readonly EventSource[];
  /** The organization's inbox; null where incoming email isn't set up. */
  inbox: string | null;
}

/** What `making` gives a trigger of `kind`, or `trigger` being changed, for what `form` asks. */
const givenOf = (
  kind: AddedKind,
  form: WorkflowStartForm | undefined,
  { made, picked }: ReturnType<typeof useTriggerDraft>,
  trigger: WorkflowTrigger | undefined
): Given => {
  const args = form?.args ?? null;
  const kept =
    trigger?.kind === "connector" ? (trigger.config ?? undefined) : undefined;
  const event = kept?.event ?? picked.event;
  const arrives = kind === "email" ? emailKey : event;
  return {
    made,
    args,
    fixed:
      made.fixed?.asked === askedKey(form)
        ? made.fixed.input
        : { draft: blankOf(fixedShapeOf(args)), people: {} },
    picked,
    kept,
    arrives,
    mapped: made.sources[arrives] ?? {},
    values: kind === "email" ? emailValues : eventValuesOf(event),
  };
};

/** That a link filled it in; of an email being changed, that its address stays. */
const Notes = ({
  kind,
  editing,
  prefilled,
}: {
  kind: AddedKind;
  editing: boolean;
  /** Whether a link filled it in, not its builder. */
  prefilled: boolean;
}) => {
  const { t } = useLingui();
  if (editing) {
    return kind === "email" ? (
      <Text color="muted" size="sm">
        {t`Its address stays the same.`}
      </Text>
    ) : null;
  }
  return prefilled ? (
    <Text size="sm">
      {t`This was filled in for you. Check it before you set it up.`}
    </Text>
  ) : null;
};

/** What core said is wrong with what it refused, one line each. */
const Issues = ({ issues }: { issues: readonly string[] }) =>
  issues.length === 0 ? null : (
    <ul {...stylex.props(styles.issues)}>
      {issues.map((issue) => (
        <li key={issue}>{issue}</li>
      ))}
    </ul>
  );

/**
 * What a new trigger has nothing to be set up on: no connection that can
 * start a run (`none`, or `unread` before one was chosen), or no webhook.
 */
type Lacking = ReturnType<typeof lacksConnection> | "webhook";

/**
 * Back, and what comes next: sending the form, or where what it lacks is
 * added: Connectors, or Webhooks for whoever adds them. Never a button that
 * sends a form with nothing to choose in it.
 */
const FormButtons = ({
  disabled,
  lacking,
  admin,
  submit,
  onBack,
}: {
  disabled: boolean;
  lacking: Lacking;
  admin: boolean;
  /** What sends the form, in words. */
  submit: string;
  onBack: () => void;
}) => {
  const { t } = useLingui();
  const next = (): ReactNode => {
    if (lacking === "none") {
      return (
        <Button asChild>
          <Link to="/connectors">{t`Open Connectors`}</Link>
        </Button>
      );
    }
    if (lacking === "webhook") {
      return admin ? (
        <Button asChild>
          <Link to="/workflows/webhooks">{t`Open Webhooks`}</Link>
        </Button>
      ) : null;
    }
    return (
      <Button disabled={disabled || lacking === "unread"} type="submit">
        {submit}
      </Button>
    );
  };
  return (
    <div {...stylex.props(styles.buttons)}>
      <Button onClick={onBack} type="button" variant="ghost">
        {t({ message: "Back", context: "to the step before" })}
      </Button>
      {next()}
    </div>
  );
};

/** What a new trigger of `kind` lacks to be set up on; one being changed keeps its connection. */
const lackingOf = (
  kind: AddedKind,
  {
    connections,
    connectionsFailure,
    sources,
  }: ConnectionsRead & Pick<FormOf, "sources">,
  picked: EventPick,
  kept: Given["kept"]
): Lacking => {
  if (kind === "webhook") {
    return sources.length === 0 ? "webhook" : undefined;
  }
  return kind === "connector" && kept === undefined
    ? lacksConnection({ connections, connectionsFailure }, picked)
    : undefined;
};

/** Whom a new trigger's runs act for, and what it waits for; nothing of one being changed. */
const useRunsAs = (of: FormOf["of"], editing: boolean): string | undefined => {
  const { t } = useLingui();
  if (editing) {
    return undefined;
  }
  return of === "draft"
    ? t`It runs as you, once it's published and approved.`
    : t`It runs as you, once it's approved.`;
};

/**
 * What starts the workflow, for a builder: a new trigger of `kind`, or the
 * one being changed (`editing`), with what its runs start with.
 */
export const TriggerForm = ({
  kind,
  editing,
  making,
  told: {
    workflow,
    form,
    formUnread,
    of,
    ahead,
    connections,
    connectionsFailure,
    sources: webhooks,
    inbox,
  },
  admin,
  onSaved,
  onBack,
  stale,
  onEditFields,
  onTakeIn,
}: {
  kind: AddedKind;
  /** Whether the reader is an admin, who adds webhooks. */
  admin: boolean;
  /** The one being changed, and what it is, in words. */
  editing?: { trigger: WorkflowTrigger; what: string };
  making: ReturnType<typeof useTriggerDraft>;
  told: FormOf;
  /** Whether what starts the workflow is still to be read again, after a change or a read that failed: nothing is saved then. */
  stale: boolean;
  /** Once core answered, `saved` when it made the change. */
  onSaved: (saved: boolean) => void;
  onBack: () => void;
  /** Goes to where the workflow's fields themselves are changed; none where that isn't here. */
  onEditFields: (() => void) | undefined;
  /** Has a draft that takes in nothing take in what an email brings; none where it isn't changed from here. */
  onTakeIn: (() => Promise<boolean>) | undefined;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const [refused, setRefused] = useState<Refused>({});
  const [issues, setIssues] = useState<string[]>([]);
  const { made, picked } = making;
  const update = (patch: Partial<NewTrigger>): void => {
    making.update(patch);
    setRefused({});
  };

  const given = givenOf(kind, form, making, editing?.trigger);
  // A webhook's event is its run's starting information as it is.
  // After a save that failed it is read again first: it may have been made.
  const unread = stale || (kind !== "webhook" && formUnread);
  const lacking = lackingOf(
    kind,
    { connections, connectionsFailure, sources: webhooks },
    picked,
    given.kept
  );
  // A new email's workflow that takes in nothing takes in the email, as the
  // form says: never for one being changed, whose fields someone removed.
  const takeIn =
    kind === "email" &&
    editing === undefined &&
    asksOf(given.args)?.length === 0
      ? onTakeIn
      : undefined;

  const save = async (): Promise<void> => {
    // Enter sends the form too, with its button out of use or not there.
    if (unread || lacking !== undefined) {
      return;
    }
    setIssues([]);
    const configured =
      takeIn === undefined
        ? configFor[kind](given)
        : { config: emailConfigOf(made.name, emailFieldsMapping) };
    if (!("config" in configured)) {
      setRefused(configured);
      return;
    }
    setRefused({});
    const { config } = configured;
    // First what the workflow takes in: without it the mapping fits nothing.
    if (takeIn !== undefined && !(await takeIn())) {
      setRefused({
        problem: msg`The workflow couldn't be changed to take in the email. Try again.`,
      });
      return;
    }
    const saved = await run(async (session) => {
      const { triggers } = session.workflowResources;
      try {
        return editing === undefined
          ? await triggers.create({ kind, workflowId: workflow, config })
          : await triggers.update(editing.trigger.id, config);
      } catch (error) {
        setIssues(issuesIn(error));
        throw error;
      }
    });
    if (saved === undefined && kind === "connector") {
      // Refused, maybe for an event the connection no longer reports:
      // what it reports now.
      picked.handleReadAgain();
    }
    onSaved(saved !== undefined);
  };

  const fields: Record<AddedKind, ReactNode> = {
    schedule: (
      <ScheduleFields
        onChange={(schedule) => {
          update({ schedule });
        }}
        value={made.schedule}
      />
    ),
    email: (
      <AddressName
        onChange={(name) => {
          update({ name });
        }}
        value={made.name}
      />
    ),
    connector:
      given.kept === undefined ? (
        <ConnectionTriggerFields
          connections={connections}
          connectionsFailure={connectionsFailure}
          picked={picked}
        />
      ) : null,
    webhook: (
      <WebhookFields
        onChange={(webhook) => {
          update({ webhook });
        }}
        admin={admin}
        sources={webhooks}
        value={made.webhook}
      />
    ),
  };
  const title = editing?.what ?? t(kindWords[kind].title);
  const runsAs = useRunsAs(of, editing !== undefined);
  return (
    <Form
      // Each field says what is wrong with it, in the page's words.
      noValidate
      aria-label={title}
      onSubmit={(submitted) => {
        submitted.preventDefault();
        void save();
      }}
      style={styles.form}
    >
      <div {...stylex.props(styles.fields)}>
        <div {...stylex.props(styles.head)}>
          {/* Whom a new one's runs act for, and what it waits for: for whoever asks. */}
          {runsAs === undefined ? (
            <Text weight="medium">{title}</Text>
          ) : (
            <WithInfo info={runsAs} label={t`More about this setting`}>
              <Text weight="medium">{title}</Text>
            </WithInfo>
          )}
          <Notes
            editing={editing !== undefined}
            kind={kind}
            prefilled={made.prefilled === kind}
          />
        </div>
        {/* Of a new email, who can send to it: a field's room under the
        title, as another kind's first field stands. */}
        <AddressNotes
          editing={editing !== undefined}
          inbox={inbox}
          kind={kind}
        />
        {fields[kind]}
        {form === undefined || takeIn !== undefined ? null : (
          <TriggerInputFields
            about={
              ahead
                ? t`What the published version asks for. Changes in your draft count once you publish them.`
                : undefined
            }
            fault={refused.fault}
            given={given}
            kind={kind}
            of={of}
            onFixed={(next) => {
              update({ fixed: { asked: askedKey(form), input: next } });
            }}
            onSources={(next) => {
              update({
                sources: { ...made.sources, [given.arrives]: next },
              });
            }}
            onEditFields={onEditFields}
            workflow={workflow}
          />
        )}
        {takeIn === undefined ? null : (
          <Text color="muted" size="sm">
            {t`Each run starts with the email's sender, subject, message and first attachment.`}
          </Text>
        )}
      </div>
      <div data-slot="trigger-foot" {...stylex.props(styles.foot)}>
        <ErrorText>
          {refused.problem === undefined ? failure : t(refused.problem)}
        </ErrorText>
        <Issues issues={issues} />
        <FormButtons
          disabled={busy || unread}
          admin={admin}
          lacking={lacking}
          onBack={onBack}
          submit={editing === undefined ? t(setUpWords[kind]) : t`Save`}
        />
      </div>
    </Form>
  );
};
