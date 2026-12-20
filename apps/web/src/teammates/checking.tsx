import type { Card as DraftCard } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import { ArchiveIcon, Icon } from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { copyTextLater } from "../copy.ts";
import type { Session } from "../core.ts";
import { codeOf } from "../error-words.ts";
import { formatDay, formatList, formatPrice } from "../format.ts";
import { layout, surface } from "../home/home-mail-styles.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { Why } from "../why-tooltip.tsx";
import { addedNumbers } from "./added-numbers.ts";
import { askedFor, beforeOf, useAnew } from "./begun.ts";
import { useCopied } from "./draft-words.ts";
import { fileKinds, problemWithFiles, readFiles } from "./files.ts";
import { keptAs, ofTeammate, useKept } from "./kept.ts";
import { look } from "./look-styles.ts";
import type { Look } from "./look.ts";
import { Failed, PriceColumns } from "./parts.tsx";
import {
  filesNamed,
  hasPrices,
  listsToReplace,
  needsOtherWords,
  priceTrouble,
} from "./price-trouble.ts";
import type { PriceRow, Trouble } from "./price-trouble.ts";
import { ReplyField } from "./reply-field.tsx";
import { Sources } from "./sources.tsx";
import { tellDesks } from "./sync.ts";
import { settledWords, wordsIn } from "./undo-draft.ts";
import type { Words } from "./undo-draft.ts";
import { useJustCopied } from "./use-just-copied.ts";

// A draft that waits to be checked. What is copied is what is on screen,
// and the person's own words stay theirs: through a refresh that fails, a
// redraft and a walk about Grasp, until they are used or let go of.

const styles = stylex.create({
  notes: { gap: space["1"], paddingBlockEnd: space["3"] },
  rests: { paddingBlockStart: space["3"], paddingBlockEnd: space["1"] },
  // What is done with it wraps in its own room, and putting it away keeps the
  // end of the first line; on a phone they are one row that wraps, which that ends.
  foot: {
    alignItems: "flex-start",
    flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
  },
  does: {
    display: { default: "flex", [media.maxSm]: "contents" },
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
  },
  wide: { display: { default: "inline", [media.maxSm]: "none" } },
  narrow: {
    display: { default: "none", [media.maxSm]: "inline-flex" },
    marginInlineStart: "auto",
  },
  under: { paddingBlockEnd: space["3"] },
  // Said where there is no pointer to rest on the button for it.
  touch: {
    display: { default: "none", [media.pointerCoarse]: "block" },
    paddingBlockEnd: space["3"],
  },
  change: { paddingBlockStart: space["3"] },
});

/** Who wrote it, for how it is spoken of. */
export interface Writer {
  name: string;
  look: Look;
  /** Asleep: nothing can be copied or written anew. */
  paused?: boolean;
}

export interface Checked {
  card: DraftCard;
  writer: Writer;
  you: string;
  put: (card: DraftCard) => void;
  /** It was finished or dismissed here, or an undo brought it back. */
  onSettled: (card: DraftCard) => void;
  /** Where the request is written again, when that isn't here: to there. */
  onAnew?: () => void;
}

/** A quote that has none of its prices: its words are all there is to copy. */
const hasNoPrices = ({ failure, block, body }: DraftCard): boolean =>
  failure === "prices" && block === "" && body !== null;

/** Rows of a price list, each with its price: "Oak desk (€450)". */
const pricesOf = (rows: readonly PriceRow[]): string =>
  formatList(
    rows.map(
      ({ item, currency, amount }) =>
        `${item} (${formatPrice(amount, currency)})`
    )
  );

/** Why a quote has no total, a line for each thing that would help. */
const usePriceNotes = (card: DraftCard, name: string): string[] => {
  const { t } = useLingui();
  const trouble = priceTrouble(card);
  if (trouble === undefined) {
    return [];
  }
  const { missing, several, twice, unclear, unnamed, clash, noList } = trouble;
  const notes: string[] = [];
  if (missing.length > 0) {
    const items = formatList(missing);
    notes.push(
      noList
        ? t`No price found for: ${items}`
        : t`No row in the price list fits: ${items}`
    );
  }
  for (const { asked, rows } of several) {
    const items = pricesOf(rows);
    notes.push(
      t`More than one row fits “${asked}”: ${items}. Name the product as the price list does.`
    );
  }
  for (const rows of twice) {
    const items = pricesOf(rows);
    notes.push(
      t`The same product is in your prices more than once: ${items}. Use a list that has it once.`
    );
  }
  if (unclear.length > 0) {
    const items = formatList(unclear);
    notes.push(
      t`It isn’t clear how many to quote: ${items}. Name each product once, with the number right before it.`
    );
  }
  if (unnamed) {
    notes.push(
      t`${name} can’t tell what to quote and how many. Put the number right before each product, such as “12 oak desks”.`
    );
  }
  if (clash.length > 0) {
    const items = pricesOf(clash);
    notes.push(
      t`These prices don’t go together: ${items}. Keep one price for each product, all in one currency.`
    );
  }
  if (trouble.unreadable.length > 0) {
    const files = formatList(trouble.unreadable);
    notes.push(
      t`The prices in ${files} aren’t clear. Check each line, and write an amount such as 1,234 as 1234 or 1,234.00.`
    );
  }
  // Something of the customer's is no reason beside a list that is one.
  if (
    trouble.without.length > 0 &&
    trouble.unreadable.length + missing.length === 0
  ) {
    const files = formatList(trouble.without);
    notes.push(t`No prices could be read from ${files}.`);
  }
  if (missing.length === 0 && noList) {
    notes.push(t`There is no price list to quote from yet.`);
  }
  return notes;
};

/** What the person has to know of it before they use it, a line each. */
const useNotes = (card: DraftCard, name: string): string[] => {
  const { t } = useLingui();
  const { missing, noReplyReason, reasons, failure, unmatched, lines } = card;
  const { timesUntil } = card;
  const priceNotes = usePriceNotes(card, name);
  const notes: string[] = [];
  if (noReplyReason !== null) {
    notes.push(t`Nobody is waiting for an answer. ${noReplyReason}`);
  }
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
  notes.push(...priceNotes);
  if (hasNoPrices(card)) {
    notes.push(t`If you copy it now, there are no prices in it.`);
  }
  if (reasons.includes("changed")) {
    notes.push(t`Something changed since this was written. Redraft it first.`);
  }
  // Of a quote's prices, what is in doubt is said above.
  if (reasons.includes("conflict") && failure !== "prices") {
    notes.push(t`Two sources disagree. Check which one is right.`);
  }
  if (reasons.includes("availability")) {
    notes.push(
      t`The calendar couldn’t be checked, so there are no times in it.`
    );
  }
  // No day after that was looked at, whatever was asked.
  if (timesUntil !== null) {
    const date = formatDay(timesUntil);
    notes.push(t`${name} can suggest times up to ${date}.`);
  }
  for (const { asked, item, quantity } of lines) {
    // Never broken apart at the end of a line.
    const times = `×\u00A0${quantity}`;
    notes.push(t`Read “${asked}” as ${item} ${times}`);
  }
  return notes;
};

/** What should be different, asked as Redraft is pressed. */
const Change = ({
  name,
  busy,
  instruction,
  onWrite,
  onRedraft,
  onCancel,
}: {
  name: string;
  busy: boolean;
  instruction: string;
  onWrite: (instruction: string) => void;
  onRedraft: (instruction: string) => void;
  onCancel: () => void;
}) => {
  const { t } = useLingui();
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
          onValueChange={onWrite}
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
  { actions, reasons, noReplyReason }: DraftCard,
  text: string,
  { name, paused }: Writer
): string | undefined => {
  const { t } = useLingui();
  if (actions.includes("copyDraft")) {
    return text.trim() === "" ? t`There is no text to copy.` : undefined;
  }
  if (paused === true) {
    return t`${name} is paused. Wake ${name} up first.`;
  }
  if (noReplyReason !== null) {
    return t`There is nothing to copy: nobody is waiting for an answer.`;
  }
  // Awake, and still not its to write: the address is outside the company.
  if (!actions.includes("redraft") && reasons.includes("outside")) {
    return t`${name} may not write to people outside the company. Its owner can change that.`;
  }
  return t`This can’t be copied now. Redraft it first.`;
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

/** The name it is kept under that a draft was written again as this person copied it. */
export const changedUnder = ({
  teammateId,
  draftId,
}: Pick<DraftCard, "draftId" | "teammateId">): string =>
  ofTeammate(teammateId, `changed ${draftId}`);

/** What this tab last copied of a draft, by the mark core made of that copy. */
interface Copied extends Pick<DraftCard, "to"> {
  at: string | undefined;
  text: string;
}

/** Someone else copied it last, so a second answer may be on its way. */
const copiedByOther = (
  { copied }: Pick<DraftCard, "copied">,
  you: string
): boolean => copied !== null && copied.by.userId !== you;

/** How long after a button made way for another a press there isn't meant for that one, in milliseconds. */
const slipMs = 800;

/** What can be done with a draft that is to be checked, and what the person made of it so far. */
const useChecking = ({ card, writer, you, put, onSettled }: Checked) => {
  const { t } = useLingui();
  const core = useCore();
  const { ask, busy, failed, say } = useAsk();
  const [kept, setKept] = useKept<Words>(wordsIn(card));
  const [, setAside] = useKept<Words>(settledWords(card));
  const { teammateId, generation, draftId, revision, body, to } = card;
  const [copied, setCopied] = useKept<Copied>(
    ofTeammate(teammateId, `copied ${draftId}`)
  );
  const [, setChanged] = useKept<true>(changedUnder(card));
  const [justCopied, setJustCopied] = useJustCopied(draftId);
  /** There is a copy the person may not know of, and what is done about that is being asked: before they copy it, just as they did, or before they say it is done. */
  const [doubles, setDoubles] = useState<"before" | "done" | "meanwhile">();
  /** When Copy last made way for Done or a question, by the page's own clock. */
  const movedAt = useRef(-Infinity);
  const moved = () => {
    movedAt.current = performance.now();
  };
  /** What should change, while that is asked: none when it isn't. */
  const [asks, setAsks] = useKept<string>(
    ofTeammate(teammateId, `redraft ${draftId}`)
  );
  const key = { teammateId, generation, draftId, revision };
  const own = kept?.revision === revision ? kept.text : undefined;
  const text = own ?? body ?? "";
  const held = useHeld(card, text, writer);
  /** The copy that stands on the screen. */
  const seenCopy = card.copied?.at ?? null;
  // Redone, undone or copied anywhere else since, that mark is another or gone.
  const wasCopied =
    seenCopy !== null && copied?.at === seenCopy && copied.text === text;
  const others = copiedByOther(card, you);
  /** Does `work`; null once it was copied in the meantime, which the person is then asked about, or written again as they copied it. */
  const orAsk = async <T,>(
    session: Session,
    when: NonNullable<typeof doubles>,
    work: () => Promise<T>
  ): Promise<T | null> => {
    try {
      return await work();
    } catch (error) {
      const code = codeOf(error);
      const isChanged =
        when === "meanwhile" &&
        (code === "teammate.conflict" || code === "teammate.changed");
      if (isChanged) {
        setChanged(true, true);
      } else if (code !== "teammate.copied_by_other") {
        throw error;
      }
      put(await session.teammates.draft({ teammateId, generation, draftId }));
      moved();
      setDoubles(isChanged ? undefined : when);
      return null;
    }
  };
  /** `twice`: the person knows that someone else copied it too. */
  const copy = async (twice = false) => {
    if (held !== undefined || busy) {
      return;
    }
    if (others && !twice) {
      moved();
      setDoubles("before");
      return;
    }
    setDoubles(undefined);
    const asked = ask(
      async (session) =>
        await orAsk(
          session,
          "before",
          async () =>
            await session.teammates.copyDraft({ ...key, seenCopy, body: text })
        )
    );
    // Nothing said is nothing copied: what was on the clipboard stays, and `failed` says why.
    const wrote = await copyTextLater(
      (async () => {
        const given = await asked;
        if (!given) {
          throw new TypeError("Not copied.");
        }
        return given.text;
      })()
    );
    const authorized = await asked;
    if (!authorized) {
      return;
    }
    if (!wrote) {
      say(t`Copying didn’t work. Select the text and copy it yourself.`);
      return;
    }
    setJustCopied(true);
    setChanged(undefined);
    // What they wrote meanwhile isn't copied, and stays theirs.
    if (own !== undefined && keptAs(core, wordsIn(card)) === kept) {
      setKept({ text: own, revision, to }, true);
    }
    // Only now is it copied, for everyone who checks it.
    const told = await ask(
      async (session) =>
        await orAsk(
          session,
          "meanwhile",
          async () =>
            await session.teammates.confirmCopy({
              ...key,
              seenCopy: authorized.seenCopy,
              edited: text !== body,
            })
        )
    );
    if (told === null) {
      // Two have it now, or it is written again: what to do comes first.
      setJustCopied(false);
      return;
    }
    if (told === undefined) {
      setJustCopied(false);
      say(
        t`It is copied, but others who check this can’t see that yet. Copy it again in a moment.`
      );
      return;
    }
    moved();
    put(told);
    setCopied({ at: told.copied?.at, text, to }, true);
    void tellDesks();
  };
  const settle = async (how: "dismissDraft" | "finishDraft") => {
    setDoubles(undefined);
    const settled = await ask(async (session) =>
      how === "dismissDraft"
        ? await session.teammates.dismissDraft(key)
        : await orAsk(
            session,
            "done",
            async () =>
              await session.teammates.finishDraft({ ...key, seenCopy })
          )
    );
    if (settled !== undefined && settled !== null) {
      setChanged(undefined);
      setKept(undefined);
      setAside(
        own === undefined ? undefined : { text: own, revision, to },
        true
      );
      put(settled);
      onSettled(settled);
      void tellDesks();
    }
  };
  /** Has it written again; what the person wrote is let go of, and still a press away. */
  const redraft = async ({
    instruction,
    files,
    instead = [],
  }: {
    instruction?: string;
    files?: readonly File[];
    /** Where the files stand, of those with it, that these take the place of. */
    instead?: readonly number[];
  }): Promise<boolean> => {
    const next = await ask(
      async (session) =>
        await session.teammates.redraft({
          ...key,
          ...(instruction === undefined || instruction === ""
            ? {}
            : { instruction }),
          ...(files === undefined
            ? {}
            : { files: await readFiles(files), removeFiles: [...instead] }),
        })
    );
    if (next === undefined) {
      return false;
    }
    if (own !== undefined) {
      setKept({ text: own, revision, to }, true);
    }
    setAsks(undefined);
    put(next);
    void tellDesks();
    return true;
  };
  return {
    busy,
    failed,
    say,
    text,
    held,
    /** What stands here was copied here, now or before. */
    wasCopied,
    /** It was this moment, and is what would be pasted. */
    onClipboard: wasCopied && justCopied,
    /** What was copied last, here or by someone else, isn't what stands here. */
    isBehind:
      card.copied !== null &&
      !wasCopied &&
      (card.copied.edited || text !== body),
    copy,
    /** It was copied, and whether to copy it as well, or to finish it with that, is asked. */
    doubles: others || doubles !== "before" ? doubles : undefined,
    leaveIt: () => {
      setDoubles(undefined);
    },
    settle,
    /** Whether a click is the rest of a double one on the button that stood there; the keyboard's (no `detail`) never is. */
    isSlip: ({ detail }: Pick<MouseEvent, "detail">): boolean =>
      detail > 0 && performance.now() - movedAt.current < slipMs,
    redraft,
    asks,
    /** Asks what should change, kept as it is written. */
    ask: (next: string) => {
      setAsks(next, next.trim() === "");
    },
    unask: () => {
      setAsks(undefined);
    },
    write: (next: string) => {
      setKept(next === body ? undefined : { text: next, revision, to });
    },
    /** Puts back what the person wrote before it was written again. */
    restore:
      kept === undefined || kept.revision === revision || body === null
        ? undefined
        : () => {
            setKept({ text: kept.text, revision, to });
          },
  };
};
type Doing = ReturnType<typeof useChecking>;

/** What stands here now is what was copied last, by whomever, and can be sent as it is: what is left is to say so. */
const isUsed = (
  card: DraftCard,
  { isBehind, held }: Pick<Doing, "held" | "isBehind">
): boolean => {
  const { copied, reasons } = card;
  return (
    copied !== null &&
    !isBehind &&
    held === undefined &&
    !reasons.includes("changed") &&
    !hasNoPrices(card)
  );
};

/** What there is to know before the text is read: who copied it, and what it still needs. */
const Notes = ({
  card,
  name,
  you,
  doing: { wasCopied, onClipboard, isBehind },
}: {
  card: DraftCard;
  name: string;
  you: string;
  doing: Doing;
}) => {
  const { t } = useLingui();
  const now = useMinute();
  const copiedBy = useCopied();
  const notes = useNotes(card, name);
  // What someone else copied is always said: the customer may have it.
  let who = copiedBy(card, you, now);
  if (wasCopied) {
    who = onClipboard ? undefined : t`You copied this earlier.`;
  }
  return notes.length === 0 && who === undefined && !isBehind ? null : (
    <div {...stylex.props(look.stack, layout.edge, styles.notes)}>
      {who === undefined ? null : (
        <Text as="p" color="muted" size="sm">
          {who}
        </Text>
      )}
      {isBehind ? (
        <Text as="p" size="sm">
          {t`This text differs from the last copy.`}
        </Text>
      ) : null}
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

/** Has the same request written again with another price list: in place of the ones that are no use, else beside what it has. */
const AddPrices = ({
  card,
  doing: { busy, say, redraft },
  trouble,
}: {
  card: DraftCard;
  doing: Doing;
  trouble: Trouble;
}) => {
  const { t } = useLingui();
  const picker = useRef<HTMLInputElement>(null);
  const useless = listsToReplace(card, trouble);
  const another = hasPrices(card) ? (
    <Trans>Add another price list</Trans>
  ) : (
    <Trans>Add a price list</Trans>
  );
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
        {useless.length > 0 ? <Trans>Use another price list</Trans> : another}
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
            // A newer one takes the place of its namesake too.
            const namesakes = filesNamed(
              card,
              files.map(({ name }) => name)
            );
            void redraft({
              files,
              instead: [...new Set([...useless, ...namesakes])],
            });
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
  doing: { busy, settle, isBehind, isSlip },
  quiet = false,
}: {
  doing: Doing;
  /** What was copied isn't what stands here. */
  quiet?: boolean;
}) => (
  <Button
    disabled={busy}
    focusableWhenDisabled
    onClick={(event) => {
      if (!isSlip(event)) {
        void settle("finishDraft");
      }
    }}
    size="sm"
    variant={quiet ? "ghost" : "default"}
  >
    {isBehind ? (
      <Trans>Finish with the earlier version</Trans>
    ) : (
      <Trans>Done</Trans>
    )}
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

/** Puts it away unused: in words where there is room for them, by its mark on a phone. */
const Dismiss = ({ doing: { busy, settle } }: { doing: Doing }) => {
  const { t } = useLingui();
  const words = t({ message: "Dismiss", context: "a draft nobody will use" });
  const away = () => {
    void settle("dismissDraft");
  };
  return (
    <>
      <span {...stylex.props(styles.wide)}>
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={away}
          size="sm"
          variant="ghost"
        >
          {words}
        </Button>
      </span>
      <span {...stylex.props(styles.narrow)}>
        <Button
          aria-label={words}
          disabled={busy}
          focusableWhenDisabled
          onClick={away}
          size="icon-sm"
          tooltip={words}
          variant="ghost"
        >
          <Icon icon={ArchiveIcon} />
        </Button>
      </span>
    </>
  );
};

/** What the button that copies says: what it would put on the clipboard. */
const CopyWords = ({
  card,
  again,
}: {
  card: DraftCard;
  /** It was copied here before. */
  again: boolean;
}) => {
  if (hasNoPrices(card)) {
    return <Trans>Copy text only</Trans>;
  }
  return again ? <Trans>Copy again</Trans> : <Trans>Copy</Trans>;
};

/** Asks it again in better words, or without times, in this one's place: what was asked of a draft never changes under it. */
const AskBetter = ({
  card,
  busy,
  onAnew,
  quiet = false,
  children,
}: Pick<Checked, "card" | "onAnew"> & {
  busy: boolean;
  quiet?: boolean;
  children: ReactNode;
}) => {
  const { begin } = useAnew(beforeOf(card));
  return (
    <Button
      disabled={busy}
      focusableWhenDisabled
      onClick={() => {
        begin(askedFor(card));
        onAnew?.();
      }}
      size="sm"
      variant={quiet ? "ghost" : "default"}
    >
      {children}
    </Button>
  );
};

/** What would give a quote its total: other prices, or other words. */
const ForTotal = ({
  card,
  doing,
  onAnew,
  trouble,
}: Pick<Checked, "card" | "onAnew"> & { doing: Doing; trouble: Trouble }) =>
  needsOtherWords(trouble) ? (
    <AskBetter busy={doing.busy} card={card} onAnew={onAnew}>
      <Trans>Change the request</Trans>
    </AskBetter>
  ) : (
    <AddPrices card={card} doing={doing} trouble={trouble} />
  );

/** Asks about a copy the person may not know of, in the place of what can be done with it: before they copy it too, as two have it, or before they say it is done. */
const Twice = ({
  card: { copied },
  doing: { busy, copy, settle, leaveIt, doubles, isSlip },
  you,
}: {
  card: DraftCard;
  doing: Doing;
  you: string;
}) => {
  const { t } = useLingui();
  const name = copied?.by.name ?? "";
  const isOwn = copied?.by.userId === you;
  const ask = {
    before: {
      words: t`${name} copied this already. If you both send it, the customer gets two answers.`,
      go: t`Copy anyway`,
      leave: t`Cancel`,
    },
    meanwhile: isOwn
      ? {
          words: t`You also copied this in another tab. Copy it here again if this is the one you send.`,
          go: t`Copy again`,
          leave: t`Cancel`,
        }
      : {
          words: t`${name} copied this just before you. Tell ${name} who sends it, or the customer gets two answers.`,
          go: t`I’ll send it`,
          leave: t`${name} sends it`,
        },
    done: {
      words: isOwn
        ? t`You copied this again in another tab. Is it done with that copy?`
        : t`${name} copied this since. Is it done with that copy?`,
      go: t`Done`,
      leave: t`Cancel`,
    },
  }[doubles ?? "before"];
  return (
    <div {...stylex.props(look.stack, fadeIn)}>
      <div {...stylex.props(layout.edge, styles.change)}>
        <Text as="p" size="sm">
          {ask.words}
        </Text>
      </div>
      <div {...stylex.props(layout.foot, styles.foot)}>
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={(event) => {
            if (!isSlip(event)) {
              void (doubles === "done" ? settle("finishDraft") : copy(true));
            }
          }}
          size="sm"
          variant="outline"
        >
          {ask.go}
        </Button>
        <Button
          autoFocus
          disabled={busy}
          onClick={leaveIt}
          size="sm"
          variant="ghost"
        >
          {ask.leave}
        </Button>
      </div>
    </div>
  );
};

const Answers = ({
  card,
  doing,
  onAnew,
}: Pick<Checked, "card" | "onAnew"> & { doing: Doing }) => {
  const { actions, body, copied } = card;
  const { busy, held, wasCopied, copy, restore, ask } = doing;
  const finishes = copied !== null && actions.includes("finishDraft");
  const used = isUsed(card, doing);
  const redrafts = actions.includes("redraft");
  const trouble = redrafts ? priceTrouble(card) : undefined;
  // Written again as it was asked, it would be no clearer.
  const pricesFirst = trouble !== undefined;
  return (
    <div {...stylex.props(layout.foot, styles.foot)}>
      <div {...stylex.props(styles.does)}>
        {finishes && used ? <Finish doing={doing} /> : null}
        {trouble === undefined ? null : (
          <ForTotal
            card={card}
            doing={doing}
            onAnew={onAnew}
            trouble={trouble}
          />
        )}
        {body === null ? null : (
          <Why why={held}>
            <Button
              disabled={held !== undefined || busy}
              focusableWhenDisabled
              onClick={() => {
                void copy();
              }}
              size="sm"
              variant={
                (finishes && used) || pricesFirst ? "outline" : "default"
              }
            >
              <CopyWords again={wasCopied} card={card} />
            </Button>
          </Why>
        )}
        {finishes && !used ? <Finish doing={doing} quiet /> : null}
        {redrafts && !pricesFirst ? (
          <Again
            card={card}
            doing={doing}
            onChange={() => {
              ask("");
            }}
          />
        ) : null}
        {redrafts && card.slots.length > 0 ? (
          <AskBetter busy={busy} card={card} onAnew={onAnew} quiet>
            <Trans>Ask without times</Trans>
          </AskBetter>
        ) : null}
        {restore === undefined ? null : (
          <Button disabled={busy} onClick={restore} size="sm" variant="ghost">
            <Trans>Put my text back</Trans>
          </Button>
        )}
      </div>
      {actions.includes("dismissDraft") ? <Dismiss doing={doing} /> : null}
    </div>
  );
};

/** That it was copied just now, and whom it is for. */
const CopiedFor = ({ card }: { card: DraftCard }) => {
  const { to } = card;
  const bare = hasNoPrices(card);
  if (to === null) {
    return bare ? (
      <Trans>Copied without prices.</Trans>
    ) : (
      <Trans>Copied.</Trans>
    );
  }
  return bare ? (
    <Trans>Copied for {to}, without prices.</Trans>
  ) : (
    <Trans>Copied for {to}.</Trans>
  );
};

/** What is said under the actions: that it was copied, why it can't be, or why something was refused. */
const Under = ({ card, doing }: { card: DraftCard; doing: Doing }) => {
  const { failed, held, onClipboard } = doing;
  const trouble = priceTrouble(card);
  const lists =
    trouble !== undefined &&
    (trouble.unreadable.length > 0 || !needsOtherWords(trouble));
  return (
    <div {...stylex.props(layout.edge)}>
      {held === undefined || card.body === null ? null : (
        <span {...stylex.props(styles.touch)}>
          <Text as="span" color="muted" size="sm">
            {held}
          </Text>
        </span>
      )}
      {lists && card.actions.includes("redraft") ? (
        <div {...stylex.props(styles.under)}>
          <PriceColumns />
        </div>
      ) : null}
      <output>
        {onClipboard && failed === undefined ? (
          <div {...stylex.props(styles.under)}>
            <Text as="p" color="muted" size="sm">
              <CopiedFor card={card} />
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
  );
};

/** A draft to check: what it still needs, its text to write in, and what can be done with it. */
export const Checking = (checked: Checked) => {
  const { card, writer, you, onAnew } = checked;
  const { t } = useLingui();
  const doing = useChecking(checked);
  const { busy, text, asks, ask, unask } = doing;
  const { name } = writer;
  return (
    <>
      <Notes card={card} doing={doing} name={name} you={you} />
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
      {doing.doubles === undefined ? null : (
        <Twice card={card} doing={doing} you={you} />
      )}
      {doing.doubles !== undefined || asks !== undefined ? null : (
        <Answers card={card} doing={doing} onAnew={onAnew} />
      )}
      {doing.doubles !== undefined || asks === undefined ? null : (
        <Change
          busy={busy}
          instruction={asks}
          name={name}
          onCancel={unask}
          onRedraft={(next) => {
            void doing.redraft({ instruction: next });
          }}
          onWrite={ask}
        />
      )}
      <Under card={card} doing={doing} />
    </>
  );
};
