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
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { useCoreAction } from "../use-core-action.ts";
import { look } from "./look-styles.ts";
import type { Leads } from "./quiet-rows.tsx";
import { tellDesks } from "./sync.ts";

// "Get": the person's own copy of a Soul a colleague shared, made by core
// from what its owner shared of it, and nothing of the work it did.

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

/** The same, for what is on another page. */
export const WhiteLink = ({
  to,
  quiet = false,
  children,
}: {
  to: Leads;
  quiet?: boolean;
  children: ReactNode;
}) => (
  <Link
    {...to}
    {...stylex.props(
      look.press,
      look.gives,
      styles.white,
      quiet && styles.quiet,
      tapTargetAfter
    )}
  >
    <span {...stylex.props(look.line)}>{children}</span>
  </Link>
);

export const GetSoul = ({
  blueprint,
  name,
  place,
}: {
  blueprint: BlueprintId;
  name: string;
  /** Where it stands: on the Soul's own page it says whom. */
  place: "card" | "page" | "row";
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const { busy, run } = useCoreAction();
  // One key however often it is pressed, so a press made again after a dropped connection makes no second one.
  // oxlint-disable-next-line react/hook-use-state -- made once, never set
  const [key] = useState(() => crypto.randomUUID());
  const label = t`Get ${name}`;
  const get = async () => {
    const got = await run(
      async (session) =>
        await session.teammates.blueprints.create({ blueprint, key }),
      (reason) => {
        toast.error(reason);
      },
      { repeatable: true }
    );
    if (got !== undefined) {
      await navigate({ to: "/teammates", search: { item: got.teammateId } });
    }
    // Refused too: what its owner shares may be something else by now.
    void tellDesks();
  };
  const press = () => {
    void get();
  };
  const words =
    place === "page"
      ? label
      : t({ message: "Get", context: "get your own copy of a Soul" });
  return place === "row" ? (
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
