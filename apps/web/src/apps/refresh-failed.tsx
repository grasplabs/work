import { AlertAction, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";

import { PageBanner } from "../frame/page-banner.tsx";
import type { AppRead } from "./use-app-read.ts";

/**
 * That a part of an App's pages shows what was read before, a latest
 * re-read of one of its `reads` having failed, and a way to read every
 * failed one again. Nothing while none failed.
 */
export const RefreshFailed = ({
  part,
  reads,
}: {
  /** Which part it is about, for its banner's cause. */
  part: string;
  reads: readonly (Pick<AppRead<unknown>, "refresh"> | undefined)[];
}) => {
  const { t } = useLingui();
  const failed = reads.flatMap((read) => read?.refresh ?? []);
  return (
    <PageBanner
      cause={`app-refresh-failed:${part}`}
      shows={failed.length > 0}
      variant="warning"
    >
      <AlertTitle>{t`Couldn't refresh. This may be out of date.`}</AlertTitle>
      <AlertAction>
        <Button
          onClick={() => {
            for (const { retry } of failed) {
              retry();
            }
          }}
          size="xs"
          variant="outline"
        >
          {t`Try again`}
        </Button>
      </AlertAction>
    </PageBanner>
  );
};
