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

import { notLoadedText } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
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
 * itself (`onRetry`). Nothing once it has its data.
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
          onClick={
            onRetry ??
            (async () => {
              await router?.invalidate();
            })
          }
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
