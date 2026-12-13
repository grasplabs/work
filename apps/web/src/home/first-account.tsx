import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";

import { ConnectDialog } from "../connections/connect-dialog.tsx";
import type { Integration } from "../connections/integrations.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { FirstRun, FirstRunExample } from "../first-run.tsx";
import { WorkMark } from "../work-objects.tsx";
import { FirstHomeScene } from "./first-home-scene.tsx";

// Home before any work account is connected: what Home does for the
// person, and the one way on, connecting their account. With one suite to
// choose from the button connects it; with more, a dialog asks which, one
// large row each, and the suite chosen goes on to its own ConnectDialog.
// Both stay drawn once opened, so each closes as a dialog does, and focus
// goes back to the button when either closes; none while one hands on to
// the other.

/** Which work account to connect: one row per suite. */
const ChooseSuite = ({
  suites,
  open,
  handedOn,
  back,
  onChoose,
  onClose,
}: {
  suites: readonly Integration[];
  open: boolean;
  /** A suite was chosen: ConnectDialog takes focus from here. */
  handedOn: boolean;
  back: () => HTMLElement | null;
  onChoose: (suite: Integration) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
    >
      <DialogContent finalFocus={handedOn ? "none" : back}>
        <DialogHeader>
          <DialogTitle>{t`Choose your work account`}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <ItemGroup stack aria-label={t`Work accounts`}>
            {suites.map((suite) => (
              <Item
                key={suite.key}
                variant="outline"
                onClick={() => {
                  onChoose(suite);
                }}
              >
                <ItemMedia align="center">
                  <ProviderMark
                    id={suite.id}
                    name={suite.name}
                    logo={suite.logo}
                    size="lg"
                  />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{suite.name}</ItemTitle>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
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
  const button = useRef<HTMLButtonElement>(null);
  const back = () => button.current;
  const [choosing, setChoosing] = useState(false);
  const [handedOn, setHandedOn] = useState(false);
  // The suite chosen last, kept while its dialog closes.
  const [chosen, setChosen] = useState<Integration | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [only] = suites;
  const app = only?.name;
  return (
    <>
      <FirstRun
        title={t`Your day, sorted`}
        description={t`Everything that needs you, in one place.`}
        hero={<FirstHomeScene />}
        primary={
          <Button
            ref={button}
            size="lg"
            onClick={() => {
              if (suites.length === 1 && only !== undefined) {
                setChosen(only);
                setConnecting(true);
              } else {
                setHandedOn(false);
                setChoosing(true);
              }
            }}
          >
            {suites.length === 1 ? t`Connect ${app}` : t`Connect my account`}
          </Button>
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
      {suites.length > 1 ? (
        <ChooseSuite
          suites={suites}
          open={choosing}
          handedOn={handedOn}
          back={back}
          onChoose={(suite) => {
            setHandedOn(true);
            setChoosing(false);
            setChosen(suite);
            setConnecting(true);
          }}
          onClose={() => {
            setChoosing(false);
          }}
        />
      ) : null}
      {chosen === null ? null : (
        <ConnectDialog
          open={connecting}
          identity={identity}
          integration={chosen}
          finalFocus={back}
          onOpenChange={setConnecting}
        />
      )}
    </>
  );
};
