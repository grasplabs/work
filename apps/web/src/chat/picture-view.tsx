import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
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
  // Its room from the start, so nothing under it moves once it is read.
  thumb: {
    display: "block",
    width: "14rem",
    maxWidth: "100%",
    aspectRatio: "4 / 3",
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    overflow: "hidden",
    backgroundColor: colors.muted,
    cursor: "zoom-in",
  },
  image: {
    display: "block",
    width: "100%",
    height: "100%",
    objectFit: "cover",
  },
  view: {
    position: "fixed",
    inset: 0,
    display: "grid",
    gridTemplateRows: "auto minmax(0, 1fr)",
    boxSizing: "border-box",
    width: "100%",
    height: "100%",
    maxWidth: "none",
    maxHeight: "none",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    outline: "none",
    backgroundColor: ground,
    color: ink,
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
    paddingBlock: space["3"],
    paddingInline: space["4"],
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
    placeItems: "center",
    minHeight: 0,
    paddingInline: space["4"],
    paddingBlockEnd: space["6"],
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
});

/** A sent picture, a tile that opens it large. `src` is undefined while it is read. */
export const PictureTile = ({
  name,
  src,
  onError,
}: {
  name: string;
  src: string | undefined;
  /** Runs when the browser can't show it. */
  onError: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Dialog>
      <DialogTrigger
        aria-label={t`Open ${name}`}
        {...stylex.props(styles.thumb, focusRing)}
      >
        {src === undefined ? null : (
          <img
            alt=""
            onError={onError}
            src={src}
            {...stylex.props(styles.image)}
          />
        )}
      </DialogTrigger>
      <DialogContent {...stylex.props(styles.view)}>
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
          <img alt={name} src={src} {...stylex.props(styles.large)} />
        </div>
      </DialogContent>
    </Dialog>
  );
};
