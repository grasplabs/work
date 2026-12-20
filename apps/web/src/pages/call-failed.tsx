import { Alert, AlertAction, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

import type { CallCause } from "./call-health.ts";
import { FixButton } from "./fix-button.tsx";
import type { OfferedFix } from "./fix-button.tsx";
import { PreviewFailed } from "./preview-failed.tsx";

// What Grasp says over an App that runs while calls of its server code
// fail (call-health.ts): a card in its place while nothing of it works,
// one line above it once some of it does. Both name the cause and offer
// first what helps with it: the live App for what a draft never does, the
// connection a live App misses, Grasp's help with everything else. Someone
// who only uses the App hears that it doesn't load and may try again:
// never why, and nothing that builds it.

/** What Grasp offers who builds the App, in its workspace. */
export interface FrameHelp {
  fix: OfferedFix;
  /** Opens the live App, where there is one to open. */
  onOpenLive?: (() => void) | undefined;
  /** What gives the live App the access it misses, sized for where it stands. */
  access?: ((size: "default" | "xs") => ReactNode) | undefined;
  /** Told whether the frame says the live App misses access, with `access`. */
  onMissing?: ((missing: boolean) => void) | undefined;
}

interface CallFailedProps {
  /** Why a call failed, as the frame told it. */
  cause: CallCause;
  /** Whether the frame shows a preview of the App's draft, not the live App. */
  preview: boolean;
  /** For who builds the App, in its workspace; none for anyone else. */
  help: FrameHelp | undefined;
  onRetry: () => void;
}

/** A preview is given nothing, whatever its App asks for: that is its limit. */
const causeIn = (cause: CallCause, preview: boolean): CallCause =>
  preview && cause === "unavailable" ? "sandbox" : cause;

/** What a draft never does, and the live App does: nothing is broken to fix. */
const isLimit = (cause: CallCause): boolean =>
  cause === "sandbox" || cause === "change";

/**
 * Whether anything helps with `cause`: trying again never does with what a
 * draft can't do, nor is there anything to fix in what it refused to send.
 */
const helps = (cause: CallCause, help: FrameHelp | undefined): boolean =>
  !isLimit(cause) ||
  help?.onOpenLive !== undefined ||
  (help !== undefined && cause === "sandbox");

/** What helps with `cause` (`helps`), the one that helps most first; one main button at most. */
const CallActions = ({
  cause,
  help,
  onRetry,
  size = "default",
}: {
  cause: CallCause;
  help: FrameHelp | undefined;
  onRetry: () => void;
  size?: "default" | "xs";
}) => {
  const { t } = useLingui();
  const quiet = size === "xs";
  const retry = (main: boolean) => (
    <Button
      onClick={onRetry}
      size={size}
      variant={main && !quiet ? "default" : "outline"}
    >
      {t`Try again`}
    </Button>
  );
  if (help === undefined) {
    return retry(true);
  }
  if (isLimit(cause) && help.onOpenLive !== undefined) {
    return (
      <Button
        onClick={() => {
          help.onOpenLive?.();
        }}
        size={size}
        variant={quiet ? "outline" : "default"}
      >
        {t`Open Live`}
      </Button>
    );
  }
  const first = cause === "unavailable" ? help.access?.(size) : undefined;
  const follows = first !== undefined;
  return (
    <>
      {first}
      <FixButton
        fix={help.fix}
        size={size}
        variant={follows || quiet ? "outline" : "default"}
      />
      {cause === "error" ? retry(false) : null}
    </>
  );
};

/**
 * The card over an App none of whose calls worked: what it can't do, and
 * what helps. The App runs on under it, and shows once a call succeeds, or
 * once the person wants to see it anyway (`onShowAnyway`).
 */
export const CallFailedCard = ({
  cause: told,
  preview,
  help,
  onRetry,
  onShowAnyway,
}: CallFailedProps & { onShowAnyway: () => void }) => {
  const { t } = useLingui();
  const cause = causeIn(told, preview);
  const said = (): { title: string; sentence: string } => {
    if (isLimit(cause)) {
      return {
        title: t`This part only works on Live`,
        sentence:
          help?.onOpenLive === undefined
            ? t`Draft has no made-up data for it.`
            : t`Draft has no made-up data for it. Open Live to see it work.`,
      };
    }
    if (help === undefined && !preview) {
      return {
        title: t`This app couldn't load right now`,
        sentence: t`Someone who builds it can check its settings.`,
      };
    }
    return cause === "unavailable"
      ? {
          title: t`This app needs access first`,
          sentence: t`It can't reach something it needs, such as a connected app or the Brain.`,
        }
      : {
          title: t`This app couldn't load its data`,
          sentence: t`Something in the app failed. Grasp can find out why and fix it.`,
        };
  };
  const { title, sentence } = said();
  return (
    <PreviewFailed
      actions={
        helps(cause, help) ? (
          <CallActions cause={cause} help={help} onRetry={onRetry} />
        ) : undefined
      }
      onShowAnyway={onShowAnyway}
      sentence={sentence}
      title={title}
    />
  );
};

/**
 * One line above an App part of which works: what doesn't, and what helps,
 * until the failed part works or the person closes it (`onClose`).
 */
export const CallFailedStrip = ({
  cause: told,
  preview,
  help,
  onRetry,
  onClose,
  style,
}: CallFailedProps & { onClose: () => void; style?: LayoutStyle }) => {
  const { t } = useLingui();
  const cause = causeIn(told, preview);
  const said = (): string => {
    if (cause === "change") {
      return t`Nothing was sent or changed: it's a draft.`;
    }
    if (cause === "sandbox") {
      return t`Part of this app only works on Live.`;
    }
    return cause === "unavailable" && help !== undefined
      ? t`Part of this app needs access it doesn't have yet.`
      : t`Part of this app didn't work just now.`;
  };
  return (
    <Alert
      appearance="banner"
      // Said at once and each time, where it answers what the person pressed.
      live={cause === "change" ? "assertive" : "polite"}
      onClose={onClose}
      style={style}
      // A draft's limit is how drafts work: no warning, as nothing is broken.
      variant={isLimit(cause) ? "default" : "warning"}
    >
      <AlertTitle>{said()}</AlertTitle>
      {helps(cause, help) ? (
        <AlertAction>
          <CallActions cause={cause} help={help} onRetry={onRetry} size="xs" />
        </AlertAction>
      ) : null}
    </Alert>
  );
};
