import { canConnect } from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { size as sizes } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { canReconnect, ConnectDialog } from "./connect-dialog.tsx";
import { descriptionOf } from "./descriptions.ts";
import { isNotOffered, useNotOfferedTip } from "./integration-facts.ts";
import type { Integration } from "./integrations.ts";
import { kindOf, stateOf } from "./integrations.ts";
import { ProviderMark } from "./provider-mark.tsx";
import { UsedBy } from "./workflows-using.tsx";
import type { ConnectionUses } from "./workflows-using.tsx";

// One app in a list of apps, as a row of Damsko's Item: the
// provider's mark, its name (which opens its page), what kind of app it
// is and how many workflows use it, where it stands as a Badge, and the
// one thing this person can do about it now: Connect, Sign in again, or
// Manage. Its sentence on what it does shows when its name is pointed at.

const styles = stylex.create({
  mark: { display: "inline-flex", flexShrink: 0 },
  // Muted inside the row, leaving focus rings at full strength.
  markMuted: { opacity: sizes.opacityDisabled, filter: "grayscale(1)" },
  muted: { opacity: sizes.opacityDisabled },
});

/** Where an app stands, as a Badge: connected, to sign in to again, or how it connects. */
const StateBadge = ({ integration }: { integration: Integration }) => {
  const { t } = useLingui();
  const state = stateOf(integration);
  if (state === "needs_reauth") {
    return <Badge variant="warning">{t`Needs signing in again`}</Badge>;
  }
  if (state === "shared") {
    return <Badge variant="success">{t`Connected for the company`}</Badge>;
  }
  if (state === "personal") {
    return <Badge variant="success">{t`Connected for you`}</Badge>;
  }
  if (integration.listed && !integration.offered) {
    return null;
  }
  if (integration.login !== undefined) {
    return <Badge>{t`Connects with sign-in details`}</Badge>;
  }
  if (integration.auth === "key") {
    return <Badge>{t`Connects with a key`}</Badge>;
  }
  if (integration.auth === "own") {
    return <Badge>{t`Needs an app Grasp hasn't registered`}</Badge>;
  }
  return null;
};

/** What this person can do about the app now: Connect, Sign in again or Manage. */
const ItemAction = ({
  integration,
  identity,
}: {
  integration: Integration;
  identity: Identity;
}) => {
  const { t } = useLingui();
  // Held above the swap below, so the dialog stays as the row changes.
  const [open, setOpen] = useState(false);
  const app = integration.name;
  const state = stateOf(integration);
  const again = integration.connections.find(
    (connection) =>
      connection.status === "needs_reauth" &&
      canReconnect(connection, integration, identity)
  );
  if (state === "shared" || state === "personal") {
    return (
      <Button aria-label={t`Manage ${app}`} asChild size="sm" variant="ghost">
        <Link
          params={{ integration: integration.key }}
          to="/connectors/$integration"
        >
          {t`Manage`}
        </Link>
      </Button>
    );
  }
  const connects =
    state === "not_connected" && canConnect(integration, identity);
  if (again === undefined && !connects) {
    return null;
  }
  return (
    <>
      <Button
        aria-label={
          again === undefined ? t`Connect ${app}` : t`Sign in to ${app} again`
        }
        onClick={() => {
          setOpen(true);
        }}
        size="sm"
        variant="outline"
      >
        {again === undefined ? t`Connect` : t`Sign in again`}
      </Button>
      <ConnectDialog
        {...(again === undefined ? {} : { again })}
        identity={identity}
        integration={integration}
        onOpenChange={setOpen}
        open={open}
      />
    </>
  );
};

/** One app, as a list's row. */
export const IntegrationItem = ({
  integration,
  identity,
  uses,
}: {
  integration: Integration;
  identity: Identity;
  /** Which workflows use each connection; left out where the page doesn't say. */
  uses?: ConnectionUses;
}) => {
  const notOffered = isNotOffered(integration);
  const notOfferedTip = useNotOfferedTip(identity);
  const kind = kindOf(integration);
  const details =
    kind === undefined && uses === undefined ? null : (
      <>
        {kind}
        {uses === undefined ? null : (
          <UsedBy integration={integration} uses={uses} />
        )}
      </>
    );
  return (
    <Item size="sm">
      <ItemMedia align="center">
        <span {...stylex.props(styles.mark, notOffered && styles.markMuted)}>
          <ProviderMark
            id={integration.id}
            logo={integration.logo}
            name={integration.name}
          />
        </span>
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          {notOffered ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <TextLink asChild>
                  <Link
                    params={{ integration: integration.key }}
                    to="/connectors/$integration"
                  >
                    <span {...stylex.props(styles.muted)}>
                      {integration.name}
                    </span>
                  </Link>
                </TextLink>
              </TooltipTrigger>
              <TooltipContent>{notOfferedTip}</TooltipContent>
            </Tooltip>
          ) : (
            <TextLink asChild>
              <Link
                params={{ integration: integration.key }}
                title={descriptionOf(integration) ?? undefined}
                to="/connectors/$integration"
              >
                {integration.name}
              </Link>
            </TextLink>
          )}
        </ItemTitle>
        <ItemDescription>
          {details === null || !notOffered ? (
            details
          ) : (
            <span {...stylex.props(styles.muted)}>{details}</span>
          )}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <StateBadge integration={integration} />
        <ItemAction identity={identity} integration={integration} />
      </ItemActions>
    </Item>
  );
};
