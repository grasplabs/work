import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { fieldLabel } from "../components/json-fields.tsx";
import { formatList, formatSince } from "../format.ts";
import { useAdmin } from "../hooks/use-admin.ts";
import type { PeopleAndTeams } from "../people/people-teams-picker.tsx";
import { stepName } from "./canvas/step-words.ts";
import { SampleEmailFields } from "./sample-email-fields.tsx";
import type { EmailStart } from "./sample-email.ts";
import { SampleFields } from "./sample-fields.tsx";
import type { SampleDraft, SampleFault } from "./sample-values.ts";
import { SampleAnswers, StartRow, useFieldName } from "./test-answers.tsx";
import { testStyles } from "./test-draft.styles.ts";
import type { Branch, OtherWay, Turned } from "./test-paths.ts";
import { waitKinds } from "./test-run.ts";
import type { On, PastInput } from "./test-run.ts";
import { asks, repeats, settingsKey, startKey } from "./test-samples.ts";
import type { TestDrafts, TestPart } from "./test-samples.ts";
import { numberText } from "./typed-number.ts";
import type { Test } from "./use-test.ts";

// What is filled in before a test: what it starts on, the value that decides
// the way it goes, and what each step that reaches outside answers. And what
// the button that tries another way after it says, in the same words.

const styles = stylex.create({
  // The lines that open, as one list.
  lines: {
    display: { default: "grid", ":empty": "none" },
    rowGap: space["2"],
    minWidth: 0,
  },
  // The other inputs to test on: no room kept where there are none.
  others: {
    display: { default: "flex", ":empty": "none" },
    flexWrap: "wrap",
    gap: space["1"],
  },
});

/**
 * What a test does otherwise than a run, for a draft it matters to alone:
 * a step that runs more than once gets one answer, and no wait takes time.
 */
const TestNotes = ({
  tasks,
  parts,
  source,
}: {
  tasks: readonly DiagramTask[];
  parts: readonly TestPart[];
  source: string;
}) => {
  const { t } = useLingui();
  const again = parts.flatMap((part) =>
    part.step !== undefined && asks(part) && repeats(source, tasks, part.step)
      ? [stepName(part.step)]
      : []
  );
  const waits = tasks.some(({ kind }) => waitKinds.has(kind));
  const repeated = formatList(again);
  const notes = [
    ...(again.length === 0
      ? []
      : [t`Runs more than once, with the same answer each time: ${repeated}.`]),
    ...(waits ? [t`Waits are skipped, however long they are.`] : []),
  ];
  return notes.length === 0 ? null : (
    <div {...stylex.props(testStyles.section)}>
      {notes.map((note) => (
        <Text color="muted" key={note} size="xs">
          {note}
        </Text>
      ))}
    </div>
  );
};

/** What else a test may start on, each at a press. */
const OtherInputs = ({
  on,
  recent,
  emailStart,
  onPick,
}: {
  on: On;
  /** Whether there are recent runs to take the input of. */
  recent: boolean;
  /** The email trigger a sample email comes in at first; none where it has none. */
  emailStart: EmailStart | undefined;
  onPick: (on: On) => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.others)}>
      {recent && (on.kind !== "recent" || on.only !== undefined) ? (
        <Button
          onClick={() => {
            onPick({ kind: "recent" });
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {t`Use recent inputs`}
        </Button>
      ) : null}
      {emailStart !== undefined && on.kind !== "email" ? (
        <Button
          onClick={() => {
            onPick({ kind: "email", start: emailStart });
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {t`Try a sample email`}
        </Button>
      ) : null}
      {on.kind === "example" ? null : (
        <Button
          onClick={() => {
            onPick({ kind: "example" });
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {t`Use an example`}
        </Button>
      )}
    </div>
  );
};

/** That a test starts on what recent runs did, all of them or the one of `only`. */
const RecentInputs = ({ only }: { only: PastInput | undefined }) => {
  const { t } = useLingui();
  const when = only?.at === undefined ? "" : formatSince(only.at);
  const admin = useAdmin();
  let words = admin
    ? t`Tests the draft on what everyone's most recent runs started with. Only that is real: steps still get sample answers.`
    : t`Tests the draft on what your most recent runs started with. Only that is real: steps still get sample answers.`;
  if (only !== undefined && only.at === undefined) {
    words = t`Tests the draft on what the run you came from started with. Only that is real: steps still get sample answers.`;
  } else if (only !== undefined) {
    words = t`Tests the draft on what the run of ${when} started with. Only that is real: steps still get sample answers.`;
  }
  return (
    <>
      <h3 {...stylex.props(testStyles.heading)}>
        {only === undefined ? t`Recent inputs` : t`One recent input`}
      </h3>
      <Text color="muted" size="sm">
        {words}
      </Text>
    </>
  );
};

/** A sample's value in a few words; none for one too long for a line. */
const useValueWords = () => {
  const { t, i18n } = useLingui();
  return (value: unknown): string | undefined => {
    if (typeof value === "boolean") {
      return value ? t`Yes` : t`No`;
    }
    if (typeof value === "number") {
      return numberText(value, i18n.locale);
    }
    return typeof value === "string" && value !== "" && value.length <= 40
      ? value
      : undefined;
  };
};

/** What the button that tries another way says: what it changes, in the rule's own terms. */
export const useOtherWayWords = () => {
  const { t } = useLingui();
  const valueWords = useValueWords();
  return (other: Pick<OtherWay, "way"> & { to?: Turned }): string => {
    switch (other.way) {
      case "approved": {
        return t`Try an approval`;
      }
      case "declined": {
        return t`Try a decline`;
      }
      case "unanswered": {
        return t`Try no answer`;
      }
      case "path": {
        const { is = "value", name: field, value: held } = other.to ?? {};
        const value = valueWords(held);
        if (field === undefined || value === undefined) {
          return t`Try the other path`;
        }
        const name = fieldLabel(field);
        return {
          over: t`Try ${name} above ${value}`,
          atLeast: t`Try ${name} from ${value}`,
          under: t`Try ${name} below ${value}`,
          atMost: t`Try ${name} up to ${value}`,
          value: t`Try ${name}: ${value}`,
        }[is];
      }
      default: {
        return other.way satisfies never;
      }
    }
  };
};

/** The way a branch goes with the samples now, and what sends it there. */
const useBranchWords = () => {
  const { t } = useLingui();
  const valueWords = useValueWords();
  return ({ step, name: field, turn }: Branch): string => {
    const name = field === undefined ? undefined : fieldLabel(field);
    const value = valueWords(turn?.from.value);
    let words = t`A sample answer decides “${step}”.`;
    if (name !== undefined) {
      // Stays while its value is half typed: nothing under it moves.
      words = t`${name} decides “${step}”.`;
    }
    if (turn !== undefined) {
      words = turn.from.holds
        ? t`With these samples, “${step}” goes to Yes.`
        : t`With these samples, “${step}” goes to No.`;
    }
    if (turn !== undefined && name !== undefined && value !== undefined) {
      words = turn.from.holds
        ? t`${name} is ${value}, so “${step}” goes to Yes.`
        : t`${name} is ${value}, so “${step}” goes to No.`;
    }
    if (turn?.from.path !== undefined) {
      const path = turn.from.path ?? t`Otherwise`;
      words =
        name === undefined || value === undefined
          ? t`With these samples, “${step}” goes to “${path}”.`
          : t`${name} is ${value}, so “${step}” goes to “${path}”.`;
    }
    return words;
  };
};

/** The sample that decides `branch`, to change where it stands, and the way that sends the test: nothing here runs it. */
export const PathChoice = ({
  branch,
  part,
  draft,
  fault,
  people,
  takesInput,
  onChange,
  onTurn,
}: {
  branch: Branch;
  /** What it is a sample of. */
  part: TestPart;
  draft: SampleDraft;
  fault: SampleFault | undefined;
  /** Whom a sample that takes a person may name, once read. */
  people: PeopleAndTeams | null;
  /** Whether the test starts with something that could seem to change it. */
  takesInput: boolean;
  onChange: (draft: SampleDraft) => void;
  /** Takes the samples that send it the other way. */
  onTurn: (drafts: TestDrafts) => void;
}) => {
  const { t } = useLingui();
  const valueWords = useValueWords();
  const fieldName = useFieldName();
  const branchWords = useBranchWords();
  const { shape } = part;
  const { name: field, answered, turn } = branch;
  const turned =
    turn?.to.name === undefined ? undefined : fieldLabel(turn.to.name);
  const next = valueWords(turn?.sample);
  const from = part.step === undefined ? "" : stepName(part.step);
  const fixed = takesInput
    ? t`This is a fixed sample answer from “${from}”. Changing what the test starts with won’t change it.`
    : t`This is a fixed sample answer from “${from}”.`;
  return (
    <div {...stylex.props(testStyles.section, testStyles.result)}>
      <Text size="sm" weight="medium">
        {branchWords(branch)}
      </Text>
      <SampleFields
        draft={draft}
        examples
        fault={fault}
        name={fieldName(part)}
        onChange={onChange}
        people={people}
        shape={
          shape.kind === "group"
            ? {
                ...shape,
                fields: shape.fields.filter((each) => each.name === field),
              }
            : shape
        }
      />
      {/* A yes or no turns at its own switch. */}
      {turn === undefined || typeof turn.from.value === "boolean" ? null : (
        <div {...stylex.props(styles.others)}>
          <Button
            onClick={() => {
              onTurn(turn.drafts);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {turned === undefined || next === undefined
              ? t`Change to the other path`
              : t`Change ${turned} to ${next}`}
          </Button>
        </div>
      )}
      {answered ? (
        <Text color="muted" size="xs">
          {fixed}
        </Text>
      ) : null}
    </div>
  );
};

/**
 * What is filled in before a test: the sample that decides the first
 * branch, then what the test starts with and what each step answers, each
 * in one line that opens.
 */
export const Setup = ({
  parts,
  drafts,
  tasks,
  draft,
  on,
  recent,
  email,
  people,
  revealed,
  open,
  fault,
  path,
  onPick,
  onReveal,
  onOpen,
  onChange,
}: {
  parts: readonly TestPart[];
  drafts: TestDrafts;
  tasks: readonly DiagramTask[];
  /** The draft's text. */
  draft: string;
  on: On;
  recent: boolean;
  email: Test["email"];
  /** Whom a sample that takes a person may name, once read. */
  people: PeopleAndTeams | null;
  /** Whether each sample answer shows, not only that there are some. */
  revealed: boolean;
  open: string | undefined;
  fault: { key: string; fault: SampleFault } | undefined;
  /** The first branch one sample decides, as it shows. */
  path: ReactNode;
  onPick: (on: On) => void;
  onReveal: (revealed: boolean) => void;
  onOpen: (key: string | undefined) => void;
  onChange: (key: string, draft: SampleDraft) => void;
}) => {
  const { t } = useLingui();
  const fieldName = useFieldName();
  const input = parts.find(({ key }) => key === startKey);
  const answers = parts.filter(
    (part) =>
      part.key === settingsKey || (part.step !== undefined && asks(part))
  );
  const others = (
    <OtherInputs
      emailStart={email.starts[0]}
      on={on}
      onPick={onPick}
      recent={recent}
    />
  );
  // Said where what a test starts with can be typed, as its AI steps read none of it.
  const fixed = answers.some(({ step }) => step !== undefined) ? (
    <Text color="muted" size="xs">
      {t`Steps get the same sample answers, whatever you change here.`}
    </Text>
  ) : null;
  let startsOn: ReactNode = null;
  if (input !== undefined && on.kind === "example") {
    const start = drafts[startKey] ?? "";
    startsOn = (
      <StartRow
        draft={start}
        onShow={(shown) => {
          onOpen(shown ? startKey : undefined);
        }}
        part={input}
        people={people}
        shown={open === startKey}
      >
        <SampleFields
          draft={start}
          examples
          fault={fault?.key === startKey ? fault.fault : undefined}
          name={fieldName(input)}
          onChange={(next) => {
            onChange(startKey, next);
          }}
          people={people}
          shape={input.shape}
        />
        {fixed}
        {others}
      </StartRow>
    );
  } else if (input !== undefined) {
    startsOn = (
      <section {...stylex.props(testStyles.section)}>
        {on.kind === "recent" ? <RecentInputs only={on.only} /> : null}
        {on.kind === "email" && email.given !== undefined ? (
          <>
            <SampleEmailFields
              email={email.sample}
              given={email.given}
              onChange={email.handleChange}
              onPick={(start) => {
                onPick({ kind: "email", start });
              }}
              start={on.start}
              starts={email.starts}
            />
            {fixed}
          </>
        ) : null}
        {others}
      </section>
    );
  }
  return (
    <>
      {path}
      <div {...stylex.props(styles.lines)}>
        {startsOn}
        {answers.length === 0 ? null : (
          <SampleAnswers
            drafts={drafts}
            fault={fault}
            onChange={onChange}
            onOpen={onOpen}
            onShow={(shown) => {
              onReveal(shown);
              const [only] = answers;
              if (shown && answers.length === 1) {
                onOpen(only?.key);
              }
            }}
            open={open}
            parts={answers}
            people={people}
            shown={revealed}
            tasks={tasks}
          />
        )}
      </div>
      <TestNotes parts={parts} source={draft} tasks={tasks} />
    </>
  );
};
