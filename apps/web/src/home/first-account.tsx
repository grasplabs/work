import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  BellIcon,
  CalendarIcon,
  ChevronDownIcon,
  CircleUserIcon,
  FolderIcon,
  Icon,
  MailIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import {
  ConnectDialog,
  membersConnect,
} from "../connections/connect-dialog.tsx";
import { integrationsOf } from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import type { Session } from "../core.ts";
import { FirstRun } from "../first-run.tsx";

/** A shared account doesn't stand in for the person's own. A lapsed one
 * already has its own sign-in again path on Home. */
export const firstSuites = async (session: Session) => {
  const connections = await session.connections.list();
  if (
    connections.some(
      ({ suite, scope, status }) =>
        suite === true && scope === "personal" && status !== "disconnected"
    )
  ) {
    return [];
  }
  const { entries } = await session.connections.catalog();
  return integrationsOf(
    entries.filter((entry) => entry.suite),
    []
  ).filter((app) => app.offered && membersConnect(app));
};

export const FirstAccount = ({
  identity,
  suites,
  onSkip,
}: {
  identity: Identity;
  suites: readonly Integration[];
  onSkip: () => void;
}) => {
  const { t } = useLingui();
  const [chosen, setChosen] = useState<Integration | null>(null);
  const [only] = suites;
  const app = only?.name;
  return (
    <>
      <FirstRun
        title={t`Bring your day together`}
        description={t`Connect your work account so Grasp can help with your mail, calendar and files when you ask.`}
        items={[
          <IconTile key="bell" icon={BellIcon} />,
          <IconTile key="mail" icon={MailIcon} />,
          <IconTile key="calendar" icon={CalendarIcon} />,
          <IconTile key="files" icon={FolderIcon} />,
          <IconTile key="person" icon={CircleUserIcon} />,
        ]}
        examples={[
          {
            icon: MailIcon,
            title: t`Mail`,
            description: t`Ask Grasp to draft a reply.`,
          },
          {
            icon: CalendarIcon,
            title: t`Calendar`,
            description: t`Get ready for your next meeting.`,
          },
          {
            icon: FolderIcon,
            title: t`Files`,
            description: t`Find a document and get a summary.`,
          },
          {
            icon: BellIcon,
            title: t`Reminders`,
            description: t`Put a task on Home aside until later.`,
          },
        ]}
        primary={
          suites.length === 1 && only !== undefined ? (
            <Button
              size="lg"
              onClick={() => {
                setChosen(only);
              }}
            >{t`Connect ${app}`}</Button>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="lg">
                  {t`Connect my account`}
                  <Icon icon={ChevronDownIcon} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center">
                {suites.map((suite) => (
                  <DropdownMenuItem
                    key={suite.key}
                    onSelect={() => {
                      setChosen(suite);
                    }}
                  >
                    <ProviderMark
                      id={suite.id}
                      name={suite.name}
                      logo={suite.logo}
                    />
                    {suite.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )
        }
        secondary={
          <Button variant="ghost" onClick={onSkip}>{t`Skip for now`}</Button>
        }
      />
      {chosen === null ? null : (
        <ConnectDialog
          open
          identity={identity}
          integration={chosen}
          onOpenChange={(open) => {
            if (!open) {
              setChosen(null);
            }
          }}
        />
      )}
    </>
  );
};
