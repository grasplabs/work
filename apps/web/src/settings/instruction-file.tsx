import type {
  InstructionFileRef,
  InstructionFileText,
} from "@grasp-os/shared/instruction-files";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { changeThenRefresh } from "../change-then-refresh.ts";
import type { Session } from "../core.ts";
import { ErrorText } from "../error-text.tsx";
import { useCoreAction } from "../use-core-action.ts";

// An instruction file, as someone who may change it edits it: what every
// chat it applies to starts with (core's instruction-files.ts). Saved
// whole as the file's next version when they press Save, after the
// version they started from, so it never overwrites a save they didn't
// see; the one before stays as its history. Emptied, it loads nowhere. Core decides who may read and save each file; a
// page shows one only to those core lets read it.

const styles = stylex.create({
  // One field the card's whole width, its buttons at its end.
  whole: { maxWidth: "none" },
  buttons: {
    display: "flex",
    justifyContent: "flex-end",
    gap: space["2"],
  },
});

/** What was typed and couldn't be saved before an editor opened. */
interface Unsaved {
  text: string;
  change: string;
  failure: string;
}

/** An editor's draft: what was typed, and the version it started from. */
interface Draft {
  text: string;
  from: number;
}

/** A save tried: the change that names it, its text and the version it started from. */
interface Tried {
  change: string;
  text: string;
  after: number;
}

/** The draft an editor opens with: what was handed over, typed over no version. */
const draftOf = (unsaved: Unsaved | undefined): Draft | undefined =>
  unsaved === undefined ? undefined : { text: unsaved.text, from: 0 };

/** The save an editor opens having tried: the one handed over, under its change. */
const triedOf = (unsaved: Unsaved | undefined): Tried | undefined =>
  unsaved === undefined
    ? undefined
    : { change: unsaved.change, text: unsaved.text, after: 0 };

/** The field's label, unless the card's title says it, and its sentence, if any. */
const Words = ({
  label,
  labelHidden,
  description,
}: {
  label: string;
  labelHidden: boolean | undefined;
  description: string | undefined;
}) => (
  <>
    {labelHidden === true ? null : <FieldLabel>{label}</FieldLabel>}
    {description === undefined ? null : (
      <FieldDescription>{description}</FieldDescription>
    )}
  </>
);

export const useInstructionDraft = ({
  file,
  saved,
  onSaved,
  unsaved,
}: {
  file: InstructionFileRef;
  saved: InstructionFileText | null;
  onSaved?: ((session: Session) => Promise<void>) | undefined;
  unsaved?: Unsaved | undefined;
}) => {
  const { t } = useLingui();
  const changedSince = t`Someone saved this file since you started. Put your changes aside to see their version, then make yours again.`;
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  // What they typed, and the version they started from: saved only after
  // that version, so a save never overwrites one they didn't see.
  const [draft, setDraft] = useState(draftOf(unsaved));
  // Why the text handed over wasn't saved, until a save is tried here.
  const [handedFailure, setHandedFailure] = useState(unsaved?.failure);
  // The last save tried, by the change that names it, its text and the
  // version it started from: the same text from the same version again
  // (one whose answer was lost) names the same change, so core saves it
  // once; any other text, a save from another version, or any save after
  // one went through, is a change of its own.
  const [tried, setTried] = useState(triedOf(unsaved));
  const savedText = saved?.text ?? "";
  // A save the page now shows landed (its text, past the version it
  // started from) is done: its change is never sent again.
  const landed =
    tried !== undefined &&
    saved !== null &&
    saved.text === tried.text &&
    saved.version > tried.after;
  const text = draft?.text ?? savedText;
  const unchanged = draft === undefined || draft.text === savedText;
  // Someone saved since they started typing: theirs is shown only once
  // these changes are put aside.
  // A draft that matches what is saved (their own save, its answer lost)
  // is no conflict: they start again from that version.
  const stale = !unchanged && draft.from !== (saved?.version ?? 0);
  // Emptying a file is a save; saving an empty file again isn't.
  const nothing = text.trim() === "" && savedText.trim() === "";
  const save = async (): Promise<void> => {
    if (draft === undefined) {
      return;
    }
    const sent = text.trim() === "" ? "" : text;
    const change =
      tried !== undefined &&
      !landed &&
      tried.text === sent &&
      tried.after === draft.from
        ? tried.change
        : crypto.randomUUID();
    setTried({ change, text: sent, after: draft.from });
    setHandedFailure(undefined);
    await run(async (session) => {
      await changeThenRefresh(
        async () => {
          await session.instructions.save({
            file,
            change,
            text: sent,
            after: draft.from,
          });
          setDraft(undefined);
          setTried(undefined);
          await onSaved?.(session);
        },
        async () => {
          await router.invalidate({ sync: true });
        }
      );
    });
  };
  const setText = (next: string) => {
    setDraft({
      text: next,
      from: unchanged ? (saved?.version ?? 0) : draft.from,
    });
  };
  const feedback = (
    <>
      {stale ? (
        <ErrorText>{changedSince}</ErrorText>
      ) : (
        <ErrorText>{failure ?? handedFailure}</ErrorText>
      )}
      {stale ? (
        <Button
          disabled={busy}
          onClick={() => {
            setDraft(undefined);
            setTried(undefined);
          }}
          size="sm"
          variant="ghost"
        >
          {t`Put my changes aside`}
        </Button>
      ) : null}
    </>
  );
  return {
    text,
    setText,
    feedback,
    busy,
    stale,
    changed: !unchanged && !nothing,
    save,
  };
};

export const InstructionFileEditor = ({
  file,
  saved,
  label,
  labelHidden,
  description,
  onSaved,
  unsaved,
}: {
  file: InstructionFileRef;
  /** The file as it is now; null while it was never written. */
  saved: InstructionFileText | null;
  label: string;
  /** The label names the field for a screen reader only: the card's title already says it. */
  labelHidden?: boolean;
  description?: string;
  /** What else a save asks of core, once it landed and before the page is read again. */
  onSaved?: (session: Session) => Promise<void>;
  /**
   * What was typed and couldn't be saved before this editor opened: its
   * unsaved draft, from no version, its save to be tried again under the
   * same change, and why it failed, shown until the next save.
   */
  unsaved?: Unsaved | undefined;
}) => {
  const { t } = useLingui();
  const { text, setText, feedback, busy, stale, changed, save } =
    useInstructionDraft({ file, saved, onSaved, unsaved });
  return (
    <Field disabled={busy} style={styles.whole}>
      <Words
        description={description}
        label={label}
        labelHidden={labelHidden}
      />
      <Textarea
        aria-label={label}
        onValueChange={setText}
        rows={8}
        value={text}
      />
      {feedback}
      <div {...stylex.props(styles.buttons)}>
        <Button
          disabled={busy || !changed || stale}
          onClick={() => {
            void save();
          }}
          size="sm"
          variant="outline"
        >
          {t`Save`}
        </Button>
      </div>
    </Field>
  );
};
