import type { Card as DraftCard } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

import { copyTextLater } from "../copy.ts";
import type { Session } from "../core.ts";
import { formatList } from "../format.ts";
import { layout, surface } from "../home/home-mail-styles.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useMinute } from "../use-minute.ts";
import { Why } from "../why-tooltip.tsx";
import { addedNumbers } from "./added-numbers.ts";
import { useCopied } from "./draft-words.ts";
import { fileKinds, problemWithFiles, readFiles } from "./files.ts";
import { useKept } from "./kept.ts";
import { look } from "./look-styles.ts";
import type { Look } from "./look.ts";
import { Failed } from "./parts.tsx";
import { ReplyField } from "./reply-field.tsx";
import { Sources } from "./sources.tsx";
import { tellDesks } from "./sync.ts";
import { settledWords, wordsIn } from "./undo-draft.ts";
import type { Words } from "./undo-draft.ts";

// A draft that waits to be checked. What is copied is what is on screen,
// and the person's own words stay theirs: through a refresh that fails, a
// redraft and a walk about Grasp, until they are used or let go of.

const styles = stylex.create({
  notes: { gap: space["1"], paddingBlockEnd: space["3"] },
  rests: { paddingBlockStart: space["3"], paddingBlockEnd: space["1"] },
  foot: { flexWrap: "wrap" },
  aside: { marginInlineStart: "auto" },
  under: { paddingBlockEnd: space["3"] },
  change: { paddingBlockStart: space["3"] },
});

/** Who wrote it, for how it is spoken of. */
export interface Writer {
  name: string;
  look: Look;
  /** Asleep: nothing can be copied or written anew. */
  paused?: boolean;
  /** It may not write to people outside; known to its owner alone. */
  insideOnly?: boolean;
}

export interface Checked {
  card: DraftCard;
  writer: Writer;
  you: string;
  put: (card: DraftCard) => void;
  /** It was finished or dismissed here, or an undo brought it back. */
  onSettled: (card: DraftCard) => void;
}

/** What the person has to know of it before they use it, a line each. */
const useNotes = (card: DraftCard, name: string): string[] => {
  const { t } = useLingui();
  const { missing, noReplyReason, reasons, failure, unmatched, lines } = card;
  const notes: string[] = [];
  if (noReplyReason !== null) {
    notes.push(t`Nobody is waiting for an answer. ${noReplyReason}`);
  }
  const items = formatList(unmatched);
  if (missing !== null) {
    notes.push(t`${name} still needs: ${missing}`);
  } else if (
    reasons.includes("missing") &&
    noReplyReason === null &&
    failure === null &&
    unmatched.length === 0
  ) {
    notes.push(
      t`${name} found nothing in your company about this. Check the facts.`
    );
  }
  if (failure === "writing") {
    notes.push(t`${name} couldn’t write this one.`);
  }
  if (unmatched.length > 0) {
    notes.push(t`No price found for: ${items}`);
  } else if (failure === "prices") {
    notes.push(t`There is no price list to quote from yet.`);
  }
  if (reasons.includes("changed")) {
    notes.push(t`Something changed since this was written. Redraft it first.`);
  }
  if (reasons.includes("file")) {
    notes.push(t`One of the files couldn’t be read.`);
  }
  if (reasons.includes("conflict")) {
    notes.push(t`Two sources disagree. Check which one is right.`);
  }
  if (reasons.includes("availability")) {
    notes.push(
      t`The calendar couldn’t be checked, so there are no times in it.`
    );
  }
  for (const { asked, item, quantity } of lines) {
    notes.push(t`Read “${asked}” as ${item} × ${quantity}`);
  }
  return notes;
};

/** What should be different, asked as Redraft is pressed. */
const Change = ({
  name,
  busy,
  onRedraft,
  onCancel,
}: {
  name: string;
  busy: boolean;
  onRedraft: (instruction: string) => void;
  onCancel: () => void;
}) => {
  const { t } = useLingui();
  const [instruction, setInstruction] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) {
          onRedraft(instruction.trim());
        }
      }}
      {...stylex.props(look.stack, fadeIn)}
    >
      <div {...stylex.props(layout.edge, styles.change)}>
        <Input
          aria-label={t`What should change?`}
          autoComplete="off"
          autoFocus
          maxLength={1000}
          onValueChange={setInstruction}
          placeholder={t`What should change?`}
          readOnly={busy}
          value={instruction}
        />
      </div>
      <div {...stylex.props(layout.foot, styles.foot)}>
        <Button
          disabled={busy}
          focusableWhenDisabled
          size="sm"
          status={busy ? "loading" : "idle"}
          type="submit"
        >
          {instruction.trim() === "" ? (
            <Trans>Write it again</Trans>
          ) : (
            <Trans>Tell {name}</Trans>
          )}
        </Button>
        <Button disabled={busy} onClick={onCancel} size="sm" variant="ghost">
          <Trans>Cancel</Trans>
        </Button>
      </div>
    </form>
  );
};

/** Why it can't be copied although its text is there; undefined when it can. */
const useHeld = (
  { actions, reasons }: DraftCard,
  text: string,
  { name, paused, insideOnly }: Writer
): string | undefined => {
  const { t } = useLingui();
  if (actions.includes("copyDraft")) {
    return text.trim() === "" ? t`There is no text to copy.` : undefined;
  }
  if (paused === true) {
    return t`${name} is paused. Wake ${name} up first.`;
  }
  if (insideOnly === true && reasons.includes("outside")) {
    return t`${name} may not write to people outside the company. Change that in Details.`;
  }
  return t`This can’t be copied now. Open ${name} to see why.`;
};

/** One thing at a time asked of core about a draft, and why it was refused. */
export const useAsk = () => {
  const { busy, failure, run } = useCoreAction();
  const [problem, setProblem] = useState<string>();
  const ask = async <T,>(
    work: (session: Session) => Promise<T>
  ): Promise<T | undefined> => {
    setProblem(undefined);
    return await run(work);
  };
  return { ask, busy, failed: problem ?? failure, say: setProblem };
};

/** What can be done with a draft that is to be checked, and what the person made of it so far. */
const useChecking = ({ card, writer, put, onSettled }: Checked) => {
  const { t } = useLingui();
  const { ask, busy, failed, say } = useAsk();
  const [kept, setKept] = useKept<Words>(wordsIn(card.draftId));
  const [, setAside] = useKept<string>(settledWords(card.draftId));
  /** The words that are on the clipboard. */
  const [copied, setCopied] = useState<string>();
  const { teammateId, generation, draftId, revision, body } = card;
  const key = { teammateId, generation, draftId, revision };
  const own = kept?.revision === revision ? kept.text : undefined;
  const text = own ?? body ?? "";
  const held = useHeld(card, text, writer);
  const onClipboard = copied !== undefined && copied === text;
  const copy = async () => {
    if (held !== undefined || busy) {
      return;
    }
    const asked = ask(
      async (session) =>
        await session.teammates.copyDraft({ ...key, body: text })
    );
    // Nothing said is nothing copied: what was on the clipboard stays, and `failed` says why.
    const wrote = await copyTextLater(
      (async () => {
        const given = await asked;
        if (given === undefined) {
          throw new Error("Not copied.");
        }
        return given;
      })()
    );
    if ((await asked) === undefined) {
      return;
    }
    if (!wrote) {
      say(t`Copying didn’t work. Select the text and copy it yourself.`);
      return;
    }
    setCopied(text);
    if (own !== undefined) {
      setKept({ text: own, revision }, true);
    }
    tellDesks();
  };
  const settle = async (how: "dismissDraft" | "finishDraft") => {
    const settled = await ask(
      async (session) => await session.teammates[how](key)
    );
    if (settled !== undefined) {
      setKept(undefined);
      setAside(own, true);
      put(settled);
      onSettled(settled);
      tellDesks();
    }
  };
  /** Has it written again; what the person wrote is let go of, and still a press away. */
  const redraft = async ({
    instruction,
    files,
  }: {
    instruction?: string;
    files?: readonly File[];
  }): Promise<boolean> => {
    const next = await ask(
      async (session) =>
        await session.teammates.redraft({
          ...key,
          ...(instruction === undefined || instruction === ""
            ? {}
            : { instruction }),
          ...(files === undefined ? {} : { files: await readFiles(files) }),
        })
    );
    if (next === undefined) {
      return false;
    }
    if (own !== undefined) {
      setKept({ text: own, revision }, true);
    }
    put(next);
    tellDesks();
    return true;
  };
  return {
    busy,
    failed,
    say,
    text,
    held,
    onClipboard,
    copy,
    settle,
    redraft,
    write: (next: string) => {
      setKept(next === body ? undefined : { text: next, revision });
    },
    /** Puts back what the person wrote before it was written again. */
    restore:
      kept === undefined || kept.revision === revision || body === null
        ? undefined
        : () => {
            setKept({ text: kept.text, revision });
          },
  };
};
type Doing = ReturnType<typeof useChecking>;

/** What was copied last, by anyone, is what stands in it now. */
const copiedAsItStands = ({ copied, updatedAt }: DraftCard): boolean =>
  copied !== null && copied.at >= updatedAt;

/** What there is to know before the text is read: who copied it, and what it still needs. */
const Notes = ({
  card,
  name,
  you,
  onClipboard,
}: {
  card: DraftCard;
  name: string;
  you: string;
  onClipboard: boolean;
}) => {
  const now = useMinute();
  const copiedBy = useCopied();
  const notes = useNotes(card, name);
  const who = onClipboard
    ? undefined
    : copiedBy(card, you, now, !copiedAsItStands(card));
  return notes.length === 0 && who === undefined ? null : (
    <div {...stylex.props(look.stack, layout.edge, styles.notes)}>
      {who === undefined ? null : (
        <Text as="p" color="muted" size="sm">
          {who}
        </Text>
      )}
      {notes.map((note) => (
        <Text as="p" key={note} size="sm">
          {note}
        </Text>
      ))}
    </div>
  );
};

/** What the text rests on: its sources, and the numbers in it that are the person's own. */
const Rests = ({
  card: { sources, body, block, task },
  name,
  text,
}: {
  card: DraftCard;
  name: string;
  text: string;
}) => {
  const added = addedNumbers(text, [body ?? "", block, task]);
  const numbers = formatList(added);
  return (
    <>
      {sources.length === 0 ? null : (
        <div {...stylex.props(layout.edge, styles.rests)}>
          <Sources sources={sources} />
        </div>
      )}
      {added.length === 0 ? null : (
        <div {...stylex.props(layout.edge, styles.rests)}>
          <Text as="p" color="muted" size="sm">
            {plural(added.length, {
              one: `You added a number ${name} didn’t have: ${numbers}`,
              other: `You added numbers ${name} didn’t have: ${numbers}`,
            })}
          </Text>
        </div>
      )}
    </>
  );
};

/** Adds the price list a quote couldn't be written without. */
const AddPrices = ({ doing: { busy, say, redraft } }: { doing: Doing }) => {
  const { t } = useLingui();
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button
        disabled={busy}
        focusableWhenDisabled
        onClick={() => {
          picker.current?.click();
        }}
        size="sm"
      >
        <Trans>Add a price list</Trans>
      </Button>
      <input
        accept={fileKinds}
        aria-label={t`Price list`}
        hidden
        onChange={({ currentTarget }) => {
          const files = [...(currentTarget.files ?? [])];
          currentTarget.value = "";
          const problem = problemWithFiles(files);
          if (problem !== undefined) {
            say(problem);
          } else if (files.length > 0) {
            void redraft({ files });
          }
        }}
        ref={picker}
        type="file"
      />
    </>
  );
};

/** Says it is done; offered once the text was copied, by anyone, now or before. */
const Finish = ({
  doing: { busy, settle },
  quiet = false,
}: {
  doing: Doing;
  /** It was written again since it was copied. */
  quiet?: boolean;
}) => (
  <Button
    disabled={busy}
    focusableWhenDisabled
    onClick={() => {
      void settle("finishDraft");
    }}
    size="sm"
    variant={quiet ? "ghost" : "default"}
  >
    <Trans>Done</Trans>
  </Button>
);

/** Has it written again: at once where there is nothing to say about it, else asked what should change. */
const Again = ({
  card: { failure, body },
  doing: { busy, redraft },
  onChange,
}: {
  card: DraftCard;
  doing: Doing;
  onChange: () => void;
}) => (
  <Button
    disabled={busy}
    focusableWhenDisabled
    onClick={() => {
      if (failure === "writing" || body === null) {
        void redraft({});
      } else {
        onChange();
      }
    }}
    size="sm"
    variant={failure === "writing" ? "default" : "ghost"}
  >
    {failure === "writing" ? <Trans>Try again</Trans> : <Trans>Redraft</Trans>}
  </Button>
);

const Answers = ({
  card,
  doing,
  onChange,
}: {
  card: DraftCard;
  doing: Doing;
  onChange: () => void;
}) => {
  const { actions, body, copied, failure } = card;
  const { busy, held, onClipboard, copy, settle, restore } = doing;
  const finishes =
    (onClipboard || copied !== null) && actions.includes("finishDraft");
  // What was copied is what stands here now: what is left to say is that it is done.
  const used = onClipboard || copiedAsItStands(card);
  const redrafts = actions.includes("redraft");
  // Only a price list helps there, and adding one has it written again.
  const pricesFirst = failure === "prices" && redrafts;
  return (
    <div {...stylex.props(layout.foot, styles.foot)}>
      {finishes && used ? <Finish doing={doing} /> : null}
      {pricesFirst ? <AddPrices doing={doing} /> : null}
      {body === null ? null : (
        <Why why={held}>
          <Button
            disabled={held !== undefined || busy}
            focusableWhenDisabled
            onClick={() => {
              void copy();
            }}
            size="sm"
            variant={(finishes && used) || pricesFirst ? "outline" : "default"}
          >
            {onClipboard ? <Trans>Copy again</Trans> : <Trans>Copy</Trans>}
          </Button>
        </Why>
      )}
      {finishes && !used ? <Finish doing={doing} quiet /> : null}
      {redrafts && !pricesFirst ? (
        <Again card={card} doing={doing} onChange={onChange} />
      ) : null}
      {restore === undefined ? null : (
        <Button disabled={busy} onClick={restore} size="sm" variant="ghost">
          <Trans>Put my text back</Trans>
        </Button>
      )}
      {actions.includes("dismissDraft") ? (
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={() => {
            void settle("dismissDraft");
          }}
          size="sm"
          style={styles.aside}
          variant="ghost"
        >
          <Trans context="a draft nobody will use">Dismiss</Trans>
        </Button>
      ) : null}
    </div>
  );
};

/** A draft to check: what it still needs, its text to write in, and what can be done with it. */
export const Checking = (checked: Checked) => {
  const { card, writer, you } = checked;
  const { t } = useLingui();
  const doing = useChecking(checked);
  const [changing, setChanging] = useState(false);
  const { busy, failed, text, onClipboard } = doing;
  const { name } = writer;
  return (
    <>
      <Notes card={card} name={name} onClipboard={onClipboard} you={you} />
      {card.body === null ? null : (
        <div {...stylex.props(layout.stack, surface.inset)}>
          <div {...stylex.props(surface.block, surface.outgoing)}>
            <ReplyField
              fixed={card.block === "" ? undefined : card.block}
              label={t`The reply`}
              onSend={() => {
                void doing.copy();
              }}
              onWrite={(next) => {
                doing.write(next);
              }}
              readOnly={busy || !card.actions.includes("copyDraft")}
              text={text}
            />
          </div>
        </div>
      )}
      <Rests card={card} name={name} text={text} />
      {changing ? (
        <Change
          busy={busy}
          name={name}
          onCancel={() => {
            setChanging(false);
          }}
          onRedraft={(instruction) => {
            void doing.redraft({ instruction });
          }}
        />
      ) : (
        <Answers
          card={card}
          doing={doing}
          onChange={() => {
            setChanging(true);
          }}
        />
      )}
      <div {...stylex.props(layout.edge)}>
        <output>
          {onClipboard && failed === undefined ? (
            <div {...stylex.props(styles.under)}>
              <Text as="p" color="muted" size="sm">
                <Trans>Copied. Paste it in your mail.</Trans>
              </Text>
            </div>
          ) : null}
        </output>
        {failed === undefined ? null : (
          <div {...stylex.props(styles.under)}>
            <Failed why={failed} />
          </div>
        )}
      </div>
    </>
  );
};
