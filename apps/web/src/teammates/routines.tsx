import {
  routineDays,
  routineNameMax,
  routineTaskMax,
  nextRoutineTime,
} from "@grasp-os/shared/routines";
import type { Routine } from "@grasp-os/shared/routines";
import type { Public } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDetail,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import {
  SidePanelSection,
  SidePanelSectionAdd,
} from "@grasp-os/ui/components/side-panel";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { ClockIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";

import { soulChatLink } from "../chat/chat-soul.ts";
import { Why } from "../components/why-tooltip.tsx";
import { readWithin } from "../core/core-connection.ts";
import { changeFailureText } from "../core/core-dropped-error.ts";
import type { Session } from "../core/core.ts";
import { useCore } from "../core/use-core.ts";
import { useMinute } from "../hooks/use-minute.ts";
import { ownTimeZone } from "../workflows/schedule.ts";
import { Asks } from "./asks.tsx";
import { Folded } from "./collapsible-text.tsx";
import { Failed } from "./parts.tsx";
import { dayText, nextDayText, whenText } from "./routine-when.ts";
import { tellDesks, useReadAgain } from "./sync.ts";
import { useChange } from "./use-change.ts";

// What the person asks this teammate at set times (core's chat/routines.ts):
// theirs alone, for whoever may chat with it, behind its name in that chat.
// Each asks in a new chat, which Home tells of.

const styles = stylex.create({
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: space["3"],
  },
  view: { display: "grid", gap: space["5"] },
  task: { display: "grid", gap: space["2"] },
  link: {
    color: colors.foreground,
    textDecorationLine: "underline",
    textDecorationColor: colors.border,
    textUnderlineOffset: "0.25em",
  },
  failed: { paddingBlock: space["2"], paddingInline: space["4"] },
});

/** Has routine `id` ask now, where it is being changed once `save` kept that, and opens the chat it asked in. */
const TryNow = ({
  teammate,
  id,
  isNew = false,
  save,
  lacks = false,
  action: { busy, change },
  onDone,
}: {
  teammate: Public;
  id: string;
  /** Whether trying it makes it, which the button then says. */
  isNew?: boolean;
  save?: (session: Session) => Promise<void>;
  /** Whether there is nothing to ask yet. */
  lacks?: boolean;
  action: ReturnType<typeof useChange>;
  onDone: () => void;
}) => {
  const navigate = useNavigate();
  const [waits, setWaits] = useState(false);
  const tryNow = async () => {
    setWaits(false);
    const chatId = await change(async (session) => {
      await save?.(session);
      return await session.teammates.routines.run({ id });
    });
    if (chatId === null) {
      setWaits(true);
    } else if (chatId !== undefined) {
      onDone();
      await navigate(soulChatLink(chatId, teammate));
    }
  };
  return (
    <div>
      <Button
        disabled={lacks || busy}
        onClick={() => {
          void tryNow();
        }}
        size="sm"
        variant="outline"
      >
        {isNew ? <Trans>Create and try it</Trans> : <Trans>Try it now</Trans>}
      </Button>
      <output>
        {waits ? (
          <Text color="muted" size="sm">
            <Trans>
              It hasn’t started yet. It keeps trying, and the answer shows on
              Home.
            </Trans>
          </Text>
        ) : null}
      </output>
    </div>
  );
};

/** What a routine is to begin with. */
const fresh = { name: "", task: "", days: "weekdays", time: "08:00" } as const;

/** Makes a routine with ID `id`, or changes `routine`, which has it. */
const RoutineForm = ({
  teammate,
  id,
  routine,
  action,
  onDone,
}: {
  teammate: Public;
  id: string;
  routine: Routine | undefined;
  action: ReturnType<typeof useChange>;
  onDone: () => void;
}) => {
  const { t, i18n } = useLingui();
  const { teammateId, name } = teammate;
  const { busy, failure, change } = action;
  const formId = useId();
  const [said, setSaid] = useState<
    Pick<Routine, "name" | "task" | "days" | "time">
  >(routine ?? fresh);
  const say = (part: Partial<typeof said>) => {
    setSaid((before) => ({ ...before, ...part }));
  };
  const lacks =
    said.name.trim() === "" || said.task.trim() === "" || said.time === "";
  const keep = async ({ teammates }: Session) => {
    await teammates.routines.save({
      id,
      teammateId,
      name: said.name,
      task: said.task,
      days: said.days,
      time: said.time,
      // Changed on a journey, it stays on the time of where it was made.
      timeZone: routine?.timeZone ?? ownTimeZone(),
    });
  };
  const save = async () => {
    const saved = await change(async (session) => {
      await keep(session);
      return true;
    });
    if (saved === true) {
      onDone();
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{routine?.name ?? t`New routine`}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <Form
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            if (!lacks && !busy) {
              void save();
            }
          }}
        >
          <Field>
            <FieldLabel>
              <Trans>Name</Trans>
            </FieldLabel>
            <Input
              autoComplete="off"
              maxLength={routineNameMax}
              onValueChange={(next) => {
                say({ name: next });
              }}
              placeholder={t`Morning inbox`}
              readOnly={busy}
              value={said.name}
            />
          </Field>
          <Field>
            <FieldLabel>
              <Trans>What should {name} do?</Trans>
            </FieldLabel>
            <Textarea
              maxLength={routineTaskMax}
              onValueChange={(next) => {
                say({ task: next });
              }}
              placeholder={t`Sum up what came in overnight and what needs me today.`}
              readOnly={busy}
              rows={4}
              value={said.task}
            />
          </Field>
          <div {...stylex.props(styles.pair)}>
            <Field>
              <FieldLabel>
                <Trans>When</Trans>
              </FieldLabel>
              <NativeSelect
                disabled={busy}
                onChange={({ currentTarget: { value } }) => {
                  const days = routineDays.find((each) => each === value);
                  if (days !== undefined) {
                    say({ days });
                  }
                }}
                value={said.days}
              >
                {routineDays.map((days) => (
                  <NativeSelectOption key={days} value={days}>
                    {dayText(days, i18n)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel>
                <Trans>Time</Trans>
              </FieldLabel>
              <Input
                onValueChange={(next) => {
                  say({ time: next });
                }}
                readOnly={busy}
                type="time"
                value={said.time}
              />
            </Field>
          </div>
          <Failed why={failure} />
          <TryNow
            action={action}
            id={id}
            isNew={routine === undefined}
            lacks={lacks}
            onDone={onDone}
            save={keep}
            teammate={teammate}
          />
        </Form>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button disabled={busy} variant="outline">
            <Trans>Cancel</Trans>
          </Button>
        </DialogClose>
        <Why why={lacks ? t`Give it a name, a task and a time.` : undefined}>
          <Button
            disabled={lacks || busy}
            focusableWhenDisabled
            form={formId}
            status={busy ? "loading" : "idle"}
            type="submit"
          >
            {routine === undefined ? (
              <Trans>Create</Trans>
            ) : (
              <Trans>Save</Trans>
            )}
          </Button>
        </Why>
      </DialogFooter>
    </>
  );
};

/** Whether a routine is on. */
export const RoutineSwitch = ({
  routine,
  action: { busy, change },
}: {
  routine: Routine;
  action: ReturnType<typeof useChange>;
}) => {
  /** Where the switch was put, until core's is read: it answers the press at once. */
  const [asked, setAsked] = useState<boolean>();
  const { id, name, on } = routine;
  const turn = async (next: boolean) => {
    setAsked(next);
    await change(async ({ teammates }) => {
      await teammates.routines.switch({ id, on: next });
    });
    setAsked(undefined);
  };
  return (
    <Switch
      aria-label={name}
      checked={asked ?? on}
      disabled={busy}
      onCheckedChange={(next) => {
        void turn(next);
      }}
    />
  );
};

/** One routine as it is: whether it is on, when it runs, and all that is asked. */
const RoutineView = ({
  teammate,
  routine,
  action,
  onEdit,
  onDone,
}: {
  teammate: Public;
  routine: Routine;
  action: ReturnType<typeof useChange>;
  onEdit: () => void;
  onDone: () => void;
}) => {
  const { t, i18n } = useLingui();
  const now = useMinute();
  const { name } = teammate;
  const { id, name: title, task, on, lastChatId } = routine;
  const next = on ? nextRoutineTime(routine, now) : undefined;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <div {...stylex.props(styles.view)}>
          <KeyValueList
            items={[
              {
                id: "on",
                label: t`Active`,
                value: <RoutineSwitch action={action} routine={routine} />,
              },
              { id: "when", label: t`Runs`, value: whenText(routine, i18n) },
              ...(next === undefined
                ? []
                : [
                    {
                      id: "next",
                      label: t`Next time`,
                      value: nextDayText(next, now, i18n),
                    },
                  ]),
              ...(lastChatId === null
                ? []
                : [
                    {
                      id: "last",
                      label: t`Last time`,
                      value: (
                        <Link
                          {...soulChatLink(lastChatId, teammate)}
                          onClick={onDone}
                          {...stylex.props(styles.link, focusRingText)}
                        >
                          <Trans>Open the last answer</Trans>
                        </Link>
                      ),
                    },
                  ]),
            ]}
            orientation="horizontal"
          />
          <section aria-label={t`What it does`} {...stylex.props(styles.task)}>
            <Text color="muted" size="sm">
              <Trans>What it does</Trans>
            </Text>
            <Folded text={task} />
          </section>
          <Failed why={action.failure} />
          <TryNow action={action} id={id} onDone={onDone} teammate={teammate} />
        </div>
      </DialogBody>
      <DialogFooter>
        <Asks
          about={t`${name} won’t do this for you any more. You can’t undo this.`}
          ask={<Trans>Delete</Trans>}
          disabled={action.busy}
          onYes={async (session) => {
            await session.teammates.routines.delete({ id });
            await tellDesks();
            onDone();
          }}
          title={t`Delete ${title}?`}
          yes={t`Delete`}
        />
        <Button disabled={action.busy} onClick={onEdit}>
          <Trans>Edit</Trans>
        </Button>
      </DialogFooter>
    </>
  );
};

/** One routine: its name and when it runs, which opens it, and whether it is on. */
const RoutineRow = ({
  routine,
  action,
  onOpen,
}: {
  routine: Routine;
  action: ReturnType<typeof useChange>;
  onOpen: () => void;
}) => {
  const { i18n } = useLingui();
  return (
    <Item onClick={onOpen} size="xs">
      <ItemMedia>
        <Icon icon={ClockIcon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          {routine.name}
          <ItemDetail>{whenText(routine, i18n)}</ItemDetail>
        </ItemTitle>
      </ItemContent>
      <ItemActions>
        <RoutineSwitch action={action} routine={routine} />
      </ItemActions>
    </Item>
  );
};

/** The person's routines with `teammate`, and the dialog one is made and changed in. */
export const useRoutines = (teammate: Public) => {
  const core = useCore();
  const action = useChange();
  const { teammateId } = teammate;
  const [read, setRead] = useState<{ list?: Routine[]; unread?: string }>({});
  /** What the dialog is open on, and goes on showing as it closes. */
  const [dialog, setDialog] = useState<{
    open: boolean;
    id: string;
    routine?: Routine;
    /** Whether it is being changed, not only looked at. */
    editing: boolean;
  }>({ open: false, id: "", editing: false });
  useReadAgain(
    async (signal) => {
      try {
        const list = await readWithin(
          core,
          async (session) =>
            await session.teammates.routines.list({ teammateId })
        );
        if (!signal.aborted) {
          setRead({ list });
        }
      } catch (error) {
        const unread = changeFailureText(error);
        if (!signal.aborted) {
          setRead(({ list }) => (list === undefined ? { unread } : { list }));
        }
      }
    },
    { onReturn: true },
    teammateId
  );
  const { list = [], unread } = read;
  const show = (routine: Routine, editing = false) => {
    action.clear();
    setDialog({ open: true, id: routine.id, routine, editing });
  };
  // As core has it now; as it was, once it is gone and the dialog closes.
  const shown = list.find(({ id }) => id === dialog.id) ?? dialog.routine;
  const add = () => {
    action.clear();
    // It has its ID from the start, so a repeat saves it once.
    setDialog({ open: true, id: crypto.randomUUID(), editing: true });
  };
  const close = () => {
    // What the dialog said went wrong goes with it.
    action.clear();
    setDialog((before) => ({ ...before, open: false }));
  };
  // Said in the dialog while that is open.
  const failed = dialog.open ? unread : (action.failure ?? unread);
  return {
    list,
    /** Whether they have been read: until then there being none says nothing. */
    known: read.list !== undefined,
    failed,
    action,
    add,
    /** Shows one as it is, to change or to delete there. */
    look: (routine: Routine) => {
      show(routine);
    },
    dialog: (
      <Dialog
        onOpenChange={(open, details) => {
          if (action.busy) {
            details.cancel();
          } else if (!open) {
            close();
          }
        }}
        open={dialog.open}
      >
        <DialogContent>
          {shown === undefined || dialog.editing ? (
            <RoutineForm
              action={action}
              id={dialog.id}
              key={dialog.id}
              onDone={close}
              routine={shown}
              teammate={teammate}
            />
          ) : (
            <RoutineView
              action={action}
              onDone={close}
              onEdit={() => {
                show(shown, true);
              }}
              routine={shown}
              teammate={teammate}
            />
          )}
        </DialogContent>
      </Dialog>
    ),
  };
};

/**
 * The person's `routines` with a Soul (`useRoutines`), and the way to another.
 * Their dialog is drawn by whoever has them, where it stays.
 */
export const Routines = ({
  routines: { list, failed, action, add, look },
  canAdd = true,
}: {
  routines: ReturnType<typeof useRoutines>;
  /** Whether a new routine can be added for this Soul right now. */
  canAdd?: boolean;
}) => {
  const { t } = useLingui();
  if (!canAdd && list.length === 0 && failed === undefined) {
    return null;
  }
  const addRow = canAdd ? (
    <SidePanelSectionAdd onClick={add}>
      <Trans>New routine</Trans>
    </SidePanelSectionAdd>
  ) : null;
  return (
    <SidePanelSection
      action={
        !canAdd || list.length === 0 ? undefined : (
          <Button onClick={add} size="xs" variant="ghost">
            <Trans>New routine</Trans>
          </Button>
        )
      }
      title={t`Routines`}
    >
      {list.length === 0 ? (
        addRow
      ) : (
        <ItemGroup aria-label={t`Routines`} separated stack>
          {list.map((routine) => (
            <RoutineRow
              action={action}
              key={routine.id}
              onOpen={() => {
                look(routine);
              }}
              routine={routine}
            />
          ))}
        </ItemGroup>
      )}
      {failed === undefined ? null : (
        <div {...stylex.props(styles.failed)}>
          <Failed why={failed} />
        </div>
      )}
    </SidePanelSection>
  );
};
