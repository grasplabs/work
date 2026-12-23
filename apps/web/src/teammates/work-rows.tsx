import type { Request as OwnRequest } from "@grasp-os/shared/teammates";
import { Badge } from "@grasp-os/ui/components/badge";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { useMinute } from "../use-minute.ts";
import { useCopied, useRequestStands, useStands } from "./draft-words.ts";
import type { WaitingDraft } from "./draft-words.ts";
import { look } from "./look-styles.ts";
import { TeammateAvatar } from "./teammate-avatar.tsx";

// Work as rows, wherever it isn't open: the teammate's face, what it is
// about and for whom, and how it stands.

const styles = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["3"],
    textDecorationLine: "none",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  item: {
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  words: { gap: "0.125rem" },
});

/** The drafts that wait on the person, each a press from where it is checked. */
export const WaitingRows = ({
  drafts,
  you,
}: {
  drafts: readonly WaitingDraft[];
  you: string;
}) => {
  const { t } = useLingui();
  const now = useMinute();
  const copied = useCopied();
  const stands = useStands();
  return (
    <ul
      // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
      role="list"
      {...stylex.props(look.list)}
    >
      {drafts.map((draft) => {
        const { teammateId, draftId, name, subject, contact, state } = draft;
        const { words, variant } = stands(draft);
        const who = copied(draft, you, now);
        return (
          <li key={draftId} {...stylex.props(styles.item)}>
            <Link
              search={{ item: teammateId, draft: draftId }}
              to="/teammates"
              {...stylex.props(look.press, look.lights, styles.row, focusRing)}
            >
              <TeammateAvatar
                look={draft}
                mood={state === "writing" ? "working" : "needs_yes"}
              />
              <span {...stylex.props(look.stack, look.grow, styles.words)}>
                <span {...stylex.props(look.line, look.small, look.medium)}>
                  {subject}
                </span>
                <span {...stylex.props(look.line, look.tiny, look.muted)}>
                  {contact === null ? name : t`${name}, to ${contact}`}
                </span>
              </span>
              {who === undefined ? (
                <Badge dot variant={variant}>
                  {words}
                </Badge>
              ) : (
                <span {...stylex.props(look.tiny, look.muted)}>{who}</span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
};

/** What the person asked of teammates, and how each stands. */
export const RequestRows = ({
  requests,
}: {
  requests: readonly OwnRequest[];
}) => {
  const { t } = useLingui();
  const stands = useRequestStands();
  return (
    <ul
      // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
      role="list"
      {...stylex.props(look.list)}
    >
      {requests.map((request) => {
        const { id, name, subject, to } = request;
        return (
          <li key={id} {...stylex.props(styles.item, styles.row)}>
            <TeammateAvatar
              look={request}
              mood={request.state === "writing" ? "working" : "watching"}
            />
            <span {...stylex.props(look.stack, look.grow, styles.words)}>
              <span {...stylex.props(look.line, look.small, look.medium)}>
                {subject}
              </span>
              <span {...stylex.props(look.line, look.tiny, look.muted)}>
                {t`${name}, to ${to}`}
              </span>
            </span>
            <span {...stylex.props(look.tiny, look.muted)}>
              {stands(request)}
            </span>
          </li>
        );
      })}
    </ul>
  );
};
