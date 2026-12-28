import type { SetupStepId } from "@grasp-os/shared/onboarding-flow";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";

import type { CoreConnection } from "../core/core-connection.ts";
import { TopError } from "../frame/top-error.tsx";
import { pastLastScreen } from "./go.ts";

// Going on past the setup's last screen (routes/setup.tsx): into the
// platform, or to wait for Grasp's go (go.ts), one finish at a time; and
// where core didn't keep it, the admin stays on the screen, told so, with
// a way to try again.

/** Runs `run` unless one runs on `running` now: a call meanwhile does nothing. */
const oneAtATime = async (
  running: { current: boolean },
  run: () => Promise<void>
): Promise<void> => {
  if (running.current) {
    return;
  }
  running.current = true;
  try {
    await run();
  } finally {
    running.current = false;
  }
};

/**
 * The setup's last screen going on (`finish`): one finish at a time, so a
 * second press, or one while a try again runs, does nothing; then `in`,
 * or `wait` for Grasp's go (`pastLastScreen`). Only while `step` is the
 * last of `screens`: once staff add a screen after it, going on is a step
 * forward, the setup's own. A finish that comes back after they moved to
 * another screen, or left the setup, does nothing more. Where core didn't
 * keep it, `failed` says so on that screen, until they try again, put it
 * away (`dismiss`), or it is no longer the last one shown.
 */
export const useFinish = ({
  core,
  onGo,
  staff,
  screens,
  step,
  wait,
  goIn,
}: {
  core: Pick<CoreConnection, "withSession">;
  onGo: boolean;
  staff: boolean;
  screens: readonly SetupStepId[];
  step: SetupStepId;
  wait: () => Promise<void>;
  goIn: () => Promise<void>;
}) => {
  const lastShown = screens.at(-1) === step ? step : null;
  const [failedOn, setFailedOn] = useState<SetupStepId | null>(null);
  // Moved on, or a screen added after it, the failure goes with the screen.
  if (failedOn !== null && failedOn !== lastShown) {
    setFailedOn(null);
  }
  // This visit of the last screen: another, or none, once it is left.
  const visit = useRef<{ on: SetupStepId } | null>(null);
  useEffect(() => {
    const here = lastShown === null ? null : { on: lastShown };
    visit.current = here;
    return () => {
      if (visit.current === here) {
        visit.current = null;
      }
    };
  }, [lastShown]);
  const running = useRef(false);
  const finish = async (): Promise<void> => {
    const here = visit.current;
    if (here === null) {
      return;
    }
    await oneAtATime(running, async () => {
      setFailedOn(null);
      const past = await pastLastScreen(core, { onGo, staff, screens });
      if (visit.current !== here) {
        return;
      }
      if (past === "not_kept") {
        setFailedOn(here.on);
      } else if (past === "wait") {
        await wait();
      } else {
        await goIn();
      }
    });
  };
  return {
    finish,
    failed: failedOn !== null && failedOn === lastShown,
    dismiss: () => {
      setFailedOn(null);
    },
  };
};

/**
 * What the last screen says where core didn't keep its finish, across
 * the top of whatever covers the page, with Try again: the finish again.
 */
export const NotKept = ({ last }: { last: ReturnType<typeof useFinish> }) => {
  const { t } = useLingui();
  return (
    <TopError
      action={{ label: t`Try again`, run: last.finish }}
      onClose={() => {
        last.dismiss();
      }}
    >
      {last.failed
        ? t`I couldn’t save that you’ve finished. Try again in a moment.`
        : null}
    </TopError>
  );
};
