import type { Profile } from "@grasp-os/shared/teammates";
import {
  SidePanel,
  SidePanelContent,
} from "@grasp-os/ui/components/side-panel";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import {
  PagePanel,
  PagePanelClose,
  PagePanelHeader,
} from "../frame/page-panel.tsx";
import { Calendars } from "./details/calendars.tsx";
import { Checks } from "./details/checks.tsx";
import { Customers } from "./details/customers.tsx";
import { Deletion } from "./details/deletion.tsx";
import { Looks } from "./details/looks.tsx";
import { Owner } from "./details/owner.tsx";
import { Playbook } from "./details/playbook.tsx";
import { Runs } from "./details/runs.tsx";
import { useListed } from "./details/use-listed.ts";
import type { Listed } from "./pages.tsx";
import { Share } from "./share.tsx";
import type { Person } from "./whom.ts";

// What is behind a teammate, in the page's own panel: who looks after it,
// how it works, whose calendars it looks in, how it looks, and its end.
// Each part stands only for whoever may use it, as core says in `rights`.
// What only the panel shows, it reads itself, and only while it is open.

/** Nobody to choose from: while they are read, and for someone who chooses nobody. */
const nobody: Listed<Person> = { items: [], next: null };

/** Whether there is anything behind `teammate` for this person to see. */
export const hasDetails = ({ management, ownerId, rights }: Profile): boolean =>
  management !== null || (rights.includes("calendar") && ownerId !== null);

interface Behind {
  teammate: Profile;
  you: string;
  admin: boolean;
  open: boolean;
}

/** The parts of the panel the person may use; beside a chat with it too (chat/soul-bar.tsx). */
export const DetailParts = ({ teammate, you, admin, open }: Behind) => {
  const { ownerId, rights, management } = teammate;
  const owns = ownerId === you;
  // For choosing its owner, and for its owner its backup.
  const chooses = admin || owns;
  const people =
    useListed(teammate, open, async (api) =>
      chooses ? await api.people({ limit: 100 }) : nobody
    ) ?? nobody;
  return (
    <>
      {/* Without one nothing else of it works: that comes first. */}
      {admin && ownerId === null ? (
        <Owner people={people} teammate={teammate} />
      ) : null}
      {rights.includes("playbook") ? (
        <Playbook open={open} teammate={teammate} />
      ) : null}
      {management === null ? null : (
        <Checks owns={owns} people={people} teammate={teammate} />
      )}
      {rights.includes("calendar") && ownerId !== null ? (
        <Calendars open={open} owns={owns} teammate={teammate} />
      ) : null}
      {management === null ? null : (
        <>
          <Runs teammate={teammate} />
          <Looks teammate={teammate} />
          <Share owns={owns} teammate={teammate} />
        </>
      )}
      {admin && ownerId !== null ? (
        <Owner people={people} teammate={teammate} />
      ) : null}
      {owns ? <Customers teammate={teammate} /> : null}
      {rights.includes("delete") ? <Deletion teammate={teammate} /> : null}
    </>
  );
};

export const Details = ({
  onOpen,
  ...behind
}: Behind & { onOpen: (open: boolean) => void }) => {
  const { t } = useLingui();
  const { teammate, open } = behind;
  const { teammateId, name } = teammate;
  const label = t`Details of ${name}`;
  // Drawn from its first opening on, so what was begun in it stays as it closes.
  const [opened, setOpened] = useState(open);
  if (open && !opened) {
    setOpened(true);
  }
  return (
    <PagePanel byRequest label={label} onOpenChange={onOpen} open={open}>
      <SidePanel aria-label={label}>
        <PagePanelClose
          onClose={() => {
            onOpen(false);
          }}
        />
        <PagePanelHeader title={t`Details`} />
        <SidePanelContent key={teammateId}>
          {opened ? <DetailParts {...behind} /> : null}
        </SidePanelContent>
      </SidePanel>
    </PagePanel>
  );
};
