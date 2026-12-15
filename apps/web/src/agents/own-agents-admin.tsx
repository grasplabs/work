import type { OwnAgentsUsage } from "@grasp-os/shared/agents";
import type { Member } from "@grasp-os/shared/members";
import { FieldGroup } from "@grasp-os/ui/components/field";
import { Switch } from "@grasp-os/ui/components/switch";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";

import type { Session } from "../core.ts";
import { formatDollars } from "../format.ts";
import { orNull } from "../load-from-core.tsx";
import {
  FactRow,
  RowAlert,
  SettingRow,
  SettingsGroup,
} from "../settings/section.tsx";
import { useCoreAction } from "../use-core-action.ts";

// People's own agents, in Settings › Workspace for the company's admins
// (Ruben, 21 November: a company setting, not part of the Agents page):
// whether people may have agents of their own
// (core's own-agents-switch.ts), and per person who has any, how many
// and what they cost this month. Never what they are called or told:
// those are their owners' alone. A card of rows, as Settings has its
// settings: the switch first, then a fact row per person who has any.

/** What an admin reads of people's own agents. */
export interface OwnAgentsAdmin {
  /** Whether people may have agents of their own. */
  on: boolean;
  /** Per person with any, the most spent first; none where core didn't say. */
  usage: readonly OwnAgentsUsage[] | undefined;
  /** The company's people, by whom each row is named; undefined where core didn't say them. */
  people: readonly Member[] | undefined;
}

/**
 * Reads what an admin sees of people's own agents: the switch, what each
 * person's cost, and the people to name them by. The cost and the people
 * are left out where core won't say them, and the card still shows the
 * rest.
 */
export const readOwnAgentsAdmin = async (
  session: Session
): Promise<OwnAgentsAdmin> => {
  const [setting, usage, people] = await Promise.all([
    session.orgSettings.ownAgents(),
    orNull(async () => await session.connections.ownAgentsUsage()),
    orNull(async () => await session.members.list()),
  ]);
  return {
    on: setting.on,
    usage: usage ?? undefined,
    people: people ?? undefined,
  };
};

/** The card of people's own agents; `editable` for the company's admins. */
export const OwnAgentsCard = ({
  admin,
  editable,
}: {
  admin: OwnAgentsAdmin;
  editable: boolean;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  const nameOf = (personId: string): string => {
    // Without the company's people, nobody is said to have left.
    if (admin.people === undefined) {
      return t`Name not shown`;
    }
    const found = admin.people.find(({ userId }) => userId === personId);
    if (found === undefined) {
      return t`Someone no longer in the company`;
    }
    return found.name === "" ? found.email : found.name;
  };
  return (
    <SettingsGroup
      description={t`Let team members create private agents for their own work. Admins see counts and monthly spend, never prompts or chats.`}
      flush
      title={t`Personal agents`}
    >
      <FieldGroup controls="fit">
        <SettingRow
          error={failure}
          help={
            admin.on
              ? undefined
              : t`Paused — existing personal agents won't run until turned back on.`
          }
          label={t`Allow personal agents`}
        >
          <Switch
            aria-label={t`Allow personal agents`}
            checked={admin.on}
            disabled={!editable || busy}
            onCheckedChange={(next) => {
              void run(async (session) => {
                await session.orgSettings.updateOwnAgents({ on: next });
                await router.invalidate({ sync: true });
              });
            }}
          />
        </SettingRow>
        {admin.usage?.map((each) => {
          const spent = formatDollars(each.spent);
          const count = each.agents;
          return (
            <FactRow
              help={t`${spent} this month`}
              key={each.personId}
              label={nameOf(each.personId)}
            >
              {plural(count, { one: "# agent", other: "# agents" })}
            </FactRow>
          );
        })}
      </FieldGroup>
      {admin.usage === undefined ? (
        <RowAlert variant="warning">
          {t`The number of personal agents and their spend couldn't be loaded. Reload the page to try again.`}
        </RowAlert>
      ) : null}
    </SettingsGroup>
  );
};
