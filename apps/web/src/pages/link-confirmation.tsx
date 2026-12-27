import type { LinkDecision } from "@grasp-os/shared/app-links";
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
import { useEffect, useRef, useState } from "react";

import { linkAddress } from "../link-address.ts";
import { confirmGate } from "./confirm-gate.ts";
import type { ConfirmGate } from "./confirm-gate.ts";

// The page's confirmation of each link an App's page asks to open (spec
// 10.7.7). Grasp's own dialog, outside the frame: it names only the origin
// core checked, in ASCII, never text of the page's, so a look-alike name
// shows as the punycode it is, and the whole URL, as core parsed it, so
// the person sees what it would carry out. Open counts only as the gate
// says (confirm-gate.ts): never for a click or key on its way.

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

/**
 * A link waiting for the person: the ASCII origin it opens, and the whole URL.
 */
export type PendingLink = LinkDecision;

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
  const [ready, setReady] = useState<PendingLink>();
  const gate = useRef<{ pending: PendingLink; gate: ConfirmGate } | null>(null);
  useEffect(() => {
    if (pending === undefined) {
      gate.current = null;
      // Nothing to listen for: the dialog is closed.
      return () => {
        gate.current = null;
      };
    }
    const current = confirmGate(performance.now(), confirmDelayMs);
    gate.current = { pending, gate: current };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (): void => {
      clearTimeout(timer);
      timer = setTimeout(
        () => {
          setReady(pending);
        },
        Math.max(0, current.enabledFrom() - performance.now())
      );
    };
    // Every press or key anywhere while Open is disabled starts its delay
    // again; captured first, before the button hears its own.
    const input = (): void => {
      const before = current.enabledFrom();
      current.input(performance.now());
      if (current.enabledFrom() !== before) {
        schedule();
      }
    };
    schedule();
    window.addEventListener("pointerdown", input, { capture: true });
    window.addEventListener("keydown", input, { capture: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", input, { capture: true });
      window.removeEventListener("keydown", input, { capture: true });
    };
  }, [pending]);
  // Named as the chat's question names a link (link-address.ts): in ASCII,
  // whatever came.
  const address = pending === undefined ? undefined : linkAddress(pending.url);
  /** The button's own press began now: only one begun once enabled counts. */
  const press = (): void => {
    gate.current?.gate.press(performance.now());
  };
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
            <span {...stylex.props(styles.address)}>{address?.href}</span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <Trans>Cancel</Trans>
          </AlertDialogCancel>
          {/* A Button, not the closing action: a click the gate doesn't
              count leaves the dialog open, as it found it. */}
          <Button
            disabled={ready !== pending}
            onClick={(event) => {
              const opened = gate.current;
              // A click with no pointer behind it (`detail` 0: a page
              // reader's activate, or a key) counts as a press of its own
              // as it lands, when no press of the button came before it.
              const clickedAt =
                event.detail === 0 ? performance.now() : undefined;
              if (
                pending !== undefined &&
                opened?.pending === pending &&
                opened.gate.accepts(clickedAt)
              ) {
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
