import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  BellIcon,
  CalendarIcon,
  ChevronDownIcon,
  FolderIcon,
  Icon,
  MailIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { ConnectDialog } from "../connections/connect-dialog.tsx";
import type { Integration } from "../connections/integrations.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { FirstRun, FirstRunExample } from "../first-run.tsx";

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
        items={["bell", "mail", "calendar", "folder", "person"]}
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
      >
        {[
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
        ].map((example) => (
          <FirstRunExample key={example.title} {...example} />
        ))}
      </FirstRun>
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
