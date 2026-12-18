import { skillTestLimits } from "@grasp-os/shared/skills";
import type {
  ListedSkill,
  SkillProposal,
  SkillTestAnswer,
  SkillTestCase,
  SkillTestResult,
  SkillUpdate,
} from "@grasp-os/shared/skills";
import { Button } from "@grasp-os/ui/components/button";
import {
  DialogBody,
  DialogClose,
  DialogFooter,
} from "@grasp-os/ui/components/dialog";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Heading } from "@grasp-os/ui/components/heading";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import { Input } from "@grasp-os/ui/components/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { FlaskConicalIcon, XIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

import { ErrorText } from "../error-text.tsx";
import { codeText } from "../error-words.ts";
import { formatDollars, formatNumber } from "../format.ts";
import { useCore } from "../use-core.ts";
import { callSkills } from "./compose-skill.ts";
import type { Skills } from "./compose-skill.ts";
import { skillTitleOf } from "./skill-card/parse-skill-doc.ts";
import type { Read } from "./skill-doc-dialog.tsx";
import { DocHeader, TopBar } from "./skill-doc-dialog.tsx";

// A skill proposed to the person, tested as an update of one of their own
// skills, which they choose here (core's skill-updates.ts): the skill's
// instructions now and as the proposal would write them, exactly; tasks
// they write, each with the answer that counts; and two actions, Test,
// which writes nothing, and Apply if it passes, the one that may. After an
// update was written, Restore puts back the version before it. Core holds
// every rule: the view only asks.

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: space["3"] },
  // An exact text on its framed page, as the proposal's own.
  page: {
    minWidth: 0,
    margin: 0,
    padding: space["4"],
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
  },
  task: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    paddingBlockEnd: space["3"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  start: { alignSelf: "flex-start" },
});

/** Three empty tasks: the fewest a test takes. */
const blankTasks = (): SkillTestCase[] =>
  Array.from({ length: skillTestLimits.casesMin }, () => ({
    prompt: "",
    expected: "",
  }));

/** A prompt as core tells tasks apart: spaces at its ends and runs of spaces aside. */
const promptKey = (prompt: string): string =>
  prompt.normalize("NFC").trim().replaceAll(/\s+/gu, " ");

/** The tasks a test sends: each row with either field typed, when every one is whole and distinct. */
const tasksToSend = (
  rows: readonly SkillTestCase[]
): SkillTestCase[] | null => {
  const filled = rows.filter(
    ({ prompt, expected }) => prompt.trim() !== "" || expected.trim() !== ""
  );
  const whole = filled.every(
    ({ prompt, expected }) =>
      prompt.trim() !== "" &&
      expected.trim() !== "" &&
      prompt.length <= skillTestLimits.promptMax &&
      expected.length <= skillTestLimits.expectedMax
  );
  const distinct =
    new Set(filled.map(({ prompt }) => promptKey(prompt))).size ===
    filled.length;
  return whole &&
    distinct &&
    filled.length >= skillTestLimits.casesMin &&
    filled.length <= skillTestLimits.casesMax
    ? filled
    : null;
};

/** How one answer scored, in a word or two. */
const ScoreWords = ({ answer }: { answer: SkillTestAnswer }) => {
  if (answer.score === "matched") {
    return <Trans context="a test answer">Matched</Trans>;
  }
  if (answer.score === "missed") {
    return <Trans context="a test answer">Missed</Trans>;
  }
  return <Trans context="a test answer">No answer</Trans>;
};

/** What a test came to, in whole sentences: whether it passed, why not, and whether anything was saved. */
const Verdict = ({ result }: { result: SkillTestResult }) => {
  const { t } = useLingui();
  const failed = result.cases.filter(
    ({ before, after }) => before.score === "failed" || after.score === "failed"
  ).length;
  const improved = result.cases.filter(
    ({ before, after }) =>
      before.score === "missed" && after.score === "matched"
  ).length;
  const regressed = result.cases.filter(
    ({ before, after }) =>
      before.score === "matched" && after.score === "missed"
  ).length;
  const same = result.cases.length - failed - improved - regressed;
  const lines = [
    t`${plural(improved, {
      one: "# task matched only with the change.",
      other: "# tasks matched only with the change.",
    })}`,
    t`${plural(regressed, {
      one: "# task matched only without it.",
      other: "# tasks matched only without it.",
    })}`,
    t`${plural(same, {
      one: "# task scored the same both ways.",
      other: "# tasks scored the same both ways.",
    })}`,
    ...(failed === 0
      ? []
      : [
          t`${plural(failed, {
            one: "# task is missing an answer, so the test is incomplete.",
            other: "# tasks are missing an answer, so the test is incomplete.",
          })}`,
        ]),
  ];
  let outcome = t`It didn't pass, so nothing was saved. A test passes only when every answer came, at least one task matched only with the change, and none matched only without it.`;
  if (result.passes && result.applied !== null) {
    const { version } = result.applied;
    outcome = t`It passed and was saved as version ${version}.`;
  } else if (result.passes && result.unapplied !== null) {
    const why = codeText(result.unapplied, "");
    outcome = t`It passed, but nothing was saved. ${why}`;
  } else if (result.passes) {
    outcome = t`It passed. Nothing was saved.`;
  }
  return (
    <div {...stylex.props(styles.stack)}>
      <Text size="sm">
        <strong>{outcome}</strong>
      </Text>
      {lines.map((line) => (
        <Text key={line} size="sm">
          {line}
        </Text>
      ))}
    </div>
  );
};

/** Each task, its expected answer, and what came back both ways. */
const Answers = ({ result }: { result: SkillTestResult }) => {
  const { t } = useLingui();
  const { model } = result;
  const { calls, inputTokens, outputTokens, cost, partial } = result.usage;
  const input = formatNumber(inputTokens);
  const output = formatNumber(outputTokens);
  const dollars = formatDollars(cost);
  return (
    <div {...stylex.props(styles.stack)}>
      {result.cases.map(({ prompt, expected, before, after }) => (
        <div key={prompt} {...stylex.props(styles.task)}>
          <Text size="sm">
            <strong>{prompt}</strong>
          </Text>
          <Text size="sm" color="muted">
            <Trans>Expected: {expected}</Trans>
          </Text>
          <Text size="sm">
            <Trans>
              Now: <ScoreWords answer={before} />
            </Trans>
            {before.answer === null ? null : ` · ${before.answer}`}
          </Text>
          <Text size="sm">
            <Trans>
              With the change: <ScoreWords answer={after} />
            </Trans>
            {after.answer === null ? null : ` · ${after.answer}`}
          </Text>
        </div>
      ))}
      <Text size="sm" color="muted">
        {partial
          ? t`${plural(calls, {
              one: `# call to ${model}: at least ${input} input and ${output} output tokens, ${dollars} at list prices. A call that failed may have used more, which isn't counted here.`,
              other: `# calls to ${model}: at least ${input} input and ${output} output tokens, ${dollars} at list prices. Calls that failed may have used more, which isn't counted here.`,
            })}`
          : t`${plural(calls, {
              one: `# call to ${model}: ${input} input and ${output} output tokens, ${dollars} at list prices.`,
              other: `# calls to ${model}: ${input} input and ${output} output tokens, ${dollars} at list prices.`,
            })}`}
      </Text>
      <Text size="sm" color="muted">
        <Trans>
          A test shows how the change does on these tasks only. Answers can
          differ from one run to the next, and an answer counts only when it
          matches the expected one exactly.
        </Trans>
      </Text>
    </div>
  );
};

/** The skill's instructions now and as the change would write them, exactly. */
const Comparison = ({ update }: { update: SkillUpdate }) => {
  const { t } = useLingui();
  const { version } = update;
  return (
    <>
      <Text size="sm">
        <Trans>
          Only the instructions change. The skill keeps its name, its
          description and what it needs.
        </Trans>
      </Text>
      <section aria-label={t`Now`} {...stylex.props(styles.stack)}>
        <Heading level={3} size="2xs">
          <Trans>Now, version {version}</Trans>
        </Heading>
        <pre {...stylex.props(styles.page)}>{update.before}</pre>
      </section>
      <section aria-label={t`With the change`} {...stylex.props(styles.stack)}>
        <Heading level={3} size="2xs">
          <Trans>With the change</Trans>
        </Heading>
        <pre {...stylex.props(styles.page)}>{update.after}</pre>
      </section>
    </>
  );
};

/** The person's tasks, each with the answer that counts, and what testing them costs. */
const Tasks = ({
  rows,
  disabled,
  onRows,
}: {
  rows: readonly SkillTestCase[];
  disabled: boolean;
  onRows: (rows: SkillTestCase[]) => void;
}) => {
  const { t } = useLingui();
  const calls =
    (tasksToSend(rows)?.length ??
      Math.max(rows.length, skillTestLimits.casesMin)) * 2;
  const edit = (at: number, fields: Partial<SkillTestCase>) => {
    onRows(
      rows.map((row, index) => (index === at ? { ...row, ...fields } : row))
    );
  };
  return (
    <section aria-label={t`Tasks`} {...stylex.props(styles.stack)}>
      <Heading level={3} size="2xs">
        <Trans>Tasks</Trans>
      </Heading>
      <Text size="sm" color="muted">
        <Trans>
          Write new tasks the draft hasn&apos;t seen, each with the exact answer
          that counts as right. Write at least three different ones.
        </Trans>
      </Text>
      {rows.map((row, at) => {
        const number = at + 1;
        return (
          <div key={at} {...stylex.props(styles.task)}>
            <Field disabled={disabled}>
              <FieldLabel>
                <Trans>Task {number}</Trans>
              </FieldLabel>
              <Textarea
                onValueChange={(prompt: string) => {
                  edit(at, { prompt });
                }}
                rows={2}
                value={row.prompt}
              />
            </Field>
            <Field disabled={disabled}>
              <FieldLabel>
                <Trans>Expected answer {number}</Trans>
              </FieldLabel>
              <Input
                onValueChange={(expected: string) => {
                  edit(at, { expected });
                }}
                value={row.expected}
              />
            </Field>
            {rows.length > skillTestLimits.casesMin ? (
              <Button
                disabled={disabled}
                onClick={() => {
                  onRows(rows.filter((_, index) => index !== at));
                }}
                size="sm"
                style={styles.start}
                type="button"
                variant="ghost"
              >
                <Icon icon={XIcon} />
                <Trans>Remove task {number}</Trans>
              </Button>
            ) : null}
          </div>
        );
      })}
      {rows.length < skillTestLimits.casesMax ? (
        <Button
          disabled={disabled}
          onClick={() => {
            onRows([...rows, { prompt: "", expected: "" }]);
          }}
          size="sm"
          style={styles.start}
          type="button"
          variant="outline"
        >
          <Trans>Add a task</Trans>
        </Button>
      ) : null}
      <Text size="sm" color="muted">
        {t`${plural(calls, {
          one: "Each task is asked twice, as the skill is now and with the change: # call to your organization's default model, with no tools, and nothing is sent or done anywhere. Calls count toward your organization's AI usage.",
          other:
            "Each task is asked twice, as the skill is now and with the change: # calls to your organization's default model, with no tools, and nothing is sent or done anywhere. Calls count toward your organization's AI usage.",
        })}`}
      </Text>
    </section>
  );
};

/** What a test came to, and, once it wrote the change, the way back to the version before it. */
const Outcome = ({
  result,
  previous,
  restored,
  busy,
  onRestore,
}: {
  result: SkillTestResult;
  /** The version the change was compared with. */
  previous: number;
  restored: ListedSkill | undefined;
  busy: boolean;
  onRestore: () => void;
}) => {
  const { t } = useLingui();
  const version = restored?.version;
  return (
    <section aria-label={t`Result`} {...stylex.props(styles.stack)}>
      <Heading level={3} size="2xs">
        <Trans>Result</Trans>
      </Heading>
      <Verdict result={result} />
      <Answers result={result} />
      {result.applied !== null && restored === undefined ? (
        <Button
          disabled={busy}
          onClick={onRestore}
          size="sm"
          style={styles.start}
          type="button"
          variant="outline"
        >
          <Trans>Restore version {previous}</Trans>
        </Button>
      ) : null}
      {restored === undefined ? null : (
        <Text size="sm">
          <Trans>
            Restored: version {version} has the instructions of the version
            before the change.
          </Trans>
        </Text>
      )}
    </section>
  );
};

/** The foot: Back, Test and Apply if it passes; Done once the change was written. */
const Foot = ({
  written,
  busy,
  ready,
  onBack,
  onRun,
}: {
  written: boolean;
  busy: boolean;
  ready: boolean;
  onBack: () => void;
  onRun: (apply: boolean) => void;
}) => {
  const { t } = useLingui();
  return (
    <DialogFooter>
      {written ? (
        <DialogClose>{t`Done`}</DialogClose>
      ) : (
        <>
          <Button
            disabled={busy}
            onClick={onBack}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t`Back`}
          </Button>
          <Button
            disabled={!ready}
            onClick={() => {
              onRun(false);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {t({ message: "Test", context: "test a skill's change" })}
          </Button>
          <Button
            disabled={!ready}
            onClick={() => {
              onRun(true);
            }}
            size="sm"
            type="button"
            variant="default"
          >
            {t`Apply if it passes`}
          </Button>
        </>
      )}
    </DialogFooter>
  );
};

/** The proposal `proposal` tested as an update of one of `own`, the person's skills, in the skill's dialog. */
export const SkillUpdateTest = ({
  proposal,
  own,
  busy,
  onPending,
  onBack,
  onChanged,
}: {
  proposal: SkillProposal;
  own: readonly ListedSkill[];
  /** Whether the page waits on something, this test's own call or not. */
  busy: boolean;
  /**
   * Runs `work` as the page's own: the page and its dialog start nothing
   * else until it ends, even once the dialog was closed, so no edit is
   * made from a version a write is about to replace and no test is asked
   * twice.
   */
  onPending: (work: () => Promise<void>) => void;
  /** Back to the proposal. */
  onBack: () => void;
  /**
   * After a skill of theirs was written, with what was written: the page
   * keeps it at once. Without, when a write failed and may have landed or
   * the skill changed elsewhere: the call stays pending until the page has
   * read itself again, so nothing is changed from what it showed before.
   */
  onChanged: (written?: ListedSkill) => Promise<void>;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const [name, setName] = useState("");
  const [compared, setCompared] = useState<Read<SkillUpdate>>();
  const [rows, setRows] = useState<SkillTestCase[]>(blankTasks);
  /** The last test's result, with the update it tested: what Restore puts back. */
  const [tested, setTested] = useState<{
    of: SkillUpdate;
    result: SkillTestResult;
  }>();
  const [restored, setRestored] = useState<ListedSkill>();
  const [failed, setFailed] = useState<string>();
  /** The last choice, its own each time (none too): only its comparison is shown. */
  const choosing = useRef<object>({});

  const choose = (next: string) => {
    const choice = {};
    choosing.current = choice;
    setName(next);
    setTested(undefined);
    setFailed(undefined);
    setCompared(next === "" ? undefined : { state: "loading" });
    if (next === "") {
      return;
    }
    void (async () => {
      const answer = await callSkills(
        core,
        async (skills) => await skills.compareProposal(proposal.key, next)
      );
      if (choosing.current === choice) {
        setCompared(answer);
      }
    })();
  };

  /**
   * Asks core, as the page's pending work; `done` with what it answered,
   * or says why not. A call that `writes` and fails may still have
   * written: the page reads itself again, as its own actions do.
   */
  const ask = <T,>(
    call: (skills: Skills) => Promise<T>,
    done: (data: T) => Promise<void> | void,
    writes: boolean
  ) => {
    setFailed(undefined);
    onPending(async () => {
      const answer = await callSkills(core, call);
      if (answer.state === "ready") {
        await done(answer.data);
      } else {
        setFailed(answer.message);
        if (writes) {
          await onChanged();
        }
      }
    });
  };

  const tasks = tasksToSend(rows);
  const update = compared?.state === "ready" ? compared.data : undefined;
  const result = tested?.result;
  const applied = result?.applied ?? null;
  const written = applied !== null;
  const ready = !busy && update !== undefined && tasks !== null && !written;

  const run = (apply: boolean) => {
    if (ready) {
      // A result shown stays only while nothing newer was asked: an
      // apply whose answer is lost may have written over what it says.
      setTested(undefined);
      ask(
        async (skills) =>
          await skills.testProposal(
            proposal.key,
            update.name,
            update.version,
            tasks,
            apply
          ),
        async (answered) => {
          setTested({ of: update, result: answered });
          if (answered.applied !== null) {
            // The page keeps what was written: nothing waits on its read.
            void onChanged(answered.applied);
          } else if (answered.unapplied !== null) {
            // The skill changed since the page read it.
            await onChanged();
          }
        },
        apply
      );
    }
  };

  // Back to the very version the test compared, over the one it wrote.
  const restore = () => {
    if (tested !== undefined && applied !== null) {
      ask(
        async (skills) =>
          await skills.restore(
            tested.of.name,
            tested.of.version,
            applied.version
          ),
        (back) => {
          setRestored(back);
          void onChanged(back);
        },
        true
      );
    }
  };

  const title = t`Test as an update`;
  const proposed = skillTitleOf(proposal.name);
  return (
    <>
      <TopBar
        mark={<IconTile icon={FlaskConicalIcon} variant="tinted" />}
        more={[]}
        title={title}
      />
      <DocHeader
        description={
          <Trans>
            Compare {proposed} with one of your skills on tasks you write.
            Nothing is saved unless you choose Apply if it passes.
          </Trans>
        }
        skill={false}
        title={title}
      />
      <DialogBody>
        <Field disabled={busy || written}>
          <FieldLabel>
            <Trans>Skill to update</Trans>
          </FieldLabel>
          <NativeSelect
            onChange={(event) => {
              choose(event.target.value);
            }}
            value={name}
          >
            <NativeSelectOption value="">{t`Choose a skill`}</NativeSelectOption>
            {own.map((skill) => (
              <NativeSelectOption key={skill.name} value={skill.name}>
                {skillTitleOf(skill.name)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {compared?.state === "loading" ? (
          <Text size="sm" color="muted">
            <Trans>Reading the instructions…</Trans>
          </Text>
        ) : null}
        {compared?.state === "refused" ? (
          <ErrorText>{compared.message}</ErrorText>
        ) : null}
        {update === undefined ? null : (
          <>
            <Comparison update={update} />
            <Tasks
              disabled={busy || written}
              onRows={(next) => {
                setTested(undefined);
                setRows(next);
              }}
              rows={rows}
            />
          </>
        )}
        {busy && result === undefined ? (
          <Text size="sm" color="muted">
            <Trans>Testing… This can take a minute or two.</Trans>
          </Text>
        ) : null}
        {tested === undefined ? null : (
          <Outcome
            busy={busy}
            onRestore={restore}
            previous={tested.of.version}
            restored={restored}
            result={tested.result}
          />
        )}
        {failed === undefined ? null : <ErrorText>{failed}</ErrorText>}
      </DialogBody>
      <Foot
        busy={busy}
        onBack={onBack}
        onRun={run}
        ready={ready}
        written={written}
      />
    </>
  );
};
