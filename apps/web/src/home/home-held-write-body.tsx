import { visitedHosts } from "@grasp-os/shared/connect";
import type { HeldWriteItem } from "@grasp-os/shared/waiting";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Text } from "@grasp-os/ui/components/text";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

import { HeldWriteDetails, useShown } from "../chat/held-writes.tsx";
import { formatDateTime, formatList } from "../format.ts";
import { HomeAnswers } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { Details, useYesNo } from "./home-yes-no.tsx";

/**
 * A held write: confirming it is for what the person was shown, all of
 * it, through the binding it came by. Confirm waits, with why, while part
 * of it is unseen, and for good when the binding can no longer be read.
 */
export const HeldWriteBody = ({
  act,
  item,
  subject,
}: {
  act: CardAct;
  item: HomeItem;
  subject: HeldWriteItem;
}) => {
  const { t } = useLingui();
  const { action } = subject;
  const shown = useShown(action);
  const unreadableId = useId();
  const unseenId = useId();
  const unreadable = action.binding === "unreadable";
  let heldBy: string | undefined;
  if (unreadable) {
    heldBy = unreadableId;
  } else if (shown.unseen) {
    heldBy = unseenId;
  }
  const answers = useYesNo(act, item, {
    yes: {
      kind: "heldWrite",
      id: action.id,
      verdict: "approve",
      inputHash: action.inputHash,
    },
    no: { kind: "heldWrite", id: action.id, verdict: "decline" },
    yesLabel: t`Confirm`,
    heldBy,
  });
  const hosts = formatList(visitedHosts(action.visits ?? []));
  const files = (action.attachments ?? []).map(({ name }) => name);
  const count = files.length;
  const attached = formatList(files);
  const endsAt =
    action.endsAt === undefined ? "" : formatDateTime(action.endsAt);
  return (
    <div {...stylex.props(cardStyles.parts)}>
      {/* What to warn of stands over Details, never folded away. */}
      {action.warning === "privateRead" ? (
        <Alert live="off" variant="warning">
          <AlertDescription>
            {t`This chat read private data: this may send it out`}
          </AlertDescription>
        </Alert>
      ) : null}
      {action.warning === "unknown" ? (
        <Alert live="off" variant="warning">
          <AlertDescription>
            {t`Where this came from couldn't be checked: look at it closely before you confirm it`}
          </AlertDescription>
        </Alert>
      ) : null}
      {unreadable ? (
        <Alert id={unreadableId} live="off" variant="warning">
          <AlertDescription>
            {t`What this came through can no longer be read, so it can't be confirmed. Decline it, and ask for it again.`}
          </AlertDescription>
        </Alert>
      ) : null}
      {action.visits === undefined ? null : (
        <Text size="sm">{t`It would visit ${hosts}.`}</Text>
      )}
      {count === 0 ? null : (
        <Text size="sm">
          {plural(count, {
            one: `It attaches one file: ${attached}.`,
            other: `It attaches # files: ${attached}.`,
          })}
        </Text>
      )}
      {endsAt === "" ? null : (
        <Text
          color="muted"
          size="sm"
        >{t`Declined on its own at ${endsAt}.`}</Text>
      )}
      <Details>
        <HeldWriteDetails action={action} shown={shown} />
      </Details>
      <HomeAnswers
        act={act}
        answers={answers}
        held={
          shown.unseen && !unreadable
            ? {
                id: unseenId,
                text: t`Part of what will be sent is cut short. Open Details and show it all, or exactly what will be sent, to confirm.`,
              }
            : undefined
        }
      />
    </div>
  );
};
