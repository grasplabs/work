import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { ClockIcon, Icon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

import { useMinute } from "../use-minute.ts";
import { snoozeChoices } from "./snooze-choices.ts";

// Later, on a card's head: puts the card off until a time the person
// picks, for them alone (`waiting.snooze`). It comes back on its own then.

/** The words on Later's choices. */
const useChoiceWords = () => {
  const { t } = useLingui();
  return {
    inAnHour: t`In 1 hour`,
    laterToday: t`Later today`,
    tomorrowMorning: t`Tomorrow morning`,
    nextWeek: t`Next week`,
  };
};

/** Later: when the card comes back, in the person's own time. */
export const LaterMenu = ({
  busy,
  onSnooze,
}: {
  busy: boolean;
  onSnooze: (until: Date) => void;
}) => {
  const { t } = useLingui();
  const words = useChoiceWords();
  const now = useMinute();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button disabled={busy} size="sm" variant="ghost">
          <Icon icon={ClockIcon} />
          {t({
            message: "Later",
            context: "puts a card on Home off until later",
          })}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {snoozeChoices(now).map(({ choice, until }) => (
          <DropdownMenuItem
            key={choice}
            onSelect={() => {
              onSnooze(until);
            }}
          >
            {words[choice]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
