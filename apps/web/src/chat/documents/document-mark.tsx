import type { ChatWriting } from "@grasp-os/shared/chat";
import { isChatSheet } from "@grasp-os/shared/chat-task";
import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";
import {
  FileIcon,
  Icon,
  ListChecksIcon,
  MonitorIcon,
  TableIcon,
  UserSparklesIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { isSlides } from "./work-files.ts";

const styles = stylex.create({
  mark: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: space["8"],
    height: space["8"],
    borderRadius: space["2"],
  },
  small: { width: space["5"], height: space["5"], borderRadius: space["1"] },
  text: { backgroundColor: colors.infoSubtle, color: colors.info },
  sheet: { backgroundColor: colors.successSubtle, color: colors.success },
  slides: { backgroundColor: colors.warningSubtle, color: colors.warning },
  unknown: { backgroundColor: colors.muted, color: colors.mutedForeground },
});

/** The mark of `document`, by what it is to read, whatever file it is saved as. */
const markOf = (
  document: ChatDocumentWritten | Exclude<ChatWriting["kind"], "change">
): { icon: IconData; look: stylex.StyleXStyles } => {
  if (document === undefined) {
    return { icon: FileIcon, look: styles.unknown };
  }
  if (document === "plan") {
    return { icon: ListChecksIcon, look: styles.unknown };
  }
  if (document === "soul") {
    return { icon: UserSparklesIcon, look: styles.unknown };
  }
  if (document === "sheet" || isChatSheet(document)) {
    return { icon: TableIcon, look: styles.sheet };
  }
  return isSlides(document)
    ? { icon: MonitorIcon, look: styles.slides }
    : { icon: FileIcon, look: styles.text };
};

/** A document's mark, before its title: on its card, and `small` on its tab. */
export const DocumentMark = ({
  document,
  small = false,
}: {
  /** For one being written, only its kind, and none until that is known. */
  document: ChatDocumentWritten | Exclude<ChatWriting["kind"], "change">;
  small?: boolean;
}) => {
  const { icon, look } = markOf(document);
  return (
    <span
      aria-hidden="true"
      {...stylex.props(styles.mark, small && styles.small, look)}
    >
      <Icon icon={icon} />
    </span>
  );
};
