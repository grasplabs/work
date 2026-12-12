import type { SetupStepId } from "@grasp-os/shared/onboarding-flow";
import { useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";

import type { CoreConnection } from "../core-connection.ts";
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
 * or `wait` for Grasp's go (`pastLastScreen`). Where core didn't keep the
 * finish, `failed` says so on `step`, the screen it was pressed on, until
 * they try again, put it away (`dismiss`) or move to another screen.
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
  const [failedOn, setFailedOn] = useState<SetupStepId | null>(null);
  // Moved on, the failure stays with the screen it was on.
  if (failedOn !== null && failedOn !== step) {
    setFailedOn(null);
  }
  const running = useRef(false);
  const finish = async (): Promise<void> => {
    await oneAtATime(running, async () => {
      setFailedOn(null);
      const past = await pastLastScreen(core, { onGo, staff, screens });
      if (past === "not_kept") {
        setFailedOn(step);
      } else if (past === "wait") {
        await wait();
      } else {
        await goIn();
      }
    });
  };
  return {
    finish,
    failed: failedOn === step,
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
