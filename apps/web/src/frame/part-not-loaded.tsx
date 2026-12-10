import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Snippet } from "@grasp-os/ui/components/snippet";
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import type { AnyRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { notLoadedText } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { shownFailure } from "./page-states.tsx";

// How a part of a page says it didn't load, as #2503's frame says it for
// every part (its `frame/part-failed.tsx`): Damsko's Alert in the danger
// colour with core's sentence, the reference to quote to support as words
// to copy (never a raw ID in the sentence), and Try again. A whole page
// that didn't load is the failed page (page-states.tsx, PageNotLoaded),
// which shows the same of a reason (`shownFailure`); this is for a section
// or a list inside a page that did, so what did load stays.

const styles = stylex.create({
  part: {
    display: "grid",
    justifyItems: "start",
    gap: space["3"],
  },
  reference: { width: "min(100%, 18rem)" },
});

/**
 * Why a part of a page did not load: core's reason, its reference to
 * copy, and Try again, which reads the page again, or what the part reads
 * itself (`onRetry`). Nothing once it has its data. Try again says
 * whether it loaded from what the part shows once the read's answer is
 * drawn, as a section's Try again does (page-states.tsx): a read that
 * came back without its data resolves all the same, and must not say
 * "Loaded" under an alert that says it didn't.
 */
export const PartNotLoaded = ({
  page,
  what,
  onRetry,
}: {
  page: Loaded<unknown>;
  /** What didn't load, as the Alert's title, where the place doesn't say it ("Used by"). */
  what?: string;
  /** Reads it again; the page's own read when left out. */
  onRetry?: () => Promise<void> | void;
}) => {
  const { t, i18n } = useLingui();
  // Read as what it may be: a part shown outside the router (a test) has none.
  const router: AnyRouter | null = useRouter({ warn: false });
  const reason = notLoadedText(page, i18n);
  // Whether this failure still stands, as last drawn.
  const standing = useRef(true);
  useEffect(() => {
    standing.current = page.state !== "ready" && reason !== undefined;
    return () => {
      standing.current = false;
    };
  });
  /** Waits for `started`, then for what it set to be drawn, and fails while the part still didn't load. */
  const answered = async (started: Promise<void>): Promise<void> => {
    await started;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    requestAnimationFrame(() => {
      resolve(true);
    });
    await promise;
    if (standing.current) {
      throw new Error("It still didn't load.");
    }
  };
  const retry =
    onRetry ??
    (async () => {
      await router?.invalidate();
    });
  if (page.state === "ready" || reason === undefined) {
    return null;
  }
  const { sentence, reference } = shownFailure(reason);
  const title =
    what ?? (sentence === undefined ? t`This didn't load` : undefined);
  const canRetry = onRetry !== undefined || router !== null;
  return (
    <div data-slot="part-failed" {...stylex.props(styles.part)}>
      <Alert variant="destructive">
        {title === undefined ? null : <AlertTitle>{title}</AlertTitle>}
        {sentence === undefined ? null : (
          <AlertDescription>{sentence}</AlertDescription>
        )}
      </Alert>
      {reference === undefined ? null : (
        <Snippet
          aria-label={t`Reference for support`}
          size="sm"
          style={styles.reference}
          value={reference}
        />
      )}
      {canRetry ? (
        <Button
          errorText={t`Not loaded`}
          loadingText={t`Trying again…`}
          // A retry that runs at once (a read that reads again on its own) shows no outcome of its own.
          onClick={(): Promise<void> | undefined => {
            const started = retry();
            return started === undefined ? undefined : answered(started);
          }}
          size="sm"
          successText={t`Loaded`}
          variant="outline"
        >
          <Icon icon={RefreshCwIcon} />
          {t`Try again`}
        </Button>
      ) : null}
    </div>
  );
};
