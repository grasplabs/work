import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { roundHours } from "./hours.ts";

// A workflow's hours a week, as an answer's card (chat/cards/thinking-card.tsx)
// says them under its name: the words alone, for SVG text, which paints no
// HTML element inside it.

/** A workflow's hours a week, as the brain counts them; or that they are not known yet. */
export const useWorkHoursText = (hours: number | null): string => {
  const { t } = useLingui();
  const each = hours === null ? 0 : roundHours(hours);
  return hours === null
    ? t`Hours not known yet`
    : t`${plural(each, { one: "# hour a week", other: "# hours a week" })}`;
};
