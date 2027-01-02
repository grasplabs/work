import type { WorkflowStartForm } from "@grasp-os/shared/workflow-resources";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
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
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import type { ComponentProps } from "react";

import { changeFailureText } from "../core/core-dropped-error.ts";
import { useCore } from "../core/use-core.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { failureText } from "../errors/error-words.ts";
import { useFocusLanding } from "./focus-landing.ts";
import { useStartPeople } from "./people-names.ts";
import { PeopleUnread } from "./person-field.tsx";
import { RunReadFailed } from "./run-detail.tsx";
import { asksPerson, draftOf, shapeOfSchema } from "./sample-values.ts";
import type { SampleFault } from "./sample-values.ts";
import { InputFields } from "./trigger-input-fields.tsx";
import { blankOf, fixedInputOf, fixedShapeOf } from "./trigger-inputs.ts";
import type { FixedInput } from "./trigger-inputs.ts";
import { isUnapprovedStart, ToApprovals } from "./unapproved-start.tsx";

// Starting a workflow by hand from its page (GRA-1305), as the person
// who presses Start: a run at the version core says a start runs, with a
// form for its input from that version's schema
// (`workflowResources.startForm`), filled in as a schedule's input is
// (trigger-inputs.ts), empty until someone types. A field that takes a
// person is picked from the organization's people, teams and roles: core
// gives the people and teams (`workflowResources.startPeople`, a read it
// records) only once the dialog opens on such a form, never as the page
// loads. Offered to anyone with a role in the workflow, who may start it;
// core decides again on the start, and what it refuses is said in the
// dialog. A start carries a key made for the input it sends, sent again
// with the same input, so pressing again after a lost answer starts
// nothing twice; input changed since is another start, under a new key.
// The input is out of use while its start is under way, so what is said of
// the start is said beside what was sent.
// Once one started, the form starts nothing more until its input changes.
// While the workflow is paused, core starts none: the dialog says so.

/** What a start started, as the dialog says it. */
interface Started {
  kind: "listed";
  /** The run it started, where the page can open it. */
  runId?: string;
}

const styles = stylex.create({
  form: { display: "grid", rowGap: space["4"], outline: "none" },
  // On its own line, whole however long: it says what is about to run.
  name: { display: "block" },
});

/** An input with nothing filled in. */
const emptyInput = (args: WorkflowStartForm["args"]): FixedInput => {
  const shape = fixedShapeOf(args);
  // One nobody says the shape of is put together from named fields.
  const named = shape.kind === "any" ? draftOf(shape, {}) : undefined;
  return { draft: named ?? blankOf(shape), people: {} };
};

/**
 * What the run starts with, filled in. Shown only while the dialog is
 * open, so whom it may name is read as it opens on a form that asks for
 * someone, or as a live update makes it one.
 */
const StartFields = ({
  workflow,
  ...input
}: Omit<ComponentProps<typeof InputFields>, "name" | "people"> & {
  workflow: string;
}) => {
  const { t } = useLingui();
  const names = useStartPeople(workflow, asksPerson(shapeOfSchema(input.args)));
  const shown = useRef<HTMLDivElement>(null);
  // Try again goes with the names it brought.
  useFocusLanding(names.regained, () => shown.current);
  return (
    <div ref={shown} tabIndex={-1} {...stylex.props(styles.form)}>
      <PeopleUnread names={names} />
      <InputFields
        {...input}
        name={t`What it starts with`}
        people={names.people}
      />
    </div>
  );
};

/**
 * The dialog that starts a run of `workflow`: a field for each part of
 * `args`, those that take a person after them, once they are read
 * (`ready`); `start` starts the run with the input and the dialog's key, and
 * says what it started.
 */
const StartDialog = ({
  open,
  onOpenChange,
  returnTo,
  name,
  description,
  ready,
  paused,
  args,
  workflow,
  start,
  unread,
  onReadAgain,
  regained,
  onFiles,
  onOpenRun,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnTo: () => HTMLElement | null;
  /** Whether how it starts was read: nothing starts before. */
  ready: boolean;
  /** Whether it is paused: nothing starts meanwhile. */
  paused: boolean;
  /** Why the form couldn't be read, or read again for the version live now. */
  unread: string | undefined;
  onReadAgain: () => void;
  /** Changes once Try again read it: focus, whose button went, needs a place. */
  regained: number | undefined;
  /** Opens a run beside the workflow's runs: "Open the run" once one started. */
  onOpenRun?: ((id: string) => void) | undefined;
  /** What people call the workflow. */
  name: string;
  description: string;
  /** The input it takes, as JSON Schema. */
  args: WorkflowStartForm["args"];
  workflow: string;
  start: (input: unknown, key: string) => Promise<Started>;
  /** Shows the workflow's What it may use, where a refused binding is approved. */
  onFiles?: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const ids = useId();
  const [input, setInput] = useState(() => emptyInput(args));
  const [fault, setFault] = useState<SampleFault>();
  const [failure, setFailure] = useState<string>();
  const [unapproved, setUnapproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState<Started>();
  // The key the input last tried was sent under, sent again while the
  // input stays the same: a start whose answer was lost is answered
  // again, never made twice. Input changed since is another start.
  const [key, setKey] = useState<string>();
  const asked = JSON.stringify(args);
  const [formFor, setFormFor] = useState(asked);
  if (formFor !== asked) {
    // A version that asks for something else went live: its form starts
    // afresh, in place, so an open dialog stays open.
    setFormFor(asked);
    setInput(emptyInput(args));
    setFault(undefined);
    setKey(undefined);
  }
  // Opened again, it says nothing of the start before; what was typed stays.
  const [shown, setShown] = useState(open);
  if (open !== shown) {
    setShown(open);
    setStarted(undefined);
    setFailure(undefined);
    setUnapproved(false);
    setFault(undefined);
  }
  /**
   * Takes the input as changed: another input is another start. Not while
   * one is under way, as from a list or a calendar still open then.
   */
  const change = (next: FixedInput): void => {
    if (busy) {
      return;
    }
    setInput(next);
    setStarted(undefined);
    setFault(undefined);
    setKey(undefined);
  };

  const form = useRef<HTMLFormElement>(null);
  useFocusLanding(regained, () => form.current);
  // What had focus as a start was asked for, out of use until it is
  // answered: focus goes back there then, or to the form where it can't.
  const askedFrom = useRef<Element>(null);
  const [answered, setAnswered] = useState<number>();
  useFocusLanding(answered, () => {
    const from = askedFrom.current;
    return from instanceof HTMLElement &&
      from.isConnected &&
      !from.matches(":disabled")
      ? from
      : form.current;
  });

  // Enter in a field asks as the button does, whatever the button now is.
  const off = busy || !ready || paused || started !== undefined;
  const submit = async (): Promise<void> => {
    if (off) {
      return;
    }
    setFault(undefined);
    setFailure(undefined);
    setUnapproved(false);
    const taken = fixedInputOf(args, input, { allowEmptyText: true });
    if (!taken.ok) {
      setFault(taken.fault);
      return;
    }
    askedFrom.current = document.activeElement;
    setBusy(true);
    const sent = key ?? crypto.randomUUID();
    setKey(sent);
    try {
      setStarted(await start(taken.input, sent));
      // Another start is another run.
      setKey(undefined);
    } catch (error) {
      setFailure(changeFailureText(error));
      setUnapproved(isUnapprovedStart(error));
    }
    setBusy(false);
    setAnswered((before) => (before ?? 0) + 1);
  };

  const formId = `${ids}-form`;
  const runId = started?.runId;
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent finalFocus={returnTo}>
        <DialogHeader>
          <DialogTitle>{t`Start a run`}</DialogTitle>
          <DialogDescription>
            {/* A phone's bar has no room for it: said here, and read out with what a start does. */}
            <Text as="span" color="default" style={styles.name} weight="medium">
              {name}
            </Text>{" "}
            {description}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            id={formId}
            // Each field says what is wrong with it, in the page's words.
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            ref={form}
            tabIndex={-1}
            {...stylex.props(styles.form)}
          >
            <RunReadFailed failure={unread} retry={onReadAgain} />
            {ready ? (
              <StartFields
                args={args}
                disabled={busy}
                fault={fault}
                onChange={change}
                value={input}
                workflow={workflow}
              />
            ) : null}
            {ready || unread !== undefined ? null : (
              <Spinner aria-label={t`Loading what it starts with`} />
            )}
            {paused && started === undefined ? (
              <Alert appearance="subtle">
                <AlertDescription>
                  {t`This workflow is paused, so it doesn't start new runs. Someone who builds it can resume it.`}
                </AlertDescription>
              </Alert>
            ) : null}
            <ErrorText>{paused ? undefined : failure}</ErrorText>
            {unapproved && onFiles !== undefined ? (
              <ToApprovals
                onFiles={() => {
                  onOpenChange(false);
                  onFiles();
                }}
              />
            ) : null}
            {started === undefined ? null : (
              <output>
                <Text size="sm">
                  {t`The run started. It is listed with the workflow's runs.`}
                </Text>
              </output>
            )}
          </form>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Close`}</DialogClose>
          {/* Once started, the next step is to see it: Open the run takes
              Start's place, and Close closes as before. */}
          {runId !== undefined && onOpenRun !== undefined ? (
            <Button
              onClick={() => {
                onOpenChange(false);
                onOpenRun(runId);
              }}
            >
              {t`Open the run`}
            </Button>
          ) : (
            <Button disabled={off} form={formId} type="submit">
              {busy ? t`Starting…` : t`Start the run`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/**
 * Starts the live version of independent workflow `workflow` by hand, in a
 * dialog its page opens (run-control.tsx): what it starts with is read
 * before it opens, and again for each version that goes live; why it can't
 * be, the dialog says, with Try again. `onFiles` shows what it may use.
 */
export const StartIndependentRun = ({
  open,
  onOpenChange,
  returnTo,
  workflow,
  name,
  live,
  paused,
  onFiles,
  onOpenRun,
  onStarted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What takes focus as the dialog closes: what opened it. */
  returnTo: () => HTMLElement | null;
  workflow: string;
  /** What people call it. */
  name: string;
  /** The version live now: what a run starts with is read again for each, in place, so an open dialog stays open. */
  live: number;
  /** Whether it is paused: it starts no runs until someone who builds it resumes it. */
  paused: boolean;
  onFiles?: () => void;
  /** Opens a run beside the workflow's runs. */
  onOpenRun?: (id: string) => void;
  /** Takes the run a start started, by its ID, before its runs are read again. */
  onStarted?: (id: string) => void;
}) => {
  const core = useCore();
  const router = useRouter();
  const { t } = useLingui();
  const [form, setForm] = useState<WorkflowStartForm>();
  const [unread, setUnread] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stopped = false;
    const read = async (): Promise<void> => {
      try {
        const given = await core.withSession(
          async (session) =>
            await session.workflowResources.startForm(workflow),
          undefined,
          { repeatable: true }
        );
        if (!stopped) {
          setForm(given);
          setUnread(undefined);
        }
      } catch (error) {
        if (!stopped) {
          setUnread(failureText(error));
        }
      }
    };
    void read();
    return () => {
      stopped = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `attempt` says when to read again
  }, [core, workflow, live, attempt]);
  const readAgain = (): void => {
    setAttempt((before) => before + 1);
  };
  const [retried, setRetried] = useState<number>();
  const tryAgain = (): void => {
    setRetried((before) => (before ?? 0) + 1);
    readAgain();
  };

  // Read once, a later read that failed leaves it, and a dialog open on it.
  const ready = typeof form?.version === "number";
  const version = form?.version ?? live;
  return (
    <StartDialog
      onOpenChange={onOpenChange}
      open={open}
      returnTo={returnTo}
      name={name}
      description={t`Runs version ${version} for real, as you, with what you fill in here.`}
      ready={ready}
      paused={paused}
      args={form?.args ?? null}
      workflow={workflow}
      onFiles={onFiles}
      onOpenRun={onOpenRun}
      unread={
        form !== undefined && !ready
          ? t`There is no live version to run.`
          : unread
      }
      onReadAgain={tryAgain}
      regained={unread === undefined ? retried : undefined}
      start={async (input, key) => {
        // Keyed (`key`, a new one per start): core starts it once
        // however often it is asked, so it is asked again on the next
        // connection when the one it went on dropped.
        const started = await core
          .withSession(
            async (session) =>
              await session.workflowResources.start(workflow, {
                // The version the form was filled in for: core says so if
                // another went live meanwhile.
                expected: version,
                args: input,
                key,
              }),
            undefined,
            { repeatable: true }
          )
          .catch((error: unknown) => {
            // However it failed: another version may be live, whose form
            // wasn't read.
            readAgain();
            throw error;
          });
        onStarted?.(started.id);
        // Its runs, as core lists them now: the new one among them.
        void router.invalidate();
        return { kind: "listed", runId: started.id };
      }}
    />
  );
};
