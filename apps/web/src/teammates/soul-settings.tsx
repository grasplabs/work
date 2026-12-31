import type { Profile } from "@grasp-os/shared/teammates";
import { useLingui } from "@lingui/react/macro";

import { SoulHead } from "../souls/soul-head.tsx";
import { Backup } from "./details/backup.tsx";
import { Calendars } from "./details/calendars.tsx";
import { Customers } from "./details/customers.tsx";
import { Deletion } from "./details/deletion.tsx";
import { Looks } from "./details/looks.tsx";
import { Owner } from "./details/owner.tsx";
import { Runs } from "./details/runs.tsx";
import { useListed } from "./details/use-listed.ts";
import type { Listed } from "./pages.tsx";
import { Row, Rows, Said } from "./plain-parts.tsx";
import { canShare, Share } from "./share.tsx";
import type { SoulRows } from "./soul-rows.ts";
import type { Person } from "./whom.ts";

// The second half of a Soul's own page: who looks after it, what it may do,
// how it looks, and its end. What only an open row shows, it reads itself.

interface Settled {
  teammate: Profile;
  rows: SoulRows;
  /** The person is its owner. */
  owns: boolean;
}

const nobody: Listed<Person> = { items: [], next: null };

/** Who checks for its owner while they are away, and for an admin whose it is. */
const WhoChecks = ({
  teammate,
  owns,
  admin,
  open,
}: Omit<Settled, "rows"> & { admin: boolean; open: boolean }) => {
  const people =
    useListed(
      teammate,
      open,
      async (api) => await api.people({ limit: 100 })
    ) ?? nobody;
  return (
    <>
      {owns ? <Backup people={people} teammate={teammate} /> : null}
      {admin ? <Owner people={people} teammate={teammate} /> : null}
    </>
  );
};

const Checks = ({
  teammate,
  rows,
  owns,
  admin,
}: Settled & { admin: boolean }) => {
  const { t } = useLingui();
  const backup = teammate.management?.backupName ?? null;
  const owner = owns ? t`You` : (teammate.ownerName ?? t`No owner`);
  const says = backup === null ? owner : t`${owner}, with ${backup} as backup`;
  const row = rows.row("checks");
  return owns || admin ? (
    <Row {...row} keeps says={says} title={t`Who checks`}>
      <WhoChecks
        admin={admin}
        open={row.open}
        owns={owns}
        teammate={teammate}
      />
    </Row>
  ) : (
    <Said says={says} title={t`Who checks`} />
  );
};

/** What whoever manages it may change of it. */
const Managed = ({ teammate, rows }: Omit<Settled, "owns">) => {
  const { t } = useLingui();
  const { state, management } = teammate;
  const paused = state === "paused";
  const writesTo =
    management?.outsideMail === "review"
      ? t`Write to anyone`
      : t`Write to colleagues only`;
  return (
    <>
      <Row
        {...rows.row("may")}
        says={paused ? t`Paused` : writesTo}
        title={t`What it may do`}
      >
        <Runs teammate={teammate} />
      </Row>
      <Row
        {...rows.row("looks")}
        says={
          <SoulHead
            look={teammate}
            mood={paused ? "paused" : "watching"}
            size="sm"
          />
        }
        title={t`Name and look`}
      >
        <Looks teammate={teammate} />
      </Row>
    </>
  );
};

export const SoulSettings = ({
  teammate,
  rows,
  owns,
  admin,
}: Settled & { admin: boolean }) => {
  const { t } = useLingui();
  const { name, ownerId, rights, calendar, management } = teammate;
  const calendars = rows.row("calendars");
  return (
    <Rows>
      <Checks admin={admin} owns={owns} rows={rows} teammate={teammate} />
      {rights.includes("calendar") && ownerId !== null ? (
        <Row
          {...calendars}
          says={calendar === "none" ? t`None chosen yet` : undefined}
          title={t`Calendars`}
        >
          <Calendars open={calendars.open} owns={owns} teammate={teammate} />
        </Row>
      ) : null}
      {management === null ? null : <Managed rows={rows} teammate={teammate} />}
      {canShare(teammate, owns) ? (
        <Row
          {...rows.row("sharing")}
          says={
            management?.blueprintId === null
              ? t`Not shared`
              : t`Shared with your company`
          }
          title={t`Sharing`}
        >
          <Share teammate={teammate} />
        </Row>
      ) : null}
      {rights.includes("delete") ? (
        <Row
          {...rows.row("delete")}
          says={owns ? t`${name}, or one customer’s data` : name}
          title={t`Delete`}
        >
          {owns ? <Customers teammate={teammate} /> : null}
          <Deletion teammate={teammate} />
        </Row>
      ) : null}
    </Rows>
  );
};
