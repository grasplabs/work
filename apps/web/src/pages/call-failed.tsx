import { Alert, AlertAction, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

import type { CallCause, CallTrouble } from "./call-health.ts";
import { FixButton } from "./fix-button.tsx";
import type { OfferedFix } from "./fix-button.tsx";
import { PreviewFailed } from "./preview-failed.tsx";

// What Grasp says over an App that runs while calls of its server code
// fail (call-health.ts): a card in its place while nothing of it works,
// one line above it once some of it does. Both name the cause and offer
// first what helps with it: the live App where a preview can't go, the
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
  trouble: CallTrouble;
  /** Whether the frame shows a preview of the App's draft, not the live App. */
  preview: boolean;
  /** For who builds the App, in its workspace; none for anyone else. */
  help: FrameHelp | undefined;
  onRetry: () => void;
}

/** A preview is given nothing, whatever its App asks for: that is its limit. */
const causeIn = (cause: CallCause, preview: boolean): CallCause =>
  preview && cause === "unavailable" ? "sandbox" : cause;

/** What helps with `cause`, the one that helps most first; one main button at most. */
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
  const first =
    (cause === "unavailable" ? help.access?.(size) : undefined) ??
    (cause === "sandbox" && help.onOpenLive !== undefined ? (
      <Button
        onClick={() => {
          help.onOpenLive?.();
        }}
        size={size}
        variant={quiet ? "outline" : "default"}
      >
        {t`Open Live`}
      </Button>
    ) : undefined);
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
  trouble,
  preview,
  help,
  onRetry,
  onShowAnyway,
}: CallFailedProps & { onShowAnyway: () => void }) => {
  const { t } = useLingui();
  const cause = causeIn(trouble.cause, preview);
  const said = (): { title: string; sentence: string } => {
    if (cause === "sandbox") {
      return {
        title: t`This preview can't show real data`,
        sentence:
          help?.onOpenLive === undefined
            ? t`Previews can't reach connected apps or company data yet. Ask Grasp to add sample data, or publish the app to use real data.`
            : t`Previews can't reach connected apps or company data yet. Open Live to use real data.`,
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
      actions={<CallActions cause={cause} help={help} onRetry={onRetry} />}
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
  trouble,
  preview,
  help,
  onRetry,
  onClose,
  style,
}: CallFailedProps & { onClose: () => void; style?: LayoutStyle }) => {
  const { t } = useLingui();
  const cause = causeIn(trouble.cause, preview);
  const said = (): string => {
    if (cause === "sandbox") {
      return t`Part of this app needs real data, which previews can't reach yet.`;
    }
    return cause === "unavailable" && help !== undefined
      ? t`Part of this app needs access it doesn't have yet.`
      : t`Part of this app didn't work just now.`;
  };
  return (
    <Alert
      appearance="banner"
      live="polite"
      onClose={onClose}
      style={style}
      variant="warning"
    >
      <AlertTitle>{said()}</AlertTitle>
      <AlertAction>
        <CallActions cause={cause} help={help} onRetry={onRetry} size="xs" />
      </AlertAction>
    </Alert>
  );
};
