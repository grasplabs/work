import { canConnect } from "@grasp-os/shared/connector-catalog";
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
import {
  categoryOf,
  isNotOffered,
  useNotOfferedTip,
} from "./connector-facts.ts";
import type { Connector } from "./connectors.ts";
import { stateOf } from "./connectors.ts";
import { descriptionOf } from "./descriptions.ts";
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
const StateBadge = ({ connector }: { connector: Connector }) => {
  const { t } = useLingui();
  const state = stateOf(connector);
  if (state === "needs_reauth") {
    return <Badge variant="warning">{t`Needs signing in again`}</Badge>;
  }
  if (state === "shared") {
    return <Badge variant="success">{t`Connected for the company`}</Badge>;
  }
  if (state === "personal") {
    return <Badge variant="success">{t`Connected for you`}</Badge>;
  }
  if (connector.listed && !connector.offered) {
    return null;
  }
  if (connector.login !== undefined) {
    return <Badge>{t`Connects with sign-in details`}</Badge>;
  }
  if (connector.auth === "key") {
    return <Badge>{t`Connects with a key`}</Badge>;
  }
  return null;
};

/** What this person can do about the app now: Connect, Sign in again or Manage. */
const ItemAction = ({
  connector,
  identity,
}: {
  connector: Connector;
  identity: Identity;
}) => {
  const { t } = useLingui();
  // Held above the swap below, so the dialog stays as the row changes.
  const [open, setOpen] = useState(false);
  const app = connector.name;
  const state = stateOf(connector);
  const again = connector.connections.find(
    (connection) =>
      connection.status === "needs_reauth" &&
      canReconnect(connection, connector, identity)
  );
  if (state === "shared" || state === "personal") {
    return (
      <Button aria-label={t`Manage ${app}`} asChild size="sm" variant="ghost">
        <Link params={{ connector: connector.key }} to="/connectors/$connector">
          {t`Manage`}
        </Link>
      </Button>
    );
  }
  const connects = state === "not_connected" && canConnect(connector, identity);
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
        connector={connector}
        onOpenChange={setOpen}
        open={open}
      />
    </>
  );
};

/** One app, as a list's row. */
export const ConnectorItem = ({
  connector,
  identity,
  uses,
}: {
  connector: Connector;
  identity: Identity;
  /** Which workflows use each connection; left out where the page doesn't say. */
  uses?: ConnectionUses;
}) => {
  const notOffered = isNotOffered(connector);
  const notOfferedTip = useNotOfferedTip(identity);
  const kind = categoryOf(connector);
  const details =
    kind === undefined && uses === undefined ? null : (
      <>
        {kind}
        {uses === undefined ? null : (
          <UsedBy connector={connector} uses={uses} />
        )}
      </>
    );
  return (
    <Item size="sm">
      <ItemMedia align="center">
        <span {...stylex.props(styles.mark, notOffered && styles.markMuted)}>
          <ProviderMark
            id={connector.id}
            logo={connector.logo}
            name={connector.name}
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
                    params={{ connector: connector.key }}
                    to="/connectors/$connector"
                  >
                    <span {...stylex.props(styles.muted)}>
                      {connector.name}
                    </span>
                  </Link>
                </TextLink>
              </TooltipTrigger>
              <TooltipContent>{notOfferedTip}</TooltipContent>
            </Tooltip>
          ) : (
            <TextLink asChild>
              <Link
                params={{ connector: connector.key }}
                title={descriptionOf(connector) ?? undefined}
                to="/connectors/$connector"
              >
                {connector.name}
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
        <StateBadge connector={connector} />
        <ItemAction identity={identity} connector={connector} />
      </ItemActions>
    </Item>
  );
};
