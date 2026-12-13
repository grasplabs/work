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

/**
 * The button that opens Home's setup, and the setup with the app's own
 * ConnectDialog it hands on to: at the first run, and beside the brief,
 * which reads what was chosen again once either closes (`onClosed`).
 */
export const SetUpHome = ({
  identity,
  suites,
  label,
  size = "lg",
  variant = "default",
  onClosed,
}: {
  identity: Identity;
  suites: readonly Integration[];
  label: string;
  size?: "lg" | "sm";
  variant?: "default" | "ghost";
  onClosed?: () => void;
}) => {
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
      <Button
        ref={button}
        size={size}
        variant={variant}
        onClick={() => {
          setHandedOn(false);
          setSetting(true);
        }}
      >
        {label}
      </Button>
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
          onClosed?.();
        }}
      />
      {chosen === null ? null : (
        <ConnectDialog
          open={connecting}
          identity={identity}
          integration={chosen.integration}
          {...(chosen.again === undefined ? {} : { again: chosen.again })}
          finalFocus={back}
          onOpenChange={(next) => {
            setConnecting(next);
            if (!next) {
              onClosed?.();
            }
          }}
        />
      )}
    </>
  );
};

export const FirstAccount = ({
  identity,
  suites,
}: {
  identity: Identity;
  suites: readonly Integration[];
}) => {
  const { t } = useLingui();
  return (
    <FirstRun
      title={t`Your day, sorted`}
      description={t`Everything that needs you, in one place.`}
      hero={<FirstHomeScene />}
      primary={
        <SetUpHome identity={identity} label={t`Set up Home`} suites={suites} />
      }
    >
      <FirstRunExample mark={<WorkMark kind="mail" />}>
        {t`Drafted replies, ready to send`}
      </FirstRunExample>
      <FirstRunExample mark={<WorkMark kind="calendar" />}>
        {t`Meeting invites, ready to send`}
      </FirstRunExample>
      <FirstRunExample mark={<WorkMark kind="files" />}>
        {t`File changes, held for your OK`}
      </FirstRunExample>
      <FirstRunExample mark={<WorkMark kind="bell" />}>
        {t`Put off now, back on time`}
      </FirstRunExample>
    </FirstRun>
  );
};
