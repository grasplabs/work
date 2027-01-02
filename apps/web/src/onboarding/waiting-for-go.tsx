import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

import { useCore } from "../core/use-core.ts";
import { opensPlatform, usePlatformAhead } from "../navigation.ts";
import { heldInterviewsPage } from "../onboarding-redirect.ts";
import { stopSpeaking } from "../voice/voice.ts";
import { goGiven } from "./go.ts";
import { CardStep } from "./setup-card.tsx";
import { SetupFrame } from "./setup-frame.tsx";

// Where the admin of a company whose Grasp opens only on Grasp's go waits
// once every screen is finished (core's onboarding/gate.ts): signed in,
// held out of the platform as anyone still in the setup is
// (onboarding-redirect.ts), in the setup's own room with Stephen. The page asks again by itself whether Grasp gave its go, and takes
// them in once core says so; a look that fails, or comes back once they left
// the page, does nothing. The frame's Back leads to the setup's screens,
// whatever they want to change there: the setup stays finished, and the way to
// the end on each screen leads back here. The frame's way out signs them out.

/** How often the page asks whether Grasp gave its go. */
export const lookAgainMs = 30_000;

export const WaitingForGo = ({
  interviews,
  onBack,
}: {
  /** Whether the company's flow interviews its people: only then is there anything to follow. */
  interviews: boolean;
  /** Back to the setup's last screen, as on any of its screens. */
  onBack: () => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const navigate = useNavigate();
  const router = useRouter();
  usePlatformAhead();
  const goIn = useEffectEvent(() => {
    void opensPlatform(router);
  });
  useEffect(() => {
    let gone = false;
    const id = window.setInterval(() => {
      void (async () => {
        if ((await goGiven(core)) && !gone) {
          goIn();
        }
      })();
    }, lookAgainMs);
    return () => {
      gone = true;
      window.clearInterval(id);
    };
  }, [core]);
  return (
    <SetupFrame
      ways={{
        onBack: () => {
          // Stephen says nothing more of the wait once they left it.
          stopSpeaking();
          onBack();
        },
      }}
    >
      <CardStep
        centred
        body={
          interviews
            ? t`Grasp is now processing your team’s interviews as they come in. Grasp will let you know when you can start using it.`
            : t`Grasp will let you know when you can start using it.`
        }
        end={
          interviews ? (
            <Button
              onClick={() => {
                // Stephen says nothing more of the wait once they left it.
                stopSpeaking();
                void navigate({ to: heldInterviewsPage });
              }}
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
    </SetupFrame>
  );
};
