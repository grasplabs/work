import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { TeammatePage } from "@grasp-os/shared/teammate-actions";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, Outlet } from "@tanstack/react-router";
import { createContext, use } from "react";

import { CalmPage, CalmSkeleton } from "../frame/calm-page.tsx";
import { layout, surface } from "../frame/contrast-tray.ts";
import { Crossing } from "./crossing.tsx";
import { Lineup } from "./lineup.tsx";
import { Office } from "./office.tsx";
import { styles } from "./styles.ts";
import { useTeam } from "./team.ts";
import { useTeammates } from "./use-teammates.ts";
import type { Teammates } from "./use-teammates.ts";

export interface DeskProps {
  identity: Identity;
  team: Teammates;
  page: TeammatePage;
  admin: boolean;
}
const Context = createContext<DeskProps | null>(null);
export const useDesk = () => {
  const desk = use(Context);
  if (!desk) {
    throw new Error("Missing team");
  }
  return desk;
};
const useOffice = (identity: Identity) => {
  const team = useTeammates();
  const { page } = team;
  return {
    team,
    value: page
      ? { identity, team, page, admin: isAdmin(identity.role) }
      : null,
  };
};
export const TeamPage = ({ identity }: { identity: Identity }) => {
  const { team, value } = useOffice(identity);
  const { t } = useLingui();
  return (
    <CalmPage>
      <div {...stylex.props(styles.page)}>
        {team.failed && (
          <div role="alert">
            {value && !value.page.hired
              ? t`Check the address and try again.`
              : t`Refresh the page and try again.`}
          </div>
        )}
        {value ? (
          <Context value={value}>
            <Outlet />
          </Context>
        ) : (
          !team.failed && <CalmSkeleton />
        )}
      </div>
    </CalmPage>
  );
};
export const Desk = ({ who }: { who: string | undefined }) => {
  const desk = useDesk();
  const { identity, page, admin } = desk;
  const { t } = useLingui();
  const roster = useTeam(page);
  const picked = roster.find((item) => item.id === who) ?? roster[1];
  const { name, role, line, id, palette } = picked;
  return (
    <>
      <div {...stylex.props(styles.row)}>
        <Heading level={1}>{t`Your team`}</Heading>
        <Button variant="link" size="sm" style={styles.end} asChild>
          <Link to="/agents">{t`Manage agents`}</Link>
        </Button>
      </div>
      <Text color="muted">{t`Greppy works for you. Teammates work for your company.`}</Text>
      <Lineup roster={roster} selected={id} page={page} admin={admin} />
      <div {...stylex.props(surface.tray)}>
        {id === "nova" && page.mailbox ? (
          <Office {...desk} mailbox={page.mailbox} />
        ) : (
          <>
            <div {...stylex.props(surface.block, surface.raised, styles.pad)}>
              <div {...stylex.props(styles.row)}>
                <div {...stylex.props(layout.stack, layout.grow)}>
                  <Heading level={2} size="xs">
                    {name} · {role}
                  </Heading>
                  <Text color="muted" size="sm">
                    {line}
                  </Text>
                </div>
                {id === "greppy" && (
                  <Button variant="outline" asChild>
                    <Link to="/inbox">{t`Home`}</Link>
                  </Button>
                )}
                {id === "nova" && admin && (
                  <Button asChild>
                    <Link
                      to="/teammates/hire/$role"
                      params={{ role: "sdr" }}
                    >{t`Hire Nova`}</Link>
                  </Button>
                )}
                {id !== "greppy" && id !== "nova" && (
                  <Text color="muted" size="sm">{t`Coming soon`}</Text>
                )}
              </div>
            </div>
            {id === "nova" && (
              <Crossing
                name={name}
                palette={palette}
                sponsor={identity.name || identity.email}
              />
            )}
          </>
        )}
      </div>
    </>
  );
};
