import type { Role } from "@grasp-os/shared/roles";
import type { Public as Soul } from "@grasp-os/shared/teammates";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useMatch } from "@tanstack/react-router";
import { useState } from "react";

import { useCore } from "../core/use-core.ts";
import { readNow, useFrameRead } from "../frame/frame-read.ts";
import { waitingFor } from "../home/waiting-feed.tsx";
import { isReady } from "../teammates/message.ts";
import { useReadAgain, writingPace } from "../teammates/sync.ts";

// Over the box of a chat with a Soul: that something it wrote waits to be
// checked, and the way there. A Soul writes from its chat too, so what waits
// is read again once an answer ends, and for as long as it writes on after.
// One with no set work yet may have taken some on in that answer: then the
// Soul is read again with it, wherever it is shown.

const styles = stylex.create({
  line: {
    alignSelf: "center",
    pointerEvents: "auto",
    marginBlockEnd: space["1"],
    paddingBlock: space["1"],
    paddingInline: space["3"],
    borderRadius: radius.full,
    // It floats over the thread (over-log.tsx): nothing shows through.
    backgroundColor: { default: colors.card, ":hover": colors.muted },
    boxShadow: size.borderStrong,
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textDecorationLine: "none",
  },
});

const Waiting = ({
  item,
  role,
  running,
  hasWork,
}: {
  item: string;
  role: Role;
  running: boolean;
  hasWork: boolean;
}) => {
  const core = useCore();
  const read = waitingFor(role);
  const { value: feed } = useFrameRead(read);
  // Only what was answered here is read for: the frame read the rest.
  const [asked, setAsked] = useState(running);
  if (running && !asked) {
    setAsked(true);
  }
  const drafts = (feed?.items ?? []).flatMap((each) =>
    each.kind === "teammateDraft" && each.draft.teammateId === item
      ? [each.draft]
      : []
  );
  useReadAgain(
    async (_signal, tellOthers) => {
      await Promise.all([
        readNow(core, read),
        hasWork ? undefined : tellOthers(),
      ]);
    },
    { everyMs: writingPace(drafts) },
    asked && !running ? "answered" : undefined
  );
  const ready = drafts.filter(isReady).map(({ draftId }) => draftId);
  const [draft] = ready;
  const count = ready.length;
  return draft === undefined ? null : (
    <Link
      search={{ item, draft }}
      to="/souls"
      {...stylex.props(styles.line, focusRing)}
    >
      {plural(count, {
        one: "# reply is ready for you to check",
        other: "# replies are ready for you to check",
      })}
    </Link>
  );
};

export const SoulReady = ({
  soulId,
  soul,
  running,
}: {
  soulId: string | undefined;
  /** The same, once it is read. */
  soul: Pick<Soul, "role"> | undefined;
  /** Whether an answer is being written in the chat. */
  running: boolean;
}) => {
  const role = useMatch({ from: "/_shell", shouldThrow: false })?.context
    .identity.role;
  return role === undefined || soulId === undefined ? null : (
    <Waiting
      hasWork={soul?.role !== ""}
      item={soulId}
      role={role}
      running={running}
    />
  );
};
