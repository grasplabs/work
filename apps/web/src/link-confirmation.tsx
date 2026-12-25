import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { linkAddress } from "./link-address.ts";
import { useConfirmGate } from "./use-confirm-gate.ts";

// The page's confirmation of a link an App's page asks to open (spec
// 10.7.7, decision 2 on GRA-259), when the person didn't just click in
// the page, or core wants each link confirmed (its App's data isn't
// `ordinary`). Grasp's own dialog, outside
// the frame: it names only the origin core checked, in ASCII, never text
// of the page's, so a look-alike name shows as the punycode it is; when
// core wants it confirmed, the whole URL too, as core parsed it, so the
// person sees what it would carry out. Open counts only as the
// gate says (confirm-gate.ts): never for a click or key on its way.

// The origin and the address in the mono face, each on a line of its own,
// broken at any letter: mono tells rn from m, l from I and 1, 0 from O,
// where the person checks the host. Damsko's Text has no mono face.
const styles = stylex.create({
  origin: {
    display: "block",
    marginBlockStart: space["2"],
    fontFamily: font.mono,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    wordBreak: "break-all",
  },
  address: {
    display: "block",
    marginBlockStart: space["2"],
    fontFamily: font.mono,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    wordBreak: "break-all",
  },
});

/** A link waiting for the person: the ASCII origin it opens. */
export interface PendingLink {
  readonly origin: string;
  /** The whole URL, when core wants the link confirmed. */
  readonly url?: string;
}

/**
 * How long Open stays disabled once the dialog shows, and after every
 * press or key while it is: a click already on its way, which a page
 * could time its request for, never confirms.
 */
const confirmDelayMs = 1000;

/** The person's confirmation of `pending`, in Grasp's own dialog. */
export const LinkConfirmDialog = ({
  pending,
  onConfirm,
  onCancel,
}: {
  pending: PendingLink | undefined;
  /** Called with the link confirmed: only that one opens. */
  onConfirm: (pending: PendingLink) => void;
  /** Called with the link turned down. */
  onCancel: (pending: PendingLink) => void;
}) => {
  const { t } = useLingui();
  const { enabled, press, accepts } = useConfirmGate(pending, confirmDelayMs);
  // Named as the chat's question names a link (link-address.ts): in ASCII,
  // whatever came, the origin of the whole URL when there is one.
  const address =
    pending === undefined
      ? undefined
      : linkAddress(pending.url ?? pending.origin);
  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open && pending !== undefined) {
          onCancel(pending);
        }
      }}
      open={pending !== undefined}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Open a link outside Grasp?`}</AlertDialogTitle>
          {/* The address on lines of its own in the description, the one
              part of an alert dialog that holds more than its title. */}
          <AlertDialogDescription>
            <Trans>
              This page wants to open another site in a new tab. Open it only if
              you expected to go there.
            </Trans>
            <span {...stylex.props(styles.origin)}>{address?.origin}</span>
            {pending?.url === undefined ? null : (
              <span {...stylex.props(styles.address)}>{address?.href}</span>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <Trans>Cancel</Trans>
          </AlertDialogCancel>
          {/* A Button, not the closing action: a click the gate doesn't
              count leaves the dialog open, as it found it. */}
          <Button
            disabled={!enabled}
            onClick={(event) => {
              if (pending !== undefined && accepts(event.detail)) {
                onConfirm(pending);
              }
            }}
            onKeyDown={press}
            onPointerDown={press}
          >
            <Trans context="open a link to another site">Open</Trans>
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
