import type { ListedConnection } from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";

import { ConnectDialog } from "../connections/connect-dialog.tsx";
import type { Integration } from "../connections/integrations.ts";
import { FirstRun, FirstRunExample } from "../first-run.tsx";
import { WorkMark } from "../work-objects.tsx";
import { FirstHomeScene } from "./first-home-scene.tsx";
import { HomeSetup } from "./home-setup.tsx";

// Home before any work account is connected: what Home does for the
// person, and the one way on, its setup (home-setup.tsx). An app chosen
// there goes on to its own ConnectDialog. Both stay drawn once opened, so
// each closes as a dialog does, and focus goes back to the button when
// either closes; none while the setup hands on to the app's dialog.

export const FirstAccount = ({
  identity,
  suites,
}: {
  identity: Identity;
  suites: readonly Integration[];
}) => {
  const { t } = useLingui();
  const button = useRef<HTMLButtonElement>(null);
  const back = () => button.current;
  const [setting, setSetting] = useState(false);
  const [handedOn, setHandedOn] = useState(false);
  // The app chosen last, and the account to sign in to again if that is
  // what was chosen, kept while its dialog closes.
  const [chosen, setChosen] = useState<{
    integration: Integration;
    again: ListedConnection | undefined;
  } | null>(null);
  const [connecting, setConnecting] = useState(false);
  return (
    <>
      <FirstRun
        title={t`80% of your day, already done`}
        description={t`Everything waiting on you, ready in one click.`}
        hero={<FirstHomeScene />}
        primary={
          <Button
            ref={button}
            shape="pill"
            size="lg"
            onClick={() => {
              setHandedOn(false);
              setSetting(true);
            }}
          >
            {t`Set up Home`}
          </Button>
        }
      >
        <FirstRunExample mark={<WorkMark kind="mail" />}>
          {t`Replies drafted in your voice`}
        </FirstRunExample>
        <FirstRunExample mark={<WorkMark kind="calendar" />}>
          {t`30-second briefs before every meeting`}
        </FirstRunExample>
        <FirstRunExample mark={<WorkMark kind="files" />}>
          {t`Actions held for your approval`}
        </FirstRunExample>
        <FirstRunExample mark={<WorkMark kind="bell" />}>
          {t`Snooze anything until the moment it matters`}
        </FirstRunExample>
      </FirstRun>
      <HomeSetup
        open={setting}
        identity={identity}
        suites={suites}
        handedOn={handedOn}
        back={back}
        onConnect={(integration, again) => {
          setHandedOn(true);
          setSetting(false);
          setChosen({ integration, again });
          setConnecting(true);
        }}
        onClose={() => {
          setSetting(false);
        }}
      />
      {chosen === null ? null : (
        <ConnectDialog
          open={connecting}
          identity={identity}
          integration={chosen.integration}
          {...(chosen.again === undefined ? {} : { again: chosen.again })}
          finalFocus={back}
          onOpenChange={setConnecting}
        />
      )}
    </>
  );
};
