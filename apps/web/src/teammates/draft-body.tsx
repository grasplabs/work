import type { Card as DraftCard } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Text } from "@grasp-os/ui/components/text";
import { ArchiveIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { copyText } from "../copy.ts";
import { codeText } from "../error-words.ts";
import { CompletionCheckmark } from "../home/completion-checkmark.tsx";
import { layout, prose, surface } from "../home/home-mail-styles.ts";
import { mailTime } from "../home/home-mail-words.ts";
import { useTakesFocus } from "../home/use-takes-focus.ts";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { Checking } from "./checking.tsx";
import type { Checked } from "./checking.tsx";
import { useCopied, useNoText } from "./draft-words.ts";
import { Folded } from "./folded.tsx";
import { useKept } from "./kept.ts";
import { look } from "./look-styles.ts";
import { isLocked, messageIn, wholeOf } from "./message.ts";
import { Failed } from "./parts.tsx";
import { Sources } from "./sources.tsx";
import { tellDesks } from "./sync.ts";
import {
  settledWords,
  undoDraft,
  wordsIn,
  wordsSettled,
} from "./undo-draft.ts";
import type { Words } from "./undo-draft.ts";
import { useAsk } from "./use-ask.ts";
import type { DraftRead } from "./use-draft.ts";

// One draft in whatever state it is, the same in its teammate's
// conversation and on Home: being written, to check, finished, or gone.

const styles = stylex.create({
  writing: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["4"],
  },
  settled: { gap: space["3"], paddingBlock: space["4"] },
  alone: { gap: space["3"], paddingBlock: space["4"] },
  quote: { whiteSpace: "pre-wrap" },
  was: { padding: space["4"], marginBlockEnd: space["2"] },
  rests: { paddingBlockEnd: space["4"] },
  whose: { paddingBlockEnd: space["2"] },
  about: { marginBlockEnd: space["2"] },
});

/** What says no more than that the AI model gives no answer for now. */
const outages: ReadonlySet<string> = new Set([
  "model.failed",
  "model.provider_unavailable",
  "model.rate_limited",
]);

/** In the place where a draft will open, until it is written: that it is being written, or `why` it waits. */
export const Writing = ({
  writer,
  why = "",
  failed,
  children,
}: Pick<Checked, "writer"> & {
  why?: string;
  failed?: string | undefined;
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  const { name } = writer;
  const waits = why !== "";
  return (
    <div {...stylex.props(layout.edge, styles.writing)}>
      <output {...stylex.props(look.stack, look.small, look.grow)}>
        {waits ? why : <Shimmer>{t`${name} is writing…`}</Shimmer>}
        <span {...stylex.props(look.tiny, look.muted)}>
          {waits ? (
            <Trans>{name} writes this as soon as that is resolved.</Trans>
          ) : (
            <Trans>You can leave this page.</Trans>
          )}
        </span>
        <Failed why={failed} />
      </output>
      {children}
    </div>
  );
};

/** A draft that isn't written yet: what it waits for, and that nobody needs it any more. */
const Unwritten = ({
  card,
  onSettled,
  put,
  writer,
}: Pick<Checked, "card" | "onSettled" | "put" | "writer">) => {
  const { t } = useLingui();
  const { ask, busy, failed } = useAsk();
  const { teammateId, generation, draftId, revision, failureCode } = card;
  const why = outages.has(failureCode ?? "")
    ? t`The AI model isn’t answering right now.`
    : codeText(failureCode, "");
  return (
    <Writing failed={failed} why={why} writer={writer}>
      {/* Beside "is writing", over a reply that stands there, it reads as stopping the change, and would put the reply away. */}
      {card.actions.includes("dismissDraft") &&
      (card.body === null || why !== "") ? (
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={async () => {
            const settled = await ask(
              async (session) =>
                await session.teammates.dismissDraft({
                  teammateId,
                  generation,
                  draftId,
                  revision,
                })
            );
            if (settled !== undefined) {
              put(settled);
              onSettled(settled);
              void tellDesks();
            }
          }}
          size="sm"
          variant="ghost"
        >
          {t({ message: "Dismiss", context: "a draft nobody will use" })}
        </Button>
      ) : null}
    </Writing>
  );
};

/** The person's words in a draft that isn't theirs to check any more. */
const Left = ({ why, text }: { why: string; text: string | undefined }) => {
  const { t } = useLingui();
  const [copied, setCopied] = useState(false);
  return (
    <div {...stylex.props(look.stack, layout.edge, styles.alone)}>
      <Text as="p" size="sm">
        {why}
      </Text>
      {text === undefined ? null : (
        <>
          <Text as="p" color="muted" size="sm">
            <Trans>This is what you wrote in it:</Trans>
          </Text>
          <p {...stylex.props(prose.text, styles.quote)}>{text}</p>
          <span>
            <Button
              onClick={async () => {
                setCopied(await copyText(text));
              }}
              size="sm"
              variant="outline"
            >
              {copied ? t`Copied` : t`Copy my text`}
            </Button>
          </span>
        </>
      )}
    </div>
  );
};

/** Words of a draft that is settled, to read; `whose` says who wrote them, where that isn't plain. */
const Said = ({
  label,
  subject,
  text,
  whose,
}: {
  label: string;
  /** What it was about, where that isn't what stands over it. */
  subject?: string | undefined;
  text: string;
  whose?: string;
}) => (
  <>
    {whose === undefined ? null : (
      <div {...stylex.props(layout.edge, styles.whose)}>
        <Text as="p" color="muted" size="sm">
          {whose}
        </Text>
      </div>
    )}
    <section
      aria-label={label}
      {...stylex.props(
        layout.stack,
        surface.inset,
        surface.block,
        surface.outgoing,
        styles.was
      )}
    >
      {subject === undefined ? null : (
        <p {...stylex.props(prose.text, look.medium, styles.about)}>
          {subject}
        </p>
      )}
      <Folded field text={text} />
    </section>
  </>
);

/** Who copied it, or that what went out isn't what stands here: the words it was changed to are gone. */
const useKnown = (card: Checked["card"], you: string): string | undefined => {
  const { t } = useLingui();
  const now = useMinute();
  const copiedBy = useCopied();
  const { body, copied, copiedEdited, delivery, edit } = card;
  // Withheld or removed text has no `edit` here, even where the final wording is saved.
  if (body === null) {
    return copiedBy(card, you, now);
  }
  if (delivery !== undefined) {
    return delivery.state === "sent" &&
      delivery.edited === true &&
      edit === undefined
      ? t`An edited version was sent. Its wording isn’t kept.`
      : copiedBy(card, you, now);
  }
  if (edit !== undefined) {
    return copiedBy(card, you, now);
  }
  if (copied?.edited === true) {
    const copier = copied.by.name;
    return copied.by.userId === you
      ? t`You copied an edited version. The final wording isn’t saved.`
      : t`${copier} copied an edited version. The final wording isn’t saved.`;
  }
  return copiedEdited === true
    ? t`An edited version was copied. Its wording isn’t kept.`
    : copiedBy(card, you, now);
};

/**
 * What it said, to read without opening it again: what was sent from here
 * or copied as it went out, else the person's own words said to be theirs,
 * and the teammate's its own.
 */
const Was = ({
  card,
  name,
  you,
}: {
  card: Checked["card"];
  name: string;
  you: string;
}) => {
  const { t } = useLingui();
  const who = useKnown(card, you);
  const noText = useNoText(card);
  const [settled] = useKept<Words>(settledWords(card));
  // Theirs still where someone else finished it under them.
  const [kept] = useKept<Words>(wordsIn(card));
  const said = messageIn(card);
  const mine = wordsSettled(card, [kept, settled]);
  // What they copied stands here as the reply already.
  const own = mine?.text === said.text ? undefined : mine;
  const { body, copied, copiedEdited, delivery, edit, signature = "" } = card;
  // With what its mailbox put under it.
  const text =
    body === null ? "" : wholeOf({ text: wholeOf(said), fixed: signature });
  // Of what went out from here, only words that were erased aren't what stands here.
  const isTheirs =
    edit === undefined &&
    (delivery === undefined
      ? copied?.edited === true || copiedEdited === true || own !== undefined
      : delivery.edited === true);
  return (
    <>
      {who === undefined ? null : (
        <div {...stylex.props(layout.edge, styles.rests)}>
          <Text as="p" color="muted" size="sm">
            {who}
          </Text>
        </div>
      )}
      {own === undefined ? null : (
        <Said
          label={t`Your text`}
          text={own.text}
          whose={t`This is what you wrote in it:`}
        />
      )}
      {noText === undefined ? null : (
        <div {...stylex.props(layout.edge, styles.rests)}>
          <Text as="p" color="muted" size="sm">
            {noText}
          </Text>
        </div>
      )}
      {text === "" ? null : (
        <Said
          label={t`The reply`}
          text={text}
          subject={
            edit === undefined || edit.subject === card.subject
              ? undefined
              : edit.subject
          }
          whose={isTheirs ? t`This is what ${name} wrote:` : undefined}
        />
      )}
      {card.sources.length === 0 ? null : (
        <div {...stylex.props(layout.edge, styles.rests)}>
          <Sources sources={card.sources} />
        </div>
      )}
    </>
  );
};

/** One that was finished or dismissed: a line that says so, Undo, and what it said. */
const Settled = ({ card, put, onSettled, writer, you, pressed }: Checked) => {
  const { t } = useLingui();
  const now = useMinute();
  const { ask, busy, failed } = useAsk();
  const core = useCore();
  const { settled, delivery } = card;
  // On from the line that said it was on its way.
  const line = useTakesFocus<HTMLOutputElement>(pressed === "sent", {
    left: true,
  });
  const words =
    delivery?.state === "sent"
      ? t`Sent`
      : t({ message: "Dismissed", context: "a draft nobody will use" });
  const when = settled === null ? "" : mailTime(settled.at, now);
  const by = settled?.by;
  const name = by?.name;
  return (
    <>
      <div {...stylex.props(look.row, layout.edge, styles.settled)}>
        {card.state === "done" ? (
          <CompletionCheckmark scale="md" />
        ) : (
          <span {...stylex.props(look.quietIcon)}>
            <Icon icon={ArchiveIcon} />
          </span>
        )}
        <span {...stylex.props(look.stack, look.grow)}>
          <output
            ref={line}
            tabIndex={-1}
            {...stylex.props(look.small, look.medium, layout.landing)}
          >
            {card.state === "done" && delivery === undefined ? t`Done` : words}
          </output>
          {typeof name === "string" ? (
            <span {...stylex.props(look.tiny, look.muted)}>
              {by?.userId === you ? t`You, ${when}` : t`${name}, ${when}`}
            </span>
          ) : null}
          <Failed why={failed} />
        </span>
        {card.actions.includes("undoDraft") ? (
          <Button
            disabled={busy}
            focusableWhenDisabled
            onClick={async () => {
              const back = await ask(
                async (session) => await undoDraft(core, session, card)
              );
              if (back !== undefined) {
                put(back);
                onSettled(back);
              }
            }}
            size="sm"
            variant="outline"
          >
            <Trans>Undo</Trans>
          </Button>
        ) : null}
      </div>
      <Was card={card} name={writer.name} you={you} />
    </>
  );
};

/** A draft's body in any state: being written, to check, or gone. `waiting` stands while it is first read. */
export const DraftBody = ({
  read: { card, gone, failed, put },
  teammateId,
  draftId,
  writer,
  you,
  asked,
  waiting,
  onSettled,
  onAnew,
}: Omit<Checked, "card" | "onPressed" | "pressed" | "put"> & {
  read: DraftRead;
  teammateId: DraftCard["teammateId"];
  draftId: string;
  waiting: ReactNode;
}): ReactNode => {
  const { t } = useLingui();
  const [kept] = useKept<Words>(wordsIn({ teammateId, draftId }));
  const [pressed, setPressed] = useState<Checked["pressed"]>();
  if (gone) {
    return (
      <Left text={kept?.text} why={t`This request is no longer available.`} />
    );
  }
  if (card === undefined) {
    return failed === undefined ? (
      waiting
    ) : (
      <Left text={kept?.text} why={failed} />
    );
  }
  if (card.state === "writing") {
    return (
      <>
        <Unwritten
          card={card}
          onSettled={onSettled}
          put={put}
          writer={writer}
        />
        {/* What it says until the new words are there: gone meanwhile, the page jumped to where they'd come. */}
        {card.body === null ? null : (
          <Was card={card} name={writer.name} you={you} />
        )}
      </>
    );
  }
  const checked = {
    asked,
    card,
    onAnew,
    onPressed: (next: "sent" | "undone") => {
      setPressed(next);
    },
    onSettled,
    pressed,
    put,
    writer,
    you,
  };
  return (
    <>
      {card.state === "review" ? (
        <>
          <Checking {...checked} />
          {isLocked(card) ? (
            <Was card={card} name={writer.name} you={you} />
          ) : null}
        </>
      ) : (
        <Settled {...checked} />
      )}
      {failed === undefined ? null : (
        <div {...stylex.props(layout.edge, styles.rests)}>
          <Text as="p" color="muted" size="sm">
            <Trans>
              Changes by others can’t be seen right now. Trying again.
            </Trans>
          </Text>
        </div>
      )}
    </>
  );
};
