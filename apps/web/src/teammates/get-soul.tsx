import type { BlueprintId } from "@grasp-os/shared/ids";
import { Button } from "@grasp-os/ui/components/button";
import { toast } from "@grasp-os/ui/components/toast";
import { tapTargetAfter } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { useChatWith } from "../chat/chat-soul.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { look } from "./look-styles.ts";
import { tellDesks } from "./sync.ts";

// "Get": the person's own copy of a Soul a colleague shared, made by core
// from what its owner shared of it, and nothing of the work it did. It opens
// in its chat.

const styles = stylex.create({
  // Solid white in light and dark alike: what is under it is always a Soul's own colour.
  white: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    boxSizing: "border-box",
    maxWidth: "100%",
    height: 36,
    paddingInline: 17,
    borderWidth: { default: 0, [media.forcedColors]: 1 },
    borderStyle: "solid",
    borderRadius: radius.full,
    backgroundColor: {
      default: "#fff",
      ":hover": { default: null, [media.hover]: "#ececec" },
      ":disabled": "rgb(255 255 255 / 70%)",
    },
    color: "#111",
    fontSize: font.textSm,
    fontWeight: font.weightMedium,
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: size.ringOffset,
  },
  // Beside the first: the Soul's own colours show through it.
  quiet: {
    backgroundColor: {
      default: "rgb(255 255 255 / 14%)",
      ":hover": { default: null, [media.hover]: "rgb(255 255 255 / 24%)" },
    },
    color: "#fff",
  },
});

/** A button on a Soul's own colours; `quiet`, the second one there. */
export const WhiteButton = ({
  label,
  busy = false,
  quiet = false,
  expanded,
  onPress,
  children,
}: {
  label?: string;
  busy?: boolean;
  quiet?: boolean;
  /** Whether what it opens is open. */
  expanded?: boolean;
  onPress: () => void;
  children: ReactNode;
}) => (
  <button
    aria-busy={busy}
    aria-expanded={expanded}
    aria-label={label}
    disabled={busy}
    onClick={onPress}
    type="button"
    {...stylex.props(
      look.press,
      look.gives,
      styles.white,
      quiet && styles.quiet,
      tapTargetAfter
    )}
  >
    <span {...stylex.props(look.line)}>{children}</span>
  </button>
);

export const GetSoul = ({
  blueprint,
  name,
  place,
}: {
  blueprint: BlueprintId;
  name: string;
  /** Where it stands: on the Soul's own page, and in a talk, it says whom. */
  place: "card" | "page" | "row" | "talk";
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { chatWith } = useChatWith();
  const { busy, run } = useCoreAction();
  // One key however often it is pressed, so a press made again after a dropped connection makes no second one.
  // oxlint-disable-next-line react/hook-use-state -- made once, never set
  const [key] = useState(() => crypto.randomUUID());
  const label = t`Get ${name}`;
  const get = async () => {
    const visit = router.latestLocation.state.__TSR_key;
    const got = await run(
      async (session) =>
        await session.teammates.blueprints.create({ blueprint, key }),
      (reason) => {
        toast.error(reason);
      },
      { repeatable: true }
    );
    if (got !== undefined && router.latestLocation.state.__TSR_key === visit) {
      // Nobody talked with it before: a chat of its own, from the start.
      await chatWith(got, { fresh: true });
    }
    // Refused too: what its owner shares may be something else by now.
    void tellDesks();
  };
  const press = () => {
    void get();
  };
  const words =
    place === "page" || place === "talk"
      ? label
      : t({ message: "Get", context: "get your own copy of a Soul" });
  return place === "row" || place === "talk" ? (
    <Button
      aria-label={label}
      disabled={busy}
      onClick={press}
      size="sm"
      status={busy ? "loading" : "idle"}
      variant="secondary"
    >
      {words}
    </Button>
  ) : (
    <WhiteButton busy={busy} label={label} onPress={press}>
      {words}
    </WhiteButton>
  );
};
