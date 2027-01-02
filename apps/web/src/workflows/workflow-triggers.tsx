import type { ListedConnection } from "@grasp-os/shared/connections";
import type { EventSource } from "@grasp-os/shared/event-sources";
import { taggedAddress } from "@grasp-os/shared/inbound-mail";
import type { PermissionRequest } from "@grasp-os/shared/permissions";
import type { StartPrefill } from "@grasp-os/shared/start-prefill";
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
} from "@grasp-os/ui/components/alert-dialog";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import {
  Icon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { flushSync } from "react-dom";

import { useCoreAction } from "../core/use-core-action.ts";
import { useCore } from "../core/use-core.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { failureText } from "../errors/error-words.ts";
import { LoadingLines } from "../frame/page-states.tsx";
import { Mark } from "./canvas/step-mark.tsx";
import { useFocusLanding } from "./focus-landing.ts";
import { useHeldDialog } from "./held-dialog.ts";
import { RunReadFailed } from "./run-detail.tsx";
import { SectionCard } from "./section-card.tsx";
import {
  askedKey,
  heldTrigger,
  KindChoice,
  kindIcons,
  startFormOf,
  TriggerForm,
  useTriggerDraft,
} from "./trigger-add.tsx";
import type { AddedKind, FormOf } from "./trigger-add.tsx";
import { RecentEmails } from "./trigger-arrivals.tsx";
import {
  summaryOf,
  triggerDescription,
  triggerLabel,
} from "./trigger-description.ts";
import { isUnmet, unmetBy } from "./trigger-inputs.ts";
import {
  awaitsApproval,
  readinessBadge,
  readinessOf,
  readinessText,
} from "./trigger-readiness.ts";
import type { Readiness, StartedWorkflow } from "./trigger-readiness.ts";

// How a workflow starts, in the Start of its canvas and in its Settings
// alike (GRA-1303): by hand or from a chat, always, and by what starts it on
// its own, as core lists its triggers (`workflowResources.triggers`):
// every one to its builders and the organization's admins, a person's own
// to anyone else. Its builders add an email (to an address of its own, which
// core makes, shown whole with a button to copy it), a schedule, an event a
// connection reports or a webhook's, each with what its runs start with
// (trigger-add.tsx), before the workflow is published too: nothing starts
// until a version is live. A trigger starts the live version, whichever
// that is as it starts, and acts for whoever made it: they alone change it
// or turn it on again; its builders and admins turn it off and delete it
// (deleting asks first). Core decides every change again
// (workflows/trigger-resources.ts) and what it refuses is said where it was
// asked.
//
// Each says one thing of where it stands (trigger-readiness.ts): the first
// that keeps it from starting a run, with what to do about it. Core asks for
// its approvals as it is created; once refused, whoever manages it may ask
// again. A published change that asks for more than a trigger fills in is
// said on it before and after.

/** What starts a run of `trigger`, in words; an email trigger by its name when it has one. */
const whatOf = (
  trigger: WorkflowTrigger,
  connections: readonly ListedConnection[]
): string => {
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

/** In a step's panel (step-inspector.tsx). */
const IN_PANEL = ":is([data-slot='panel-body'] *)";

const styles = stylex.create({
  // Under a row's title: where it stands, and what to do about it.
  lines: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
    paddingTop: space["1"],
  },
  // An address beside its Copy, whole however narrow the panel is.
  address: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  addressText: { minWidth: 0 },
  // A trigger's mark and its menu on its title's line, however many lines
  // stand under it: a row with no description would centre them on all.
  onTitle: { alignSelf: "flex-start", height: font.textSmLine },
  // The list, the choice of a kind or the form of one, focus landing on it
  // as one takes the other's place.
  // In a step's panel it takes the room left under what stands above it, so
  // a form's foot can stand at the panel's end (trigger-add.tsx).
  stage: {
    outline: "none",
    display: "flex",
    flexDirection: "column",
    rowGap: space["4"],
    flexGrow: { default: null, [IN_PANEL]: 1 },
  },
  foot: {
    display: "flex",
    justifyContent: "flex-end",
    gap: space["2"],
  },
});

/** Where an email trigger's mail goes: its whole address, to copy. */
const TriggerAddress = ({ address }: { address: string }) => {
  const { t } = useLingui();
  return (
    <span {...stylex.props(styles.address)}>
      <Text as="span" size="sm" style={styles.addressText}>
        {address}
      </Text>
      <CopyButton aria-label={t`Copy the address`} value={address} />
    </span>
  );
};

/** Whether a permission of `status` may be asked for: it was refused, or never was. */
const isAskable = (status: WorkflowTrigger["start"]): boolean =>
  status === "revoked" || status === null;

/**
 * The requests that ask again for what `trigger` was refused or never
 * asked for, under the names it asked with as it was created: a refused
 * or revoked one no longer holds them. None for one that no longer hears its
 * event: asking would only renew its read of the event as it was.
 */
const requestsAgain = (trigger: WorkflowTrigger): PermissionRequest[] => {
  const { connection, eventAction } = summaryOf(trigger);
  return [
    ...(isAskable(trigger.start)
      ? [triggerStartRequest(trigger.id, trigger.workflowId)]
      : []),
    ...(isAskable(trigger.events) && connection !== null && eventAction !== null
      ? [
          triggerEventsRequest(
            trigger.id,
            {
              connectionId: connection.connectionId,
              resource: connection.resource ?? undefined,
            },
            eventAction
          ),
        ]
      : []),
  ];
};

/** What a row's change asks of core's triggers. */
type TriggersApi = Parameters<
  Parameters<ReturnType<typeof useCoreAction>["run"]>[0]
>[0]["workflowResources"]["triggers"];

/** The way every workflow starts, and whether it can now. */
const ByHandRow = ({
  live,
  paused,
  unapproved = 0,
  alone,
}: Pick<StartedWorkflow, "live" | "paused" | "unapproved"> & {
  /** Whether no trigger stands under it: its mark then sits in the middle, as the choices' under it do. */
  alone: boolean;
}) => {
  const { t } = useLingui();
  let when = t`Anyone it's shared with.`;
  if (live === null) {
    when = t`Anyone it's shared with, once published.`;
  } else if (paused) {
    when = t`Nobody can start it while it's paused.`;
  } else if (unapproved > 0) {
    when = t`Nobody can start it until what it uses is approved.`;
  }
  return (
    <Item size="xs">
      <ItemMedia align={alone ? "center" : "start"}>
        <Mark icon={PlayIcon} tone="apps" />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{t`By hand or from a chat`}</ItemTitle>
        <ItemDescription>{when}</ItemDescription>
      </ItemContent>
    </Item>
  );
};

/** Where a trigger stands, in a badge and a sentence, and the one thing to do about it. */
const TriggerNotes = ({
  trigger,
  started,
  readiness,
  later,
  admin,
  manages,
  runsIt,
  showsArrivals,
  busy,
  onEdit,
  onTurnOn,
  onAsk,
}: {
  trigger: WorkflowTrigger;
  started: StartedWorkflow;
  readiness: Readiness;
  later: boolean;
  /** Whether the reader is an admin, who allows it in the Inbox. */
  admin: boolean;
  manages: boolean;
  runsIt: boolean;
  /** Whether what came in at its address is the reader's to see. */
  showsArrivals: boolean;
  busy: boolean;
  /** Changes it; none where the reader can't. */
  onEdit: (() => void) | undefined;
  onTurnOn: () => void;
  onAsk: () => void;
}) => {
  const { t, i18n } = useLingui();
  const { is } = readiness;
  const badge = readinessBadge(trigger, readiness);
  const text = readinessText(trigger, readiness, i18n);
  let act: { label: string; handleAct: () => void } | undefined;
  if (is === "unmet" && onEdit !== undefined) {
    act = {
      label: t({ message: "Edit", context: "what starts a workflow" }),
      handleAct: onEdit,
    };
  } else if (is === "stopped" && runsIt) {
    act = { label: t`Turn on again`, handleAct: onTurnOn };
  } else if (is === "refused" && manages) {
    act = { label: t`Request again`, handleAct: onAsk };
  } else if (is === "unasked" && manages) {
    act = {
      label: t({
        message: "Request",
        context: "ask an admin to let a trigger start",
      }),
      handleAct: onAsk,
    };
  }
  return (
    <>
      <Badge size="sm" variant={badge.variant}>
        {i18n._(badge.words)}
      </Badge>
      {text === undefined ? null : (
        <Text as="span" color="muted" size="sm">
          {text}
        </Text>
      )}
      {trigger.address === null || typeof started.inbox !== "string" ? null : (
        <TriggerAddress
          address={taggedAddress(started.inbox, trigger.address)}
        />
      )}
      {act === undefined ? null : (
        <Button
          disabled={busy}
          onClick={act.handleAct}
          size="xs"
          variant="outline"
        >
          {act.label}
        </Button>
      )}
      {admin && awaitsApproval(trigger, readiness) ? (
        <Button asChild size="xs" variant="outline">
          <Link to="/inbox">
            {t({
              message: "Allow it",
              context: "go to the Inbox to allow a trigger",
            })}
          </Link>
        </Button>
      ) : null}
      {later ? (
        <Text as="span" color="muted" size="sm">
          {t`Your draft changes what a run starts with. Edit this once you publish it, or it stops starting runs.`}
        </Text>
      ) : null}
      {showsArrivals ? <RecentEmails trigger={trigger.id} /> : null}
    </>
  );
};

/** The question before a trigger is deleted, held open while it is. */
const DeleteQuestion = ({
  kind,
  asking,
  onDelete,
}: {
  kind: WorkflowTrigger["kind"];
  asking: ReturnType<typeof useHeldDialog>;
  onDelete: () => Promise<void>;
}) => {
  const { t } = useLingui();
  return (
    <AlertDialog onOpenChange={asking.handleOpenChange} open={asking.open}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Delete this trigger?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {kind === "email"
              ? t`Its address stops working for good, and a new one will be different. Runs it already started go on. This can't be undone.`
              : t`It starts no more runs. Runs it already started go on. This can't be undone.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel />
          <Button
            errorText={t`Not deleted`}
            onClick={async () => {
              await asking.hold(onDelete);
            }}
            variant="destructive"
          >
            {t`Delete the trigger`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/** One trigger: what starts it, where it stands, and what the reader may change. */
const TriggerRow = ({
  trigger,
  what,
  started,
  later,
  me,
  admin,
  builder,
  onChanged,
  onEdit,
}: {
  trigger: WorkflowTrigger;
  /** What starts it, in words (`whatOf`). */
  what: string;
  started: StartedWorkflow;
  /** Whether it won't fit what the draft asks for, once that is published. */
  later: boolean;
  me: string;
  admin: boolean;
  builder: boolean;
  onChanged: () => void;
  onEdit: () => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const own = trigger.owner === me;
  const manages = own || builder;
  // Turning it on runs it as its owner, so core asks them to build the
  // workflow still, as it does to change it; turning off and deleting don't.
  const runsIt = own && builder;
  const deleting = useHeldDialog();
  const readiness = readinessOf(trigger, started);
  // A webhook's source and event are what was approved: another is another
  // trigger. One whose event changed is added again.
  const editable =
    runsIt &&
    trigger.kind !== "webhook" &&
    trigger.config !== null &&
    readiness.is !== "changed";

  // Whether core made the change; read again whatever came of it, as a
  // change core made can still fail as it reads the trigger back.
  const change = async (
    action: (triggers: TriggersApi) => Promise<unknown>
  ): Promise<boolean> => {
    const done = await run(async (session) => {
      await action(session.workflowResources.triggers);
      return true;
    });
    onChanged();
    return done === true;
  };

  const setEnabled = async (enabled: boolean): Promise<void> => {
    await change(
      async (triggers) => await triggers.setEnabled(trigger.id, enabled)
    );
  };

  const askAgain = async (): Promise<void> => {
    await run(async (session) => {
      for (const request of requestsAgain(trigger)) {
        // oxlint-disable-next-line no-await-in-loop -- one request after another, as an admin sees them
        await session.permissions.request(request);
      }
    });
    onChanged();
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

  const actions: DropdownMenuMoreItem[] = [
    ...(editable
      ? [
          {
            label: t({ message: "Edit", context: "what starts a workflow" }),
            icon: PencilIcon,
            onSelect: onEdit,
          },
        ]
      : []),
    {
      label: trigger.enabled ? t`Turn off` : t`Turn on`,
      icon: trigger.enabled ? PauseIcon : PlayIcon,
      disabled: busy || (!trigger.enabled && !runsIt),
      onSelect: () => {
        void setEnabled(!trigger.enabled);
      },
    },
    {
      label: t`Delete`,
      icon: TrashIcon,
      variant: "destructive",
      disabled: busy,
      onSelect: deleting.show,
    },
  ];

  return (
    <Item size="xs">
      <ItemMedia align="start" style={styles.onTitle}>
        <Mark icon={kindIcons[trigger.kind]} tone="apps" />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{what}</ItemTitle>
        <div {...stylex.props(styles.lines)}>
          <TriggerNotes
            admin={admin}
            busy={busy}
            later={later}
            manages={manages}
            onAsk={() => {
              void askAgain();
            }}
            onEdit={editable ? onEdit : undefined}
            onTurnOn={() => {
              void setEnabled(true);
            }}
            readiness={readiness}
            runsIt={runsIt}
            // Before a version is live every email is returned: none to show.
            showsArrivals={
              trigger.kind === "email" &&
              started.live !== null &&
              (builder || admin)
            }
            started={started}
            trigger={trigger}
          />
          <ErrorText>{failure}</ErrorText>
        </div>
      </ItemContent>
      {manages ? (
        <ItemActions style={styles.onTitle}>
          <DropdownMenuMore aria-label={t`More for ${what}`} items={actions} />
          <DeleteQuestion
            asking={deleting}
            kind={trigger.kind}
            onDelete={deleted}
          />
        </ItemActions>
      ) : null}
    </Item>
  );
};

/** What shows in the list's place: the choice of a kind, a new trigger of one, or one being changed; none is the list. */
type Setting = "choice" | AddedKind | { edit: string };

/** What was read from core. */
interface Read {
  triggers: WorkflowTrigger[];
  /** The organization's inbox, which email triggers receive mail at; null where none is set. */
  inbox: string | null;
  /** What a run asks for, for a builder: by the live version, or by the draft before the first, as last read: what is half filled in for it is kept while it can't be read again; undefined when it never could be. */
  form: WorkflowStartForm | undefined;
  /** Whether it couldn't be read the last time. */
  formUnread: boolean;
  /** Which asking for it to be read this answers. */
  generation: number;
  /** What the draft of a live workflow asks for, as last read; undefined when it never could be, and before one is live. */
  draft: WorkflowStartForm | undefined;
  /** Whether that couldn't be read the last time. */
  draftUnread: boolean;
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

/** A trigger being changed, from what it keeps. */
const EditTrigger = ({
  trigger,
  ...rest
}: {
  trigger: WorkflowTrigger;
} & Omit<
  ComponentProps<typeof TriggerForm>,
  "kind" | "making" | "editing"
>) => {
  const { told } = rest;
  const making = useTriggerDraft(told.workflow, () =>
    heldTrigger(trigger, told.form)
  );
  return (
    <TriggerForm
      {...rest}
      editing={{ trigger, what: whatOf(trigger, told.connections) }}
      kind={trigger.kind}
      making={making}
    />
  );
};

/** What the forms are told of the workflow, from what was read. */
const toldOf = (
  workflow: string,
  of: FormOf["of"],
  {
    form,
    formUnread,
    draft,
    connections,
    connectionsFailure,
    sources,
    inbox,
  }: Omit<Read, "triggers">
): FormOf => ({
  workflow,
  form,
  formUnread,
  of,
  // A draft that doesn't read says nothing of what it will ask for.
  ahead:
    draft !== undefined &&
    draft.args !== null &&
    askedKey(draft) !== askedKey(form),
  connections,
  connectionsFailure,
  sources,
  inbox,
});

/** What the page tells of the workflow whose starts these are. */
interface StartsOf {
  workflow: string;
  me: string;
  /** Whether `me` is an admin, who allows what a trigger asks for. */
  admin: boolean;
  /** Whether `me` builds it, and so may set what starts it. */
  builder: boolean;
  /** Its live version; null before the first is published. */
  live: number | null;
  paused: boolean;
  /** How many of the things it uses wait for approval; undefined while that isn't known. */
  unapproved: number | undefined;
  /** Its draft's revision, where the page follows it: what it asks for is read again as it changes. */
  revision?: number | undefined;
  /** Has its draft take in what an email brings; none where that isn't changed from here. */
  onTakeIn?: (() => Promise<boolean>) | undefined;
  /** Hears whether one is being set up, in the list's place: where the workflow's fields stand beside it, they wait. */
  onSettingUp?: ((settingUp: boolean) => void) | undefined;
  /** What a link fills a new one in with, for `me` to check and add, once: never added by itself. */
  prefill?: StartPrefill | undefined;
}

/**
 * How workflow `workflow` starts, for `me`: read as it mounts, and again
 * after each change and as its draft moves. The list shown stays until the
 * next read is in, so a trigger half made keeps what was picked for it.
 */
export const WorkflowTriggers = ({
  workflow,
  me,
  admin,
  builder,
  live,
  paused,
  unapproved,
  revision,
  onTakeIn,
  onSettingUp,
  prefill,
}: StartsOf) => {
  const { t } = useLingui();
  const core = useCore();
  const router = useRouter();
  // One more each time a change asks for the triggers to be read again.
  const [generation, setGeneration] = useState(0);
  const [read, setRead] = useState<Read>();
  const [failure, setFailure] = useState<string>();
  const [setting, setSetting] = useState<Setting>();
  const making = useTriggerDraft(workflow);
  // Where focus goes as the list, the choice and the form take each other's
  // place, as the button pressed goes with it.
  const stage = useRef<HTMLDivElement>(null);
  // The link filled in, or passed over for one the person began themselves.
  const filled = useRef<StartPrefill>(undefined);
  const show = (next?: Setting): void => {
    filled.current = prefill;
    flushSync(() => {
      setSetting(next);
    });
    stage.current?.focus();
  };
  const of = live === null ? "draft" : "live";
  const settingUp =
    typeof setting === "object"
      ? read?.triggers.some(({ id }) => id === setting.edit) === true
      : setting !== undefined;
  const tellSettingUp = useEffectEvent((up: boolean) => {
    onSettingUp?.(up);
  });
  useEffect(() => {
    tellSettingUp(settingUp);
  }, [settingUp]);

  useEffect(() => {
    let stopped = false;
    const readAll = async (): Promise<void> => {
      try {
        const [triggers, sources, accounts, organization, form, draft] =
          await core.withSession(
            async (session) => {
              const formOf = async (version: "live" | "draft") =>
                await startFormOf(
                  async () =>
                    await session.workflowResources.startForm(workflow, version)
                );
              return await Promise.all([
                session.workflowResources.triggers.list(workflow),
                builder ? session.workflowResources.sources.list() : [],
                accountsOf(async () => await session.connections.list()),
                session.organization.get(),
                builder ? formOf(of) : undefined,
                builder && of === "live" ? formOf("draft") : undefined,
              ]);
            },
            undefined,
            { repeatable: true }
          );
        if (!stopped) {
          setFailure(undefined);
          setRead((before) => ({
            triggers,
            inbox: organization.inbox,
            sources,
            form: form ?? before?.form,
            formUnread: builder && form === undefined,
            draftUnread: builder && of === "live" && draft === undefined,
            draft: of === "live" ? (draft ?? before?.draft) : undefined,
            generation,
            ...accounts,
          }));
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
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `generation` and `revision` say when to read again
  }, [builder, core, generation, of, live, revision, workflow]);

  const readAgain = (): void => {
    setGeneration((current) => current + 1);
  };
  // Try again goes with what it brought.
  const [retried, setRetried] = useState<number>();
  const tryAgain = (): void => {
    setRetried((before) => (before ?? 0) + 1);
    readAgain();
  };
  const formUnread = read?.formUnread === true || read?.draftUnread === true;
  useFocusLanding(
    retried === undefined
      ? undefined
      : `${retried} ${failure ?? ""} ${formUnread}`,
    () => stage.current
  );
  // The page says what starts it too: on its canvas, its bar and Settings.
  const changed = (): void => {
    readAgain();
    void router.invalidate();
  };

  // Filled in once what it is filled in for is known, as if it were typed.
  const fillIn = useEffectEvent((given: StartPrefill, from: Read) => {
    if (filled.current !== given) {
      filled.current = given;
      making.fill(given, toldOf(workflow, of, from));
      setSetting(given.kind);
    }
  });
  useEffect(() => {
    if (builder && prefill !== undefined && read?.form !== undefined) {
      fillIn(prefill, read);
    }
  }, [builder, prefill, read]);

  const unread = (
    <RunReadFailed
      failure={
        failure ??
        (formUnread
          ? t`Grasp couldn't read what this workflow needs to start.`
          : undefined)
      }
      retry={tryAgain}
    />
  );
  if (read === undefined) {
    return failure === undefined ? <LoadingLines lines={4} /> : unread;
  }
  const { triggers, form, draft, inbox } = read;
  const none = triggers.length === 0;
  const started: StartedWorkflow = {
    live,
    paused,
    unapproved,
    inbox,
    args: form?.args,
  };
  const told = toldOf(workflow, of, read);
  const isLater = (trigger: WorkflowTrigger): boolean =>
    told.ahead &&
    !isUnmet(unmetBy(trigger, form?.args ?? null)) &&
    isUnmet(unmetBy(trigger, draft?.args ?? null));
  const list = (
    <>
      <SectionCard aria-label={t`What starts it`} flush>
        <ItemGroup separated>
          {[
            <ByHandRow
              alone={none}
              key="by-hand"
              live={live}
              paused={paused}
              unapproved={unapproved}
            />,
            ...triggers.map((trigger) => (
              <TriggerRow
                admin={admin}
                builder={builder}
                key={trigger.id}
                later={isLater(trigger)}
                me={me}
                onChanged={changed}
                onEdit={() => {
                  show({ edit: trigger.id });
                }}
                started={started}
                trigger={trigger}
                what={whatOf(trigger, read.connections)}
              />
            )),
          ]}
        </ItemGroup>
      </SectionCard>
      {builder && !none ? (
        <span>
          <Button
            onClick={() => {
              show("choice");
            }}
            size="sm"
            variant="outline"
          >
            <Icon icon={PlusIcon} />
            {t`Add another way`}
          </Button>
        </span>
      ) : null}
      {builder && none ? (
        <SectionCard aria-label={t`Start it automatically`} flush>
          <KindChoice onPick={show} />
        </SectionCard>
      ) : null}
    </>
  );
  const back = (
    <div {...stylex.props(styles.foot)}>
      <Button
        onClick={() => {
          show();
        }}
        variant="ghost"
      >
        {t({ message: "Back", context: "to the step before" })}
      </Button>
    </div>
  );
  const choice = (
    <>
      <SectionCard aria-label={t`Start it automatically`} flush>
        <KindChoice onPick={show} />
      </SectionCard>
      {back}
    </>
  );
  const editing =
    typeof setting === "object"
      ? triggers.find(({ id }) => id === setting.edit)
      : undefined;
  const shown = (): ReactNode => {
    // One being changed that someone deleted meanwhile leaves the list.
    if (
      setting === undefined ||
      (typeof setting === "object" && editing === undefined)
    ) {
      return list;
    }
    if (setting === "choice") {
      return choice;
    }
    const shared = {
      told,
      admin,
      stale: failure !== undefined || read.generation !== generation,
      // The fields stand under the list, for the draft's own to change.
      onEditFields:
        of === "draft" && onSettingUp !== undefined
          ? () => {
              show();
            }
          : undefined,
      // Only what is mapped by the draft can take in more of it at once.
      onTakeIn: of === "draft" ? onTakeIn : undefined,
      // Read again however it ended, as the rows' own changes are: a
      // trigger core saved before its answer was lost shows, rather than
      // being added twice on a retry.
      onSaved: (saved: boolean) => {
        if (saved) {
          making.clear();
          show();
        }
        changed();
      },
    };
    if (editing !== undefined) {
      // What it keeps is shown by what the workflow asks for: until that
      // is read there is nothing to change.
      if (form === undefined) {
        return back;
      }
      return (
        <EditTrigger
          {...shared}
          // What it asks for changed meanwhile: from what it keeps again.
          key={`${editing.id}/${askedKey(form)}`}
          onBack={() => {
            show();
          }}
          trigger={editing}
        />
      );
    }
    return typeof setting === "object" ? null : (
      <TriggerForm
        {...shared}
        key={setting}
        kind={setting}
        making={making}
        onBack={() => {
          show(none ? undefined : "choice");
        }}
      />
    );
  };
  return (
    <div ref={stage} tabIndex={-1} {...stylex.props(styles.stage)}>
      {/* What was read before stays, and so what is being filled in. */}
      {unread}
      <ErrorText>{read.connectionsFailure}</ErrorText>
      {shown()}
    </div>
  );
};
