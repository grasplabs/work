import type { Card, Delivery } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { OutcomeMark } from "../home/home-mail-parts.tsx";
import { layout } from "../home/home-mail-styles.ts";
import { useTakesFocus } from "../home/use-takes-focus.ts";
import { look } from "./look-styles.ts";
import { Failed } from "./parts.tsx";
import { tellDesks } from "./sync.ts";
import { useAsk } from "./use-ask.ts";

// A reply that was approved to be sent, from then until it is known how
// that went. Core alone says where it is and how long it can be taken back
// (`delivery`, `actions`), and the page reads it again until it is over
// (use-draft.ts): it keeps no time of its own, and never sends anything
// again by itself.

const styles = stylex.create({
  line: {
    flexWrap: "wrap",
    gap: space["3"],
    paddingBlockStart: space["1"],
    paddingBlockEnd: space["3"],
  },
  // As wide as its longest word at least, so on a phone the button goes under it before the address breaks.
  way: { flexGrow: 1, flexBasis: "min-content", gap: space["3"] },
  words: { overflowWrap: "break-word" },
  answers: { flexWrap: "wrap", paddingBlockEnd: space["4"] },
});

/** What is known of it, in a line, and what a screen reader hears after it. */
const useWay = (
  card: Card,
  delivery: Delivery
): { words: string; after?: string } => {
  const { t } = useLingui();
  if (delivery.state === "queued") {
    const to = card.to ?? "";
    // Both are core's own, so a clock that is wrong here changes nothing.
    const seconds = Math.round(
      (Date.parse(delivery.sendAt) - Date.parse(card.updatedAt)) / 1000
    );
    return {
      words: t`Sending to ${to}`,
      after: plural(seconds, {
        one: "It goes out in # second. You can undo it.",
        other: "It goes out in # seconds. You can undo it.",
      }),
    };
  }
  return delivery.state === "sending"
    ? { words: t`Sending…` }
    : { words: t`This may have been sent.` };
};

/** Who approved it, where that was someone else; of one that may have gone out, who can look. */
const useWho = (
  { approvedBy }: Card,
  { state }: Delivery,
  you: string
): string | undefined => {
  const { t } = useLingui();
  const mine = approvedBy?.userId === you;
  const name = approvedBy?.name;
  if (state === "unknown") {
    if (mine) {
      return t`Look for it in your sent mail.`;
    }
    // Whoever approved it left, and their sent mail with them.
    return name === undefined
      ? t`Ask the person it went to whether it arrived.`
      : t`${name} approved it. Ask them to look in their sent mail.`;
  }
  return mine || name === undefined ? undefined : t`Approved by ${name}`;
};

export const Going = ({
  card,
  delivery,
  you,
  soul,
  pressed,
  put,
  onSettled,
}: {
  card: Card;
  delivery: Delivery;
  you: string;
  /** What the Soul that wrote it is called. */
  soul: string;
  /** Sent from here just now: focus goes on from the button, which is gone. */
  pressed: boolean;
  put: (card: Card) => void;
  onSettled: (card: Card) => void;
}) => {
  const { t } = useLingui();
  const { ask, busy, failed, taken } = useAsk();
  const line = useTakesFocus<HTMLOutputElement>(pressed, { left: true });
  const { words, after } = useWay(card, delivery);
  const who = useWho(card, delivery, you);
  const { teammateId, generation, draftId, revision, actions } = card;
  const key = { teammateId, generation, draftId, revision };
  const done = (next: Card | undefined) => {
    if (next !== undefined) {
      put(next);
      if (next.state === "done") {
        onSettled(next);
      }
    }
    // Refused, it is somewhere else by now: that is read.
    void tellDesks();
  };
  const undo = async () => {
    if (taken()) {
      return;
    }
    done(
      await ask(async (session) => await session.teammates.undoSend(key), {
        "teammate.conflict": t`It’s too late to undo this.`,
      })
    );
  };
  const resolve = async (outcome: "not_sent" | "sent") => {
    if (taken()) {
      return;
    }
    done(
      await ask(
        async (session) =>
          await session.teammates.resolveSend({ ...key, outcome }),
        {
          "teammate.send_unknown": t`Grasp can’t rule out that it was sent, so it won’t send it again. If it isn’t in your sent mail, send it from there.`,
        }
      )
    );
  };
  return (
    <>
      <div {...stylex.props(look.row, layout.edge, styles.line)}>
        <span {...stylex.props(look.row, styles.way)}>
          <OutcomeMark
            mark={delivery.state === "unknown" ? "neutral" : "sending"}
          />
          <span {...stylex.props(look.stack)}>
            <output
              ref={line}
              tabIndex={-1}
              {...stylex.props(
                look.small,
                look.medium,
                layout.landing,
                styles.words
              )}
            >
              {words}
              {after === undefined ? null : (
                <span {...stylex.props(visuallyHidden)}>{` ${after}`}</span>
              )}
            </output>
            {who === undefined ? null : (
              <span {...stylex.props(look.tiny, look.muted)}>{who}</span>
            )}
            <Failed why={failed} />
          </span>
        </span>
        {actions.includes("undoSend") ? (
          <Button
            disabled={busy}
            focusableWhenDisabled
            onClick={() => {
              void undo();
            }}
            size="sm"
            variant="outline"
          >
            <Trans>Undo</Trans>
          </Button>
        ) : null}
      </div>
      {delivery.state === "unknown" ? (
        <div {...stylex.props(look.row, layout.edge, styles.answers)}>
          {actions.includes("resolveSend") ? (
            <>
              <Button
                disabled={busy}
                focusableWhenDisabled
                onClick={() => {
                  void resolve("sent");
                }}
                size="sm"
                variant="outline"
              >
                <Trans>It was sent</Trans>
              </Button>
              <Button
                disabled={busy}
                focusableWhenDisabled
                onClick={() => {
                  void resolve("not_sent");
                }}
                size="sm"
                variant="outline"
              >
                <Trans>It wasn’t</Trans>
              </Button>
            </>
          ) : (
            <span {...stylex.props(look.small, look.muted)}>
              <Trans>Only {soul}’s owner can say whether it was.</Trans>
            </span>
          )}
        </div>
      ) : null}
    </>
  );
};
