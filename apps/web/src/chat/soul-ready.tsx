import type { Role } from "@grasp-os/shared/roles";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { colors, font, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useMatch } from "@tanstack/react-router";

import { useFrameRead } from "../frame/frame-read.ts";
import { waitingFor } from "../inbox/sidebar-inbox.tsx";
import { isReady } from "../teammates/message.ts";

// Over the box of a chat with a Soul: that something it wrote waits to be
// checked, as the Souls page said on the way here, and the way there.

const styles = stylex.create({
  line: {
    alignSelf: "center",
    paddingBlock: space["1"],
    paddingInline: space["3"],
    borderRadius: radius.full,
    backgroundColor: { default: colors.secondary, ":hover": colors.accent },
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textDecorationLine: "none",
  },
});

const Waiting = ({ item, role }: { item: string; role: Role }) => {
  const { value: feed } = useFrameRead(waitingFor(role));
  const ready = (feed?.items ?? []).flatMap((each) =>
    each.kind === "teammateDraft" &&
    each.draft.teammateId === item &&
    isReady(each.draft)
      ? [each.draft.draftId]
      : []
  );
  const [draft] = ready;
  return draft === undefined ? null : (
    <Link
      search={{ item, draft }}
      to="/teammates"
      {...stylex.props(styles.line, focusRing)}
    >
      {plural(ready.length, {
        one: "# reply is ready for you to check",
        other: "# replies are ready for you to check",
      })}
    </Link>
  );
};

export const SoulReady = ({ soulId }: { soulId: string | undefined }) => {
  const role = useMatch({ from: "/_shell", shouldThrow: false })?.context
    .identity.role;
  return role === undefined || soulId === undefined ? null : (
    <Waiting item={soulId} role={role} />
  );
};
