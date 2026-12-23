import type { Profile } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, PauseIcon, PlayIcon } from "@grasp-os/ui/lib/icons";
import { Trans } from "@lingui/react/macro";

import { Failed } from "./parts.tsx";
import { useChange } from "./use-change.ts";

/** Puts a teammate to sleep, or wakes it up. */
export const Running = ({
  teammate: { teammateId, generation, name, state },
}: {
  teammate: Pick<Profile, "generation" | "name" | "state" | "teammateId">;
}) => {
  const { busy, failure, change } = useChange();
  const paused = state === "paused";
  return (
    <>
      <span>
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={() => {
            void change(
              async (session) =>
                await session.teammates.update({
                  teammateId,
                  generation,
                  state: paused ? "active" : "paused",
                })
            );
          }}
          size="sm"
          variant="outline"
        >
          <Icon icon={paused ? PlayIcon : PauseIcon} />
          {paused ? <Trans>Wake {name} up</Trans> : <Trans>Pause</Trans>}
        </Button>
      </span>
      <Failed why={failure} />
    </>
  );
};
