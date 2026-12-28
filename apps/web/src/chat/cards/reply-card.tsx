import type { ChatReply } from "@grasp-os/shared/chat";
import { MailIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { lazy, Suspense, useEffect, useEffectEvent } from "react";

import { ChatNote } from "../note.tsx";
import type { ThreadSoul } from "../thread/soul-line.tsx";

const ReplyDraft = lazy(async () => {
  const { ReplyDraft: Draft } = await import("./reply-draft.tsx");
  return { default: Draft };
});

/** The Soul's own line, and no box yet, while its reply is written: `onWorks` tells it, with what it is `reading` once known. */
const Writes = ({
  onWorks,
  reading,
}: {
  onWorks: (words?: string | null) => void;
  reading: readonly string[] | undefined;
}) => {
  const { t } = useLingui();
  const names = reading?.slice(0, 2).join(", ") ?? "";
  const more = (reading?.length ?? 0) - 2;
  const known =
    more > 0
      ? t`${plural(more, { one: `Reading ${names} and # more`, other: `Reading ${names} and # more` })}`
      : t`Reading ${names}`;
  const words = names === "" ? t`Writing the reply` : known;
  const tell = useEffectEvent(onWorks);
  useEffect(() => {
    tell(words);
    return () => {
      tell(null);
    };
  }, [words]);
  // The line is for the eye alone (chat/thread/soul-line.tsx).
  return <output {...stylex.props(visuallyHidden)}>{words}</output>;
};

/**
 * The reply a Soul wrote to a mail pasted in its chat, under its answer: the
 * draft itself for who checks its drafts, and who does for anyone else.
 */
export const ReplyCard = ({
  reply: { draftId, subject, to },
  asked,
  soul,
  onWorks,
}: {
  reply: ChatReply;
  /** The person asked something since, not answered yet, which may change it. */
  asked: boolean;
  soul: ThreadSoul | undefined;
  /** Given where the person just saw it begin: the line they wait at goes on until the draft is there. */
  onWorks: ((words?: string | null) => void) | undefined;
}) => {
  if (soul === undefined || "stephen" in soul) {
    return null;
  }
  const { ownerName, teammateId } = soul;
  if (draftId === null) {
    return ownerName === null || ownerName === undefined ? null : (
      <ChatNote icon={MailIcon} quiet>
        <Trans>{ownerName} will check it.</Trans>
      </ChatNote>
    );
  }
  const writes =
    onWorks &&
    ((reading?: readonly string[]) => (
      <Writes onWorks={onWorks} reading={reading} />
    ));
  return teammateId === undefined ? null : (
    <Suspense fallback={writes?.()}>
      <ReplyDraft
        asked={asked}
        draftId={draftId}
        soul={{ ...soul, teammateId }}
        subject={subject}
        to={to}
        writes={writes}
      />
    </Suspense>
  );
};
