import type {
  DecisionAnswerInput,
  DecisionView,
  DecisionWithheld,
} from "@grasp-os/shared/decisions";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import { font } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { z } from "zod";

import type { Session } from "../core.ts";
import { formatDateTime } from "../format.ts";
import { useConfirmGate } from "../use-confirm-gate.ts";
import { JsonBlock } from "./json-block.tsx";

// The trusted host decision UI's confirmation (spec 10.7.2, GRA-624):
// before a person's answer to a decision is recorded, Grasp itself shows
// them what is asked (the review context, as core pinned it) and the
// answer as core will record it, and only their click here mints the
// one-use confirmation the answer needs. Shown by the decision's page and
// by the page around an App's page, never inside the page's frame: a
// page can ask to answer, but only the person, here, confirms it.

/**
 * Why a decision shows nothing of what it asks, and what it takes
 * (`DecisionView.withheld`): withheld, a rejection alone; or not shown
 * for now, no answer yet. Wherever it can be answered: its own page, the
 * confirmation, Today.
 */
export const WithheldAskNote = ({
  withheld,
}: {
  withheld: DecisionWithheld;
}) => {
  const { t } = useLingui();
  return withheld === "revoked"
    ? t`What this decision asks is withheld, so you can only reject it.`
    : t`What this decision asks can't be shown right now, so it can't be answered yet. Try again in a moment.`;
};

/** A decision and the answer to confirm, as core gave them for review. */
export interface PendingConfirmation {
  decision: DecisionView;
  response: DecisionAnswerInput;
}

/**
 * How long Confirm stays disabled once the dialog opens, and after every
 * press or key while it is: a click already on its way, which a page
 * could time its request for, never confirms (use-confirm-gate.ts).
 */
const confirmDelayMs = 1000;

/**
 * Confirms `pending` on the person's session: mints the one-use
 * confirmation of exactly that answer to exactly that decision as it was
 * reviewed, then answers with it through `answer`, which gets the
 * confirmation and never hands it on.
 */
export const confirmAndAnswer = async (
  session: Session,
  { decision, response }: PendingConfirmation,
  answer: (confirmation: string) => Promise<DecisionView>
): Promise<DecisionView> => {
  const { confirmation } = await session.decisions.confirm(
    decision.id,
    decision.revision,
    response
  );
  return await answer(confirmation);
};

/**
 * Who wrote the answer's payload: the person, on the decision's page, or
 * an App's page, which asked to answer.
 */
export type AnswerSource = "person" | "app";

/** A payload that is a comment and nothing else. */
const commentAlone = z.strictObject({ comment: z.string() });

const styles = stylex.create({
  answer: { fontWeight: font.weightMedium },
  // A comment as the person wrote it, its line breaks kept.
  comment: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});

/**
 * The answer's payload as the person reads it, under what it is called:
 * whose it is, and what it holds. A comment alone, as the decision's page
 * sends it, reads as the person's own; what an App's page sends with its
 * answer is the page's, whatever it looks like, and says so. Nothing
 * without one.
 */
const usePayloadItems = (
  payload: DecisionAnswerInput["payload"] | undefined,
  source: AnswerSource
): KeyValueItem[] => {
  const { t } = useLingui();
  if (payload === undefined || payload === null) {
    return [];
  }
  const alone = commentAlone.safeParse(payload);
  const comment =
    source === "person" && alone.success ? alone.data.comment : undefined;
  let label = t({
    message: "Details",
    context: "what else an answer to a decision says",
  });
  if (source === "app") {
    label = t({
      message: "Sent by the app",
      context: "what an App's page sends with an answer to a decision",
    });
  } else if (comment !== undefined) {
    label = t({
      message: "Comment",
      context: "a comment on an answer to a decision",
    });
  }
  const value: ReactNode =
    comment === undefined ? (
      <JsonBlock value={payload} />
    ) : (
      <span {...stylex.props(styles.comment)}>{comment}</span>
    );
  return [{ id: "payload", label, value }];
};

/**
 * What a decision asks, as the person reviews it: what is asked, what it
 * is about as its run passed it (part of the review context they
 * confirm, so always shown), where from, which run, until when.
 */
const useAskedItems = (decision: DecisionView | undefined): KeyValueItem[] => {
  const { t } = useLingui();
  if (decision === undefined) {
    return [];
  }
  return [
    {
      id: "asked",
      label: t({ message: "Asked", context: "what a decision asks" }),
      value: decision.description,
    },
    ...(decision.input === undefined
      ? []
      : [
          {
            id: "about",
            label: t({
              message: "About",
              context:
                "what a decision is about, as its workflow run passed it",
            }),
            value: <JsonBlock value={decision.input} />,
          },
        ]),
    {
      id: "from",
      label: t({ message: "From", context: "where a decision comes from" }),
      value: decision.workflow,
    },
    {
      id: "run",
      label: t({
        message: "Run",
        context: "the run of a workflow a decision is for",
      }),
      value: decision.run,
      mono: true,
    },
    {
      id: "until",
      label: t({
        message: "Open until",
        context: "until when a decision can be answered",
      }),
      value: formatDateTime(decision.expiresAt),
    },
  ];
};

/** The person's confirmation of `pending`, in Grasp's own dialog. */
export const DecisionConfirmDialog = ({
  pending,
  source,
  onConfirm,
  onCancel,
  afterConfirm,
}: {
  pending: PendingConfirmation | undefined;
  source: AnswerSource;
  /**
   * Where focus goes once Confirm closes it, if not back to what opened it
   * (the kit's): a card whose answer buttons are off while the answer is
   * on its way keeps it on its own heading (decision-card.tsx).
   */
  afterConfirm?: () => HTMLElement | undefined;
  /** Called with the question confirmed: only that one is answered. */
  onConfirm: (pending: PendingConfirmation) => void;
  /** Called with the question cancelled. */
  onCancel: (pending: PendingConfirmation) => void;
}) => {
  const { t } = useLingui();
  const cancelId = useId();
  const { enabled, press, accepts } = useConfirmGate(pending, confirmDelayMs);
  // Whether the question shown last was confirmed: Cancel and Escape
  // aren't. The kit reads where focus goes (`finalFocus`) as the dialog
  // closes and once more on a 0 ms timer after it, so it holds until the
  // next question opens, and is put back as that one shows.
  const confirmed = useRef(false);
  useLayoutEffect(() => {
    if (pending !== undefined) {
      confirmed.current = false;
    }
  }, [pending]);
  const decision = pending?.decision;
  const approved = pending?.response.approved === true;
  const payload = usePayloadItems(pending?.response.payload, source);
  const asked = useAskedItems(decision);
  const yourAnswer: KeyValueItem = {
    id: "answer",
    label: t({
      message: "Your answer",
      context: "the answer a person gives a decision",
    }),
    value: (
      <span {...stylex.props(styles.answer)}>
        {approved
          ? t({ message: "Approve", context: "a workflow's decision" })
          : t({ message: "Reject", context: "a workflow's decision" })}
      </span>
    ),
  };
  // Damsko's Dialog, built as its docs build one: the title and what to
  // check above, then one body that holds the answer and what is asked and
  // alone scrolls, then Cancel and Confirm, always in view however long
  // the comment or the App's description. The answer comes first in it.
  // An alert dialog would start on Cancel by itself, but only its one
  // paragraph of description scrolls, which can't hold the answer and what
  // is asked (findings: damsko-registry-gaps). So focus starts on Cancel,
  // the safe answer, as it does there: never on the body or a copy button.
  // Escape and a press on the shade cancel; only Confirm confirms.
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && pending !== undefined) {
          onCancel(pending);
        }
      }}
      open={pending !== undefined}
    >
      <DialogContent
        finalFocus={() => (confirmed.current ? afterConfirm?.() : undefined)}
        initialFocus={`#${CSS.escape(cancelId)}`}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>
            {approved ? t`Confirm your approval` : t`Confirm your rejection`}
          </DialogTitle>
          <DialogDescription>
            {t`Grasp records this answer only once you confirm it here. Check what is asked and what you answer.`}
            {decision?.withheld === undefined ? null : (
              <>
                {" "}
                <WithheldAskNote withheld={decision.withheld} />
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {decision === undefined || pending === undefined ? null : (
          <DialogBody>
            <KeyValueList
              items={[yourAnswer, ...payload]}
              orientation="horizontal"
            />
            <KeyValueList items={asked} orientation="horizontal" />
          </DialogBody>
        )}
        <DialogFooter>
          <DialogClose id={cancelId}>{t`Cancel`}</DialogClose>
          {/* A Button, not a closing part: a click the gate doesn't count
              leaves the dialog open, as it found it; the page closes it
              once it has the answer confirmed. */}
          <Button
            disabled={!enabled}
            onClick={(event) => {
              if (pending !== undefined && accepts(event.detail)) {
                confirmed.current = true;
                onConfirm(pending);
              }
            }}
            onKeyDown={press}
            onPointerDown={press}
          >
            {t({
              message: "Confirm",
              context: "confirm an answer to a decision",
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
