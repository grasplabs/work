import { Plural, Trans } from "@lingui/react/macro";

import { formatDate } from "../format.ts";
import { minuteMs, useMinute } from "../hooks/use-minute.ts";

// When a workflow's draft was last saved, as the prototype says it beside
// its name (`SavedAgo` in `routes/workflows/$workflowId.tsx`): just now,
// minutes ago within the hour, else the day. It moves on by itself while
// the page stays open.

/** Minutes in an hour: from then on the day is said instead. */
const hourMinutes = 60;

export const SavedAgo = ({ at }: { at: string }) => {
  const now = useMinute().getTime();
  const minutes = Math.floor((now - Date.parse(at)) / minuteMs);
  if (minutes < 1) {
    return <Trans>Saved just now</Trans>;
  }
  if (minutes < hourMinutes) {
    return (
      <Plural one="Saved # min ago" other="Saved # min ago" value={minutes} />
    );
  }
  const date = formatDate(at);
  return <Trans>Saved on {date}</Trans>;
};
