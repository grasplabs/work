import type { ListedConnection } from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import { Popover, PopoverTrigger } from "@grasp-os/ui/components/popover";
import { useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { ConnectDialog } from "../connections/connect-dialog.tsx";
import type { Integration } from "../connections/integrations.ts";
import { FirstRun, FirstRunExample } from "../first-run.tsx";
import { WorkMark } from "../work-objects.tsx";
import { FirstHomeScene } from "./first-home-scene.tsx";
import { HomeSetup } from "./home-setup.tsx";

// Home before any work account is connected: what Home does for the
// person, and the one way on, its setup (home-setup.tsx), in a popover on
// its button. An account chosen there goes on to its own ConnectDialog,
// which stays drawn once opened, so it closes as a dialog does. Focus goes
// back to the button when either closes; not while the setup hands on.

export const FirstAccount = ({
  identity,
  suites,
}: {
  identity: Identity;
  suites: readonly Integration[];
}) => {
  const { t } = useLingui();
  const button = useRef<HTMLButtonElement>(null);
  const [setting, setSetting] = useState(false);
  const [handedOn, setHandedOn] = useState(false);
  // The app chosen last, and the account to sign in to again if that is
  // what was chosen, kept while its dialog closes.
  const [chosen, setChosen] = useState<{
    integration: Integration;
    again: ListedConnection | undefined;
  } | null>(null);
  const [connecting, setConnecting] = useState(false);
  // The person's accounts, read with the page and again at each opening, as
  // one may have been connected in another tab since. The last read stands
  // until the next lands, so no row changes back and forth as it opens.
  const { loaded, again: readAgain } = useHeldCoreRead(
    `home-setup/${identity.userId}`,
    async (session) => await session.connections.list()
  );
  return (
    <>
      <FirstRun
        title={t`80% of your day, already done`}
        description={t`Everything waiting on you, ready in one click.`}
        hero={<FirstHomeScene />}
        primary={
          <Popover
            open={setting}
            onOpenChange={(open) => {
              if (open) {
                setHandedOn(false);
                readAgain();
              }
              setSetting(open);
            }}
          >
            <PopoverTrigger asChild>
              <Button ref={button} shape="pill" size="lg">
                {t`Set up Home`}
              </Button>
            </PopoverTrigger>
            <HomeSetup
              identity={identity}
              suites={suites}
              connections={loaded?.state === "ready" ? loaded.data : []}
              handedOn={handedOn}
              onConnect={(integration, again) => {
                setHandedOn(true);
                setSetting(false);
                setChosen({ integration, again });
                setConnecting(true);
              }}
            />
          </Popover>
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
      {chosen === null ? null : (
        <ConnectDialog
          open={connecting}
          identity={identity}
          integration={chosen.integration}
          {...(chosen.again === undefined ? {} : { again: chosen.again })}
          finalFocus={() => button.current}
          onOpenChange={setConnecting}
        />
      )}
    </>
  );
};
