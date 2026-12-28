import { backdropKinds } from "@grasp-os/shared/backdrop";
import type { BackdropKind } from "@grasp-os/shared/backdrop";
import { toast } from "@grasp-os/ui/components/toast";
import { focusWithin } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

import { BackdropWash } from "../chat/backdrop/backdrop.tsx";
import { showBackdrop } from "../chat/own-backdrop.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { changeFailureText } from "../core/core-dropped-error.ts";
import { useCore } from "../core/use-core.ts";

// Settings › Appearance: what stands behind Chat's start, chosen by sight:
// every background as a small thumbnail, in one row of radios (one tab
// stop, arrows to move). A choice shows at once and is kept on the person's
// account as it is made (`session.setBackdrop`); one core didn't take puts
// the one before it back, and says why.

const styles = stylex.create({
  // Equal parts of the row, so all five are in view at any width.
  row: {
    display: "grid",
    gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
    gap: { default: space["2"], [media.maxSm]: space["1"] },
    minWidth: 0,
  },
  choice: {
    position: "relative",
    display: "grid",
    gap: space["1"],
    minWidth: 0,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    cursor: "pointer",
  },
  // The radio itself, unseen over its thumbnail: it keeps the role, the keys and the press.
  native: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    margin: 0,
    opacity: 0,
    cursor: "pointer",
  },
  thumbnail: {
    position: "relative",
    isolation: "isolate",
    overflow: "hidden",
    height: space["10"],
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: colors.background,
    boxShadow: size.borderStrong,
  },
  thumbnailOn: {
    boxShadow: `0 0 0 ${size.ringWidth} ${colors.foreground}`,
    // Forced colours drop the shadow.
    outlineWidth: size.ringWidth,
    outlineColor: "Highlight",
    outlineStyle: { default: "none", [media.forcedColors]: "solid" },
  },
  name: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    textAlign: "center",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  nameOn: {
    color: colors.foreground,
    fontWeight: font.weightMedium,
  },
});

// Save in click order, even across a return to Settings on the same
// connection. Each save hands the next the last confirmed choice, so
// consecutive failures never put a refused background back on the page.
const saving = new WeakMap<CoreConnection, Promise<BackdropKind>>();

const chooseBackdrop = async (
  core: CoreConnection,
  backdrop: BackdropKind,
  before: BackdropKind
): Promise<void> => {
  showBackdrop(core, backdrop);
  const previous = saving.get(core);
  const save = async (): Promise<BackdropKind> => {
    const confirmed = previous === undefined ? before : await previous;
    try {
      await core.withSession(
        async (session) => {
          await session.setBackdrop(backdrop);
        },
        undefined,
        { repeatable: true }
      );
      return backdrop;
    } catch (error) {
      toast.error(changeFailureText(error));
      return confirmed;
    }
  };
  const sent = save();
  saving.set(core, sent);
  const kept = await sent;
  if (saving.get(core) === sent) {
    saving.delete(core);
    if (kept !== backdrop) {
      showBackdrop(core, kept);
    }
  }
};

/** The person's background for Chat's start, `chosen` now, one of a row of thumbnails. */
export const BackdropChoices = ({ chosen }: { chosen: BackdropKind }) => {
  const { t } = useLingui();
  const core = useCore();
  const group = useId();
  const names: Record<BackdropKind, string> = {
    none: t({ message: "None", context: "no background" }),
    mist: t({ message: "Mist", context: "a chat background" }),
    horizon: t({ message: "Horizon", context: "a chat background" }),
    grid: t({ message: "Grid", context: "a chat background" }),
    dither: t({ message: "Dither", context: "a chat background" }),
  };
  return (
    <div
      aria-label={t`Background`}
      role="radiogroup"
      {...stylex.props(styles.row)}
    >
      {backdropKinds.map((backdrop) => {
        const on = backdrop === chosen;
        return (
          <label key={backdrop} {...stylex.props(styles.choice, focusWithin)}>
            <input
              checked={on}
              name={group}
              onChange={() => {
                void chooseBackdrop(core, backdrop, chosen);
              }}
              type="radio"
              value={backdrop}
              {...stylex.props(styles.native)}
            />
            <span
              aria-hidden="true"
              {...stylex.props(styles.thumbnail, on && styles.thumbnailOn)}
            >
              <BackdropWash backdrop={backdrop} small />
            </span>
            <span {...stylex.props(styles.name, on && styles.nameOn)}>
              {names[backdrop]}
            </span>
          </label>
        );
      })}
    </div>
  );
};
