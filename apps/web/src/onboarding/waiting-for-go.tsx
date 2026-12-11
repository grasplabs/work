import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

import { onboardingIsBehind } from "../landing.ts";
import { useCore } from "../use-core.ts";
import { CalmFrame, CalmStep } from "./calm-frame.tsx";

// Where the admin of a company whose Grasp opens only on Grasp's go waits
// once every screen is finished (core's onboarding/gate.ts): signed in,
// held out of the platform as anyone still in the setup is (landing.ts),
// in the setup's calm frame, as a member waits on /waiting. The page asks
// again by itself whether the onboarding is behind them, and takes them
// in once Grasp gave its go; the frame's way out signs them out.

/** How often the page asks whether the onboarding is behind them. */
const lookAgainMs = 30_000;

/** The interviews' own page in the Brain, which the setup's hold lets the admin reach (landing.ts). */
const interviewsPage = "/brain/interviews";

export const WaitingForGo = ({
  userId,
  interviews,
}: {
  userId: string;
  /** Whether the company's flow interviews its people: only then is there anything to follow. */
  interviews: boolean;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const navigate = useNavigate();
  // In as soon as it is behind them; a look that fails is tried at the next.
  const lookAgain = useEffectEvent(async () => {
    if (await onboardingIsBehind(core)) {
      await navigate({ to: "/" });
    }
  });
  useEffect(() => {
    const id = window.setInterval(() => {
      void lookAgain();
    }, lookAgainMs);
    return () => {
      window.clearInterval(id);
    };
  }, []);
  return (
    <CalmFrame userId={userId}>
      <CalmStep
        body={
          interviews
            ? t`Grasp is now processing your team’s interviews as they come in. Grasp will let you know when you can start using it.`
            : t`Grasp will let you know when you can start using it.`
        }
        end={
          interviews ? (
            <Button
              onClick={() => {
                void navigate({ to: interviewsPage });
              }}
              size="lg"
              variant="outline"
            >
              {t`See how the interviews are going`}
            </Button>
          ) : null
        }
        spoken={
          interviews
            ? t`That’s everything I need from you for now. I’m working through your team’s interviews as they come in, and I’ll let you know when you can start using Grasp.`
            : t`That’s everything I need from you for now. I’ll let you know when you can start using Grasp.`
        }
        title={t`Your setup is finished`}
      />
    </CalmFrame>
  );
};
