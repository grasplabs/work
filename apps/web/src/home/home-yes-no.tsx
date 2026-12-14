import type { WaitingVerdict } from "@grasp-os/shared/waiting";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import type { Answer } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";

// What every body of something to approve answers with: what to read
// first, folded under Details, then Decline and the yes. Each answer is one
// verdict on core's `waiting.settle`, naming exactly what was shown, so
// only what the person read is what runs.

/** Gives a verdict to core through Home's one call for it. */
export const give =
  (verdict: WaitingVerdict) =>
  async (session: Parameters<Parameters<CardAct["settle"]>[0]>[0]) =>
    await session.waiting.settle(verdict);

/** What to read before answering, folded under Details. */
export const Details = ({ children }: { children: ReactNode }) => {
  const { t } = useLingui();
  return (
    <Collapsible>
      <Text as="span" color="muted" size="sm">
        <CollapsibleTrigger asChild>
          <Link asChild variant="underline">
            <button type="button">{t`Details`}</button>
          </Link>
        </CollapsibleTrigger>
      </Text>
      <CollapsibleContent>
        <div {...stylex.props(cardStyles.parts)}>{children}</div>
      </CollapsibleContent>
    </Collapsible>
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
    yesFilled,
    heldBy,
  }: {
    yes: WaitingVerdict;
    no: WaitingVerdict;
    yesLabel: string;
    yesFilled?: boolean;
    heldBy?: string | undefined;
  }
): Answer[] => {
  const { t } = useLingui();
  const { title } = item;
  return [
    {
      label: t`Decline`,
      onPress: () => {
        void act.settle(give(no), t`Declined: ${title}`, "declined");
      },
    },
    {
      label: yesLabel,
      primary: true,
      ...(yesFilled === true ? { filled: true } : {}),
      disabled: heldBy !== undefined,
      describedBy: heldBy,
      onPress: () => {
        void act.settle(give(yes), t`Approved: ${title}`, "approved");
      },
    },
  ];
};
