import type { WaitingVerdict } from "@grasp-os/shared/waiting";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import type { Answer } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { Reason } from "./mail/mail-parts.tsx";

// What every body of something to approve answers with: why it waits, with
// what to read first under Details, then the yes and Decline. Each answer is one
// verdict on core's `waiting.settle`, naming exactly what was shown, so
// only what the person read is what runs.

/** Gives a verdict to core through Home's one call for it. */
export const settleVerdict =
  (verdict: WaitingVerdict) =>
  async (session: Parameters<Parameters<CardAct["settle"]>[0]>[0]) =>
    await session.waiting.settle(verdict);

/** Why something waits for a yes, and all there is to read of it under Details. */
export const ReasonWithDetails = ({
  why,
  children,
}: {
  why: string;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  return (
    <Reason
      onToggle={() => {
        setOpen(!open);
      }}
      open={open}
      opener={t`Details`}
      panel={
        <div {...stylex.props(cardStyles.parts, cardStyles.opened)}>
          {children}
        </div>
      }
      why={why}
    />
  );
};

/** Decline, then the yes, which waits with why while `heldBy` says so. */
export const useYesNo = (
  act: CardAct,
  item: HomeItem,
  {
    yes,
    no,
    yesLabel,
    heldBy,
  }: {
    yes: WaitingVerdict;
    no: WaitingVerdict;
    yesLabel: string;
    heldBy?: string | undefined;
  }
): Answer[] => {
  const { t } = useLingui();
  const { title } = item;
  return [
    {
      label: t`Decline`,
      onPress: () => {
        void act.settle(settleVerdict(no), t`Declined: ${title}`, "declined");
      },
    },
    {
      label: yesLabel,
      primary: true,
      filled: true,
      disabled: heldBy !== undefined,
      describedBy: heldBy,
      onPress: () => {
        void act.settle(settleVerdict(yes), t`Approved: ${title}`, "approved");
      },
    },
  ];
};
