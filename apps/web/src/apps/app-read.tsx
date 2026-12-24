import { AlertAction, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";
import type { ReactElement } from "react";

import { PageBanner } from "../frame/page-banner.tsx";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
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

/**
 * What a part of an App's pages shows of a read: a skeleton while it
 * comes, why it didn't, or `children` once it did, over a note while a
 * re-read failed unless its section notes that once for all its reads
 * (`notedAbove`).
 */
export const Read = <T,>({
  part,
  read,
  notedAbove = false,
  children,
}: {
  /** Which part it is, for its note's cause. */
  part: string;
  read: AppRead<T> | undefined;
  notedAbove?: boolean;
  children: (data: T) => ReactElement;
}) => {
  if (read === undefined) {
    return <LoadingLines />;
  }
  if (read.state !== "ready") {
    // The section reads again as the router does (useAppRead): Try again's own.
    return <NotLoadedState heading="h3" page={read} />;
  }
  return (
    <>
      {notedAbove ? null : <RefreshFailed part={part} reads={[read]} />}
      {children(read.data)}
    </>
  );
};
