import { workflowOwnListed } from "@grasp-os/shared/workflow-resources";
import { Badge } from "@grasp-os/ui/components/badge";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { formatNumber } from "../format.ts";

// How many activity entries a workflow has, beside the name of the part
// that lists them (traces.tsx). Core answers the newest only, up to a cap:
// at the cap there may be more, so it says "50+". Its runs are counted on
// the sidebar's row (workflow-section.tsx).

export const ListedCount = ({
  count,
}: {
  /** How many core answered; nothing shows before any. */
  count: number | undefined;
}) => {
  const { t } = useLingui();
  if (count === undefined || count === 0) {
    return null;
  }
  const capped = count >= workflowOwnListed;
  const shown = formatNumber(count);
  const entries = capped
    ? t`${shown} entries or more`
    : t`${plural(count, { one: "# entry", other: "# entries" })}`;
  return (
    // A quiet count beside the part's name, said in words to a screen reader.
    <Badge aria-label={entries} size="sm">
      {capped ? `${shown}+` : shown}
    </Badge>
  );
};
