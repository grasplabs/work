import { routineDays, routineNameMax } from "@grasp-os/shared/routines";
import type { Routine, RoutineDays } from "@grasp-os/shared/routines";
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
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";

import { chatLink } from "../chat/chat-link.ts";
import { readWithin } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import { formatZone } from "../format.ts";
import { useCore } from "../use-core.ts";
import { Why } from "../why-tooltip.tsx";
import { ownTimeZone, weekdayNames } from "../workflows/schedule.ts";
import { Failed } from "./parts.tsx";
import { useReadAgain } from "./sync.ts";
import { useChange } from "./use-change.ts";

// What the person asks this teammate at set times (core's routines.ts):
// theirs alone, for whoever may chat with it. Each asks in a new chat,
// which Home tells of.

const styles = stylex.create({
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: space["3"],
  },
  failed: { paddingBlock: space["2"], paddingInline: space["4"] },
});

/** A day of the week, which begins a line, so it begins large. */
const dayName = (
  day: Exclude<RoutineDays, "weekdays" | "daily">,
  length: "long" | "short",
  { locale }: I18n
): string => {
  // Monday first, after the two that aren't one day.
  const name =
    weekdayNames(locale, length)[routineDays.indexOf(day) - 2] ?? day;
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
};

/** The days a routine runs on, as its field names them. */
const dayText = (days: RoutineDays, i18n: I18n): string => {
  if (days === "weekdays") {
    return i18n._(msg`Weekdays`);
  }
  return days === "daily"
    ? i18n._(msg`Every day`)
    : dayName(days, "long", i18n);
};

/** When a routine runs, in words short enough to stand whole beside its name. */
const whenText = (
  { days, time }: Pick<Routine, "days" | "time">,
  i18n: I18n
): string => {
  if (days === "weekdays") {
    return i18n._(msg`Weekdays at ${time}`);
  }
  if (days === "daily") {
    return i18n._(msg`Daily at ${time}`);
  }
  const day = dayName(days, "short", i18n);
  return i18n._(msg`${day} at ${time}`);
};

/** What a routine is to begin with. */
const fresh = { name: "", task: "", days: "weekdays", time: "08:00" } as const;

type Teammate = Pick<Public, "teammateId" | "name">;

/** Makes a routine with ID `id`, or changes or deletes `routine`, which has it. */
const RoutineForm = ({
  teammate: { teammateId, name },
  id,
  routine,
  action: { busy, failure, change },
  onDone,
}: {
  teammate: Teammate;
  id: string;
  routine: Routine | undefined;
  action: ReturnType<typeof useChange>;
  onDone: () => void;
}) => {
  const { t, i18n } = useLingui();
  const formId = useId();
  const [said, setSaid] = useState<
    Pick<Routine, "name" | "task" | "days" | "time">
  >(routine ?? fresh);
  const say = (part: Partial<typeof said>) => {
    setSaid((before) => ({ ...before, ...part }));
  };
  const lacks =
    said.name.trim() === "" || said.task.trim() === "" || said.time === "";
  const save = async () => {
    const saved = await change(async ({ teammates }) => {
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
      return true;
    });
    if (saved === true) {
      onDone();
    }
  };
  const remove = async () => {
    const removed = await change(async ({ teammates }) => {
      await teammates.routines.remove({ id });
      return true;
    });
    if (removed === true) {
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
              maxLength={4000}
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
          {routine === undefined || routine.lastChatId === null ? null : (
            <Text size="sm">
              <Link {...chatLink(routine.lastChatId)}>
                <Trans>Open the last answer</Trans>
              </Link>
            </Text>
          )}
          <Failed why={failure} />
        </Form>
      </DialogBody>
      <DialogFooter>
        {routine === undefined ? (
          <DialogClose asChild>
            <Button disabled={busy} variant="outline">
              <Trans>Cancel</Trans>
            </Button>
          </DialogClose>
        ) : (
          <Button
            disabled={busy}
            onClick={() => {
              void remove();
            }}
            variant="outline"
          >
            <Trans>Delete</Trans>
          </Button>
        )}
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

/** One routine: its name and when it runs, which opens it, and whether it is on. */
const RoutineRow = ({
  routine,
  action: { busy, change },
  onOpen,
}: {
  routine: Routine;
  action: ReturnType<typeof useChange>;
  onOpen: () => void;
}) => {
  const { i18n } = useLingui();
  /** Where the switch was put, until core's is read: it answers the press at once. */
  const [asked, setAsked] = useState<boolean>();
  const { id, name, on, timeZone } = routine;
  const when = whenText(routine, i18n);
  const turn = async (next: boolean) => {
    setAsked(next);
    await change(async ({ teammates }) => {
      await teammates.routines.switch({ id, on: next });
    });
    setAsked(undefined);
  };
  return (
    <Item onClick={onOpen} size="xs">
      <ItemMedia>
        <Icon icon={ClockIcon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          {name}
          <ItemDetail>
            {timeZone === ownTimeZone()
              ? when
              : `${when} · ${formatZone(timeZone)}`}
          </ItemDetail>
        </ItemTitle>
      </ItemContent>
      <ItemActions>
        <Switch
          aria-label={name}
          checked={asked ?? on}
          disabled={busy}
          onCheckedChange={(next) => {
            void turn(next);
          }}
        />
      </ItemActions>
    </Item>
  );
};

/** The person's routines with `teammate`, read while they are `shown`, and the way to another. */
export const Routines = ({
  teammate,
  shown = true,
}: {
  teammate: Teammate;
  shown?: boolean;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const action = useChange();
  const { teammateId } = teammate;
  const [read, setRead] = useState<{ list?: Routine[]; unread?: string }>({});
  /** What the dialog is open on, and goes on showing as it closes. */
  const [dialog, setDialog] = useState<{
    open: boolean;
    id: string;
    routine?: Routine;
  }>({ open: false, id: "" });
  useReadAgain(
    async (signal) => {
      if (!shown) {
        return;
      }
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
    { onReturn: shown },
    `${teammateId} ${shown}`
  );
  const { list = [], unread } = read;
  const change = (routine: Routine) => {
    action.clear();
    setDialog({ open: true, id: routine.id, routine });
  };
  const add = () => {
    action.clear();
    // It has its ID from the start, so a repeat saves it once.
    setDialog({ open: true, id: crypto.randomUUID() });
  };
  const close = () => {
    // What the dialog said went wrong goes with it.
    action.clear();
    setDialog((before) => ({ ...before, open: false }));
  };
  // Said in the dialog while that is open.
  const failed = dialog.open ? unread : (action.failure ?? unread);
  return (
    <SidePanelSection
      action={
        list.length === 0 ? undefined : (
          <Button onClick={add} size="xs" variant="ghost">
            <Trans>New routine</Trans>
          </Button>
        )
      }
      title={t`Routines`}
    >
      {list.length === 0 ? (
        <SidePanelSectionAdd onClick={add}>
          <Trans>New routine</Trans>
        </SidePanelSectionAdd>
      ) : (
        <ItemGroup aria-label={t`Routines`} separated stack>
          {list.map((routine) => (
            <RoutineRow
              action={action}
              key={routine.id}
              onOpen={() => {
                change(routine);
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
          <RoutineForm
            action={action}
            id={dialog.id}
            key={dialog.id}
            onDone={close}
            routine={dialog.routine}
            teammate={teammate}
          />
        </DialogContent>
      </Dialog>
    </SidePanelSection>
  );
};
