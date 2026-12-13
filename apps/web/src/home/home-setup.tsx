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
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";

import { canConnect } from "../connections/connect-dialog.tsx";
import { knownOf } from "../connections/integrations-data.ts";
import { integrationsOf, stateOf } from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";
import { recommendedOf } from "../connections/recommended.ts";
import type { Known } from "../connections/recommended.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { HomeSourceMark } from "./home-source-badge.tsx";

// Home's setup: one dialog of parts, each a title and one line over its
// rows, in the order a person sets Home up. The work account, then the
// other apps Grasp can use for them, as the Connectors page recommends
// them; further parts follow the same shape. Each row is an app's mark,
// its name and, at its end, Connect or the account it is connected as.
// Connect hands on to the app's own ConnectDialog (first-account.tsx).

const styles = stylex.create({
  part: { display: "grid", rowGap: space["3"] },
  said: { display: "grid", rowGap: space["1"] },
  more: { justifySelf: "start" },
  moreRow: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    whiteSpace: "nowrap",
  },
});

/** Most other apps shown: the rest are one link away, on Connectors. */
const shownAtMost = 6;

interface Read {
  integrations: Integration[];
  known: Known;
}

/**
 * The catalog, the person's connections and what the Connectors page
 * recommends from, read each time the dialog opens; a read that fails
 * leaves its part with what it has.
 */
const useSetupRead = (open: boolean, identity: Identity) => {
  const core = useCore();
  const [read, setRead] = useState<Read>();
  useEffect(() => {
    if (!open) {
      return nothing;
    }
    let left = false;
    const load = async () => {
      const requests = loadFromCore(
        core,
        async (session) => await session.connections.appRequests()
      );
      const [catalog, connections, known] = await Promise.all([
        loadFromCore(
          core,
          async (session) => await session.connections.catalog()
        ),
        loadFromCore(core, async (session) => await session.connections.list()),
        knownOf(core, identity, requests),
      ]);
      if (left) {
        return;
      }
      setRead({
        integrations: integrationsOf(
          catalog.state === "ready" ? catalog.data.entries : [],
          connections.state === "ready" ? connections.data : []
        ),
        known,
      });
    };
    void load();
    return () => {
      left = true;
    };
  }, [open, core, identity]);
  return read;
};

/** The person's own account at an app: a shared one never stands in for it. */
const own = (integration: Integration) =>
  integration.connections.find(
    ({ scope, status }) => scope === "personal" && status === "active"
  );

/** A part of the setup: its title, its one line, and its rows. */
const Part = ({
  title,
  line,
  children,
}: {
  title: string;
  line: string;
  children: ReactNode;
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} {...stylex.props(styles.part)}>
      <div {...stylex.props(styles.said)}>
        <Heading id={id} level={3} size="2xs">
          {title}
        </Heading>
        <Text color="muted" size="sm" truncate>
          {line}
        </Text>
      </div>
      {children}
    </section>
  );
};

/** An app's row: its mark, its name, and Connect or the account it is connected as. */
const Row = ({
  integration,
  connected,
  onConnect,
}: {
  integration: Integration;
  connected: string | undefined;
  onConnect: () => void;
}) => {
  const { t } = useLingui();
  const { id, name, logo } = integration;
  const app = name;
  return (
    <Item size="xs">
      <ItemMedia align="center">
        <HomeSourceMark source={{ id, name, logo }} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{name}</ItemTitle>
      </ItemContent>
      <ItemActions>
        {connected === undefined ? (
          <Button
            aria-label={t`Connect ${app}`}
            onClick={onConnect}
            size="xs"
            variant="ghost"
          >
            {t`Connect`}
          </Button>
        ) : (
          <Text color="muted" size="sm" truncate>
            {connected}
          </Text>
        )}
      </ItemActions>
    </Item>
  );
};

export const HomeSetup = ({
  open,
  identity,
  suites,
  handedOn,
  back,
  onConnect,
  onClose,
}: {
  open: boolean;
  identity: Identity;
  /** The work accounts offered to the person, as Home read them. */
  suites: readonly Integration[];
  /** An app was chosen: its ConnectDialog takes focus from here. */
  handedOn: boolean;
  back: () => HTMLElement | null;
  onConnect: (integration: Integration) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const read = useSetupRead(open, identity);
  const integrations = read?.integrations ?? [];
  const latest = (suite: Integration) =>
    integrations.find(({ key }) => key === suite.key) ?? suite;
  const connectedAs = (integration: Integration): string | undefined => {
    const mine = own(integration);
    if (mine !== undefined) {
      return mine.accountName ?? t`Connected`;
    }
    return stateOf(integration) === "not_connected" || integration.suite
      ? undefined
      : t`Connected`;
  };
  const connected = integrations.filter(
    (integration) =>
      integration.suite !== true && stateOf(integration) !== "not_connected"
  );
  const recommended =
    read === undefined
      ? []
      : recommendedOf(integrations, read.known)
          .map(({ integration }) => integration)
          .filter(
            (integration) =>
              integration.suite !== true && canConnect(integration, identity)
          );
  const others = [...connected, ...recommended].slice(0, shownAtMost);
  const account = t`Work account`;
  const apps = t`Connectors`;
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
          <DialogTitle>{t`Set up Home`}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Part title={account} line={t`Your own mail and calendar.`}>
            <ItemGroup aria-label={account} separated>
              {suites.map((suite) => {
                const integration = latest(suite);
                return (
                  <Row
                    key={suite.key}
                    integration={integration}
                    connected={connectedAs(integration)}
                    onConnect={() => {
                      onConnect(integration);
                    }}
                  />
                );
              })}
            </ItemGroup>
          </Part>
          <Part title={apps} line={t`Other apps Grasp can use for you.`}>
            {others.length === 0 ? null : (
              <ItemGroup aria-label={apps} separated>
                {others.map((integration) => (
                  <Row
                    key={integration.key}
                    integration={integration}
                    connected={connectedAs(integration)}
                    onConnect={() => {
                      onConnect(integration);
                    }}
                  />
                ))}
              </ItemGroup>
            )}
            <TextLink asChild style={styles.more} variant="plain">
              <Link onClick={onClose} to="/connectors">
                <span {...stylex.props(styles.moreRow)}>
                  {t`All connectors`}
                  <Icon icon={ArrowRightIcon} />
                </span>
              </Link>
            </TextLink>
          </Part>
        </DialogBody>
        <DialogFooter>
          <DialogClose variant="default">{t`Done`}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
