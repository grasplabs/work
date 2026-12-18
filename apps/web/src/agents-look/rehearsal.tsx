import { Button } from "@grasp-os/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@grasp-os/ui/components/sheet";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  BrainIcon,
  CalendarIcon,
  FileIcon,
  Icon,
  MailIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { arrival } from "../home/collapsible-section.tsx";
import { ApprovalCard } from "./approval-card.tsx";
import { look } from "./look-styles.ts";
import { Presence } from "./parts.tsx";
import type { Doing } from "./parts.tsx";
import type {
  CustomerMail,
  Draft,
  RehearsalStep,
  Teammate,
  TeammatesPort,
} from "./teammates.ts";
import type { Act } from "./use-teammates.ts";

// A test email to a teammate, in a sheet over its desk: the person picks a
// customer's question or types one, watches what the teammate looks at, and
// gets the card it would put on Home. Nothing goes out, but what the person
// teaches it here is taught for real.

const styles = stylex.create({
  work: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["4"],
    minWidth: 0,
  },
  orb: {
    display: "inline-flex",
    flexShrink: 0,
    margin: `calc(-1 * ${space["2"]})`,
  },
  steps: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    gap: space["2"],
    flexGrow: 1,
    minWidth: 0,
    minHeight: "3.5rem",
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  step: { display: "flex", alignItems: "flex-start", gap: space["2"] },
});

type Looked = Exclude<RehearsalStep, { kind: "draft" }>;

const stepIcons: Record<Looked["kind"], typeof MailIcon> = {
  read: MailIcon,
  brain: BrainIcon,
  calendar: CalendarIcon,
  playbook: FileIcon,
};

/** Runs a test to its end, telling `onStep` each thing as it comes; whether it got there. */
const run = async (
  port: TeammatesPort,
  test: { teammate: string; mail: CustomerMail },
  signal: AbortSignal,
  onStep: (step: RehearsalStep) => void
): Promise<boolean> => {
  try {
    for await (const step of port.rehearse(test, signal)) {
      if (signal.aborted) {
        return true;
      }
      onStep(step);
    }
    return true;
  } catch {
    return false;
  }
};

/** The test as it goes: nothing sent yet, under way, its card there, or failed. */
type Test =
  | { is: "idle" }
  | { is: "running"; looked: readonly Looked[] }
  | { is: "done"; looked: readonly Looked[]; draft: Draft }
  | { is: "failed" };

const doingOf: Record<Test["is"], Doing> = {
  idle: "waiting",
  running: "drafting",
  done: "pleased",
  failed: "watching",
};

const saysOf = (test: Test, name: string): string =>
  ({
    idle: `Send me something a customer would ask.`,
    running: "Let me look that up.",
    done: "Here is what I would put on your Home.",
    failed: `${name} couldn’t finish the test. Send it again.`,
  })[test.is];

/** A typed question as an email from someone the Brain doesn't know. */
const typedMail = (text: string): CustomerMail => ({
  id: "typed",
  from: "",
  address: "customer@company.example",
  subject: "Your test question",
  text,
  at: new Date().toISOString(),
});

const Work = ({ test, teammate }: { test: Test; teammate: Teammate }) => {
  const looked = "looked" in test ? test.looked : [];
  return (
    <div {...stylex.props(styles.work)}>
      <span {...stylex.props(styles.orb)}>
        <Presence
          doing={doingOf[test.is]}
          follow={test.is !== "running"}
          palette={teammate.palette}
          size="card"
        />
      </span>
      <ol aria-live="polite" {...stylex.props(styles.steps)}>
        <li key="says">
          <Text color="default" size="lg" variant="display">
            {saysOf(test, teammate.name)}
          </Text>
        </li>
        {looked.map(({ kind, says }) => (
          <li key={kind} {...stylex.props(styles.step, arrival.rise)}>
            <span {...stylex.props(look.quietIcon)}>
              <Icon icon={stepIcons[kind]} />
            </span>
            <Text color="muted" size="sm">
              {says}
            </Text>
          </li>
        ))}
      </ol>
    </div>
  );
};

const Bench = ({
  teammate,
  samples,
  port,
  act,
  onPlaybook,
}: {
  teammate: Teammate;
  samples: readonly CustomerMail[];
  port: TeammatesPort;
  act: Act;
  onPlaybook: () => void;
}) => {
  const [first] = samples;
  const [text, setText] = useState(first?.text ?? "");
  const [test, setTest] = useState<Test>({ is: "idle" });
  const going = useRef<AbortController>(null);
  const sample = samples.find((each) => each.text === text);
  useEffect(
    () => () => {
      going.current?.abort();
    },
    []
  );
  const send = async () => {
    going.current?.abort();
    const controller = new AbortController();
    going.current = controller;
    setTest({ is: "running", looked: [] });
    const went = await run(
      port,
      { teammate: teammate.id, mail: sample ?? typedMail(text) },
      controller.signal,
      (step) => {
        setTest((was) => {
          const looked = "looked" in was ? was.looked : [];
          return step.kind === "draft"
            ? { is: "done", looked, draft: step.draft }
            : { is: "running", looked: [...looked, step] };
        });
      }
    );
    if (!went) {
      setTest({ is: "failed" });
    }
  };
  return (
    <>
      <fieldset aria-label="Customer questions" {...stylex.props(look.pills)}>
        {samples.map((each) => (
          <Toggle
            key={each.id}
            onPressedChange={() => {
              setText(each.text);
            }}
            pressed={each.id === sample?.id}
            size="sm"
            variant="outline"
          >
            {each.subject}
          </Toggle>
        ))}
      </fieldset>
      <Textarea
        aria-label="The customer’s email"
        onValueChange={setText}
        placeholder="Write what a customer would ask"
        rows={4}
        value={text}
      />
      <div>
        <Button
          disabled={text.trim() === "" || test.is === "running"}
          focusableWhenDisabled
          onClick={() => {
            void send();
          }}
          size="sm"
        >
          {test.is === "idle" ? "Send test email" : "Send again"}
        </Button>
      </div>
      <Work teammate={teammate} test={test} />
      {test.is === "done" ? (
        <div key={test.draft.id} {...stylex.props(arrival.rise)}>
          <ApprovalCard
            act={act}
            draft={test.draft}
            onPlaybook={onPlaybook}
            teammate={teammate}
          />
        </div>
      ) : null}
    </>
  );
};

export const Rehearsal = ({
  teammate,
  samples,
  open,
  port,
  act,
  onClose,
  onPlaybook,
}: {
  teammate: Teammate;
  samples: readonly CustomerMail[];
  open: boolean;
  port: TeammatesPort;
  act: Act;
  onClose: () => void;
  onPlaybook: () => void;
}) => (
  <Sheet
    onOpenChange={(next) => {
      if (!next) {
        onClose();
      }
    }}
    open={open}
  >
    <SheetContent size="lg">
      <SheetHeader>
        <SheetTitle>{`Test ${teammate.name}`}</SheetTitle>
        <SheetDescription>
          It answers as it would a customer. Nothing is sent.
        </SheetDescription>
      </SheetHeader>
      <SheetBody>
        <Bench
          act={act}
          onPlaybook={onPlaybook}
          port={port}
          samples={samples}
          teammate={teammate}
        />
      </SheetBody>
    </SheetContent>
  </Sheet>
);
