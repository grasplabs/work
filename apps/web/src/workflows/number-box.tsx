import { Input } from "@grasp-os/ui/components/input";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { ErrorText } from "../errors/error-text.tsx";
import { pressOver } from "./press.ts";
import { TypedWord, WordPair } from "./sentence.tsx";
import {
  numberText,
  typedNumber,
  unfinishedIn,
  unfinishedNumber,
} from "./typed-number.ts";

// A number a workflow holds, typed as the page's language writes one
// (typed-number.ts) and kept to its last digit: Damsko's NumberField rounds
// to its step, and reads "1,5" as 15 in English. It is heard as it is typed,
// and once more as it is left or on Enter. What is no number is kept as it
// was typed, in the number's place (`unfinishedNumber`), so nothing saves,
// tests or publishes with another number until it is put right.

const styles = stylex.create({
  box: { display: "grid", gap: space["1"], minWidth: 0 },
  // Under the whole sentence it stands in.
  under: { order: 1, flexBasis: "100%" },
});

interface NumberProps {
  label: string;
  /** The number, or what is typed in its place. */
  value: number | string;
  locked: boolean;
  onValue: (value: number | string, now: boolean) => void;
}

/** What the control of a number takes, and why what it holds is none. */
const useNumber = ({ label, value, locked, onValue }: NumberProps) => {
  const { t, i18n } = useLingui();
  const why = useId();
  const [last, setLast] = useState<string>();
  const unfinished = unfinishedIn(value);
  const shown =
    typeof value === "number" ? numberText(value, i18n.locale) : unfinished;
  const read = (text: string) =>
    typedNumber(text, i18n.locale) ?? unfinishedNumber(text);
  // Only while it is what the number is: someone else's in its place shows,
  // and what was typed is offered back (autosave.tsx), never sent again as
  // the field is left.
  const typed = last !== undefined && read(last) === value ? last : undefined;
  // Not while it is typed: a number is none yet halfway through.
  const wrong = typed === undefined && unfinished !== undefined;
  const done = async (): Promise<void> => {
    if (typed === undefined) {
      setLast(undefined);
      return;
    }
    const next = read(typed);
    onValue(next, true);
    if (typeof next !== "number") {
      await pressOver();
    }
    setLast((now) => (now === typed ? undefined : now));
  };
  const example = numberText(1234.5, i18n.locale);
  return {
    why,
    wrong: wrong ? t`Type a number, such as ${example}.` : undefined,
    onText: (text: string) => {
      setLast(text);
      onValue(read(text), false);
    },
    control: {
      "aria-describedby": wrong ? why : undefined,
      "aria-invalid": wrong,
      "aria-label": label,
      inputMode: "decimal" as const,
      onBlur: () => {
        void done();
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void done();
        }
      },
      readOnly: locked,
      value: typed ?? shown ?? "",
    },
  };
};

/** A number in a field of its own. */
export const NumberBox = (props: NumberProps) => {
  const { why, wrong, onText, control } = useNumber(props);
  return (
    <div {...stylex.props(styles.box)}>
      <Input autoComplete="off" onValueChange={onText} {...control} />
      {wrong === undefined ? null : (
        <span id={why}>
          <ErrorText>{wrong}</ErrorText>
        </span>
      )}
    </div>
  );
};

/** A number in a sentence, what is wrong with it under the whole of that. */
export const NumberWord = ({
  focused,
  after = null,
  ...props
}: NumberProps & {
  focused?: boolean;
  /** What stands right after it. */
  after?: ReactNode;
}) => {
  const { why, wrong, onText, control } = useNumber(props);
  return (
    <>
      <WordPair after={after}>
        <TypedWord
          focused={focused}
          onChange={(event) => {
            onText(event.target.value);
          }}
          {...control}
        />
      </WordPair>
      {wrong === undefined ? null : (
        <span id={why} {...stylex.props(styles.under)}>
          <ErrorText>{wrong}</ErrorText>
        </span>
      )}
    </>
  );
};
