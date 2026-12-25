import type { Request as OwnRequest } from "@grasp-os/shared/teammates";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { SoulHead } from "../souls/soul-head.tsx";
import { useRequestStands } from "./draft-words.ts";
import { look } from "./look-styles.ts";

// Work as rows on the page of a colleague's teammate: its face, what it is
// about and for whom, and how it stands.

const styles = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["3"],
  },
  item: {
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  words: { gap: "0.125rem" },
});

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
            <SoulHead
              look={request}
              mood={request.state === "writing" ? "working" : "watching"}
            />
            <span {...stylex.props(look.stack, look.grow, styles.words)}>
              <span {...stylex.props(look.line, look.small, look.medium)}>
                {subject}
              </span>
              <span {...stylex.props(look.line, look.tiny, look.muted)}>
                {to === null ? name : t`${name}, to ${to}`}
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
