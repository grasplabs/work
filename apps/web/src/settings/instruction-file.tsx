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
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Icon, SparklesIcon, UndoIcon } from "@grasp-os/ui/lib/icons";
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
//
// An agent's file has Write with AI too (`draftWithAi`): what is typed,
// rough notes as often as not, goes to core's model for small tasks
// (core's agent-instructions-draft.ts) with the agent's name and its
// apps' names, and the draft that comes back takes its place in the
// field, unsaved, for the person to read, change and save as ever. Undo
// puts their own words back in one press, until they type again; a draft
// that failed leaves their words as they were and says why under the
// field.

const styles = stylex.create({
  // One field the card's whole width, its buttons at its end.
  whole: { maxWidth: "none" },
  // Write with AI and Undo at the start, Save at the end, wrapping on a
  // narrow card.
  buttons: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  group: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // Pushes Save to the end when nothing stands at the start.
  end: { marginInlineStart: "auto" },
});

/** What Write with AI is told besides the text: the agent's name and its apps' names. */
export interface DraftWithAi {
  agentName: string;
  apps?: readonly string[];
}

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

/**
 * Write with AI in an editor of `text`, which `put` replaces: its draft
 * asked of core, whether one stands, the person's words to put back on
 * Undo until they type again, and why a draft failed.
 */
const useWriteWithAi = (
  ai: DraftWithAi | undefined,
  text: string,
  put: (next: string) => void
) => {
  const { busy, failure, run } = useCoreAction();
  const [previous, setPrevious] = useState<string>();
  const [drafted, setDrafted] = useState(false);
  const apps = ai?.apps ?? [];
  const write = (): void => {
    if (ai === undefined) {
      return;
    }
    const notes = text;
    void run(async (session) => {
      const written = await session.connections.draftAgentInstructions({
        name: ai.agentName,
        input: notes,
        ...(apps.length === 0 ? {} : { apps: [...apps] }),
      });
      put(written.instructions);
      setPrevious(notes);
      setDrafted(true);
    });
  };
  return {
    offered: ai !== undefined,
    busy,
    failure,
    drafted,
    empty: text.trim() === "",
    handleWrite: write,
    handleUndo:
      previous === undefined
        ? undefined
        : () => {
            put(previous);
            setPrevious(undefined);
            setDrafted(false);
          },
    /** They typed: their words before the draft are theirs to put back no more. */
    typed: (): void => {
      setPrevious(undefined);
    },
    /** Saved: what stands is theirs now. */
    kept: (): void => {
      setPrevious(undefined);
      setDrafted(false);
    },
  };
};

/** Write with AI, or Improve with AI after a draft, and Undo beside it while the person's words can be put back. */
const AiButtons = ({
  writer,
  held,
}: {
  writer: ReturnType<typeof useWriteWithAi>;
  /** Whether a draft can't be asked for now: a save under way, or a conflict. */
  held: boolean;
}) => {
  const { t } = useLingui();
  if (!writer.offered) {
    return null;
  }
  if (writer.busy) {
    return (
      <div {...stylex.props(styles.group)}>
        <Shimmer>{t`Writing instructions…`}</Shimmer>
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.group)}>
      <Button
        disabled={held || writer.empty}
        onClick={writer.handleWrite}
        size="sm"
        variant="outline"
      >
        <Icon icon={SparklesIcon} />
        {writer.drafted ? t`Improve with AI` : t`Write with AI`}
      </Button>
      {writer.handleUndo === undefined ? null : (
        <Button onClick={writer.handleUndo} size="sm" variant="ghost">
          <Icon icon={UndoIcon} />
          {t`Undo`}
        </Button>
      )}
    </div>
  );
};

/** The editor's buttons: Write with AI at the start, Put my changes aside and Save at the end. */
const Actions = ({
  writer,
  busy,
  stale,
  saveable,
  onPutAside,
  onSave,
}: {
  writer: ReturnType<typeof useWriteWithAi>;
  /** A save under way. */
  busy: boolean;
  /** Someone saved since they started: only putting their changes aside goes on. */
  stale: boolean;
  /** Whether there is a change to save. */
  saveable: boolean;
  onPutAside: () => void;
  onSave: () => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.buttons)}>
      <AiButtons held={busy || stale} writer={writer} />
      <div {...stylex.props(styles.group, styles.end)}>
        {stale ? (
          <Button
            disabled={busy}
            onClick={onPutAside}
            size="sm"
            variant="ghost"
          >
            {t`Put my changes aside`}
          </Button>
        ) : null}
        <Button
          disabled={busy || writer.busy || stale || !saveable}
          onClick={onSave}
          size="sm"
          variant="outline"
        >
          {t`Save`}
        </Button>
      </div>
    </div>
  );
};

export const InstructionFileEditor = ({
  file,
  saved,
  label,
  labelHidden,
  description,
  onSaved,
  unsaved,
  draftWithAi,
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
  /** For an agent's file: Write with AI, told the agent's name and its apps. */
  draftWithAi?: DraftWithAi | undefined;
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
  /** `next` in the field, typed over the version they started from. */
  const put = (next: string): void => {
    setDraft({
      text: next,
      from: unchanged ? (saved?.version ?? 0) : draft.from,
    });
  };
  const writer = useWriteWithAi(draftWithAi, text, put);
  const save = (): void => {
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
    void run(async (session) => {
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
          writer.kept();
          await onSaved?.(session);
        },
        async () => {
          await router.invalidate({ sync: true });
        }
      );
    });
  };
  return (
    <Field disabled={busy} style={styles.whole}>
      <Words
        description={description}
        label={label}
        labelHidden={labelHidden}
      />
      <Textarea
        aria-label={label}
        onValueChange={(next) => {
          put(next);
          writer.typed();
        }}
        readOnly={writer.busy}
        rows={8}
        value={text}
      />
      {stale ? (
        <ErrorText>{changedSince}</ErrorText>
      ) : (
        <ErrorText>{writer.failure ?? failure ?? handedFailure}</ErrorText>
      )}
      <Actions
        busy={busy}
        onPutAside={() => {
          setDraft(undefined);
          setTried(undefined);
        }}
        onSave={save}
        saveable={!unchanged && !nothing}
        stale={stale}
        writer={writer}
      />
    </Field>
  );
};
