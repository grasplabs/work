import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { focusRing, pictureEdge } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/react/dialog";
import { useRef, useState } from "react";

// A sent picture as itself, which opens over the whole window. It is UI SDK's
// dialog, as Damsko's own, whose panel over a shade it doesn't take: the
// picture is the page while it is open.

// The same in light and dark: near black, where a picture reads best, and
// solid, so nothing of the page behind shows through.
const ground = "oklch(0.1 0 0)";
const ink = "oklch(0.97 0 0)";

const ARRIVING = "@starting-style";
const LEAVING = ":is([data-ending-style])";

const styles = stylex.create({
  // Its room from the start, so nothing under it moves once it is read. Its
  // widths are of the list it stands in (chat-files.tsx), a size container.
  thumb: {
    position: "relative",
    display: "block",
    width: "min(14rem, 100cqi)",
    aspectRatio: "4 / 3",
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    overflow: "hidden",
    backgroundColor: colors.muted,
    cursor: "zoom-in",
  },
  // One of several: three to a row.
  small: {
    width: `min(8rem, (100cqi - 2 * ${space["2"]}) / 3)`,
    aspectRatio: "1",
  },
  image: {
    position: "absolute",
    inset: 0,
    display: "block",
    width: "100%",
    height: "100%",
    objectFit: "cover",
  },
  unseen: { opacity: 0 },
  view: {
    position: "fixed",
    insetInline: 0,
    insetBlockStart: 0,
    display: "grid",
    gridTemplateRows: "auto minmax(0, 1fr)",
    boxSizing: "border-box",
    width: "100%",
    height: "var(--visual-viewport-height, 100dvh)",
    maxWidth: "none",
    maxHeight: "none",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    outline: "none",
    overflow: "hidden",
    backgroundColor: ground,
    color: ink,
    colorScheme: "dark",
    "::backdrop": { backgroundColor: "transparent" },
    opacity: { default: 1, [ARRIVING]: 0, [LEAVING]: 0 },
    transitionProperty: "opacity",
    transitionDuration: { default: motionVars.ui, [LEAVING]: motionVars.leave },
    transitionTimingFunction: duration.ease,
  },
  bar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    paddingBlockStart: `max(${space["3"]}, env(safe-area-inset-top))`,
    paddingBlockEnd: space["3"],
    paddingLeft: `max(${space["4"]}, env(safe-area-inset-left))`,
    paddingRight: `max(${space["4"]}, env(safe-area-inset-right))`,
    [ghostVars.ink]: ink,
    [ghostVars.hover]: "oklch(1 0 0 / 0.12)",
    [ghostVars.active]: "oklch(1 0 0 / 0.18)",
    [ghostVars.ring]: ink,
  },
  name: {
    minWidth: 0,
    margin: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
  },
  stage: {
    position: "relative",
    display: "grid",
    // One place of a known size, which the tallest picture fits in.
    gridTemplate: "minmax(0, 1fr) / minmax(0, 1fr)",
    placeItems: "center",
    minHeight: 0,
    paddingLeft: `max(${space["4"]}, env(safe-area-inset-left))`,
    paddingRight: `max(${space["4"]}, env(safe-area-inset-right))`,
    paddingBlockEnd: `max(${space["6"]}, env(safe-area-inset-bottom))`,
  },
  // The ground round the picture, under it: a press there closes it.
  beside: {
    position: "absolute",
    inset: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    cursor: "zoom-out",
  },
  large: {
    position: "relative",
    display: "block",
    maxWidth: "100%",
    maxHeight: "100%",
    objectFit: "contain",
  },
  problem: {
    position: "relative",
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
});

/** The picture as large as the window takes it, or that it can't be shown. */
const LargePicture = ({
  name,
  src,
}: {
  name: string;
  src: string | undefined;
}) => {
  const { t } = useLingui();
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <p {...stylex.props(styles.problem)}>{t`Can't be shown right now.`}</p>
    );
  }
  return src === undefined ? null : (
    <img
      alt={name}
      onError={() => {
        setFailed(true);
      }}
      src={src}
      {...stylex.props(styles.large)}
    />
  );
};

/**
 * A sent picture, a tile that opens it large: `own` as it was read here, or
 * else core's copy, `kept`, which loads unseen meanwhile. Bare while neither
 * is there.
 */
export const PictureTile = ({
  name,
  own,
  kept,
  small,
  failed,
  onKept,
  onView,
  onError,
}: {
  name: string;
  own: string | undefined;
  kept: string | undefined;
  /** It is one of several. */
  small: boolean;
  /** It can't be shown: the tile goes as it closes. */
  failed: boolean;
  /** Runs once core's copy has loaded. */
  onKept: () => void;
  /** Told that it opens large, and that it has closed again. */
  onView: (open: boolean) => void;
  /** Runs when the browser can't show it. */
  onError: () => void;
}) => {
  const { t } = useLingui();
  const tile = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) {
          onView(true);
        }
      }}
      onOpenChangeComplete={(open) => {
        if (!open) {
          onView(false);
        }
      }}
    >
      <DialogTrigger
        aria-label={t`Open ${name}`}
        ref={tile}
        {...stylex.props(
          styles.thumb,
          small && styles.small,
          pictureEdge,
          focusRing
        )}
      >
        {own === undefined ? null : (
          <img
            alt=""
            onError={onError}
            src={own}
            {...stylex.props(styles.image)}
          />
        )}
        {kept === undefined ? null : (
          <img
            alt=""
            // Core's copy is never cached, so a long chat would load every
            // picture at each opening, the ones in view behind the rest.
            loading="lazy"
            onError={own === undefined ? onError : undefined}
            onLoad={onKept}
            src={kept}
            {...stylex.props(styles.image, own !== undefined && styles.unseen)}
          />
        )}
      </DialogTrigger>
      <DialogContent
        // Back to the tile, or, as that goes, to its place in the list.
        finalFocus={() => (failed ? tile.current?.closest("li") : tile.current)}
        {...stylex.props(styles.view)}
      >
        <div {...stylex.props(styles.bar)}>
          <DialogTitle {...stylex.props(styles.name)}>{name}</DialogTitle>
          <DialogClose
            render={
              <Button aria-label={t`Close`} size="icon" variant="ghost">
                <Icon icon={XIcon} />
              </Button>
            }
          />
        </div>
        <div {...stylex.props(styles.stage)}>
          {/* For a pointer alone: the keyboard has Escape and Close. */}
          <DialogClose
            aria-hidden="true"
            tabIndex={-1}
            {...stylex.props(styles.beside)}
          />
          <LargePicture name={name} src={own ?? kept} />
        </div>
      </DialogContent>
    </Dialog>
  );
};
