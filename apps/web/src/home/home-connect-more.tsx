import type {
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { canConnect, ConnectDialog } from "../connections/connect-dialog.tsx";
import { aboutOf } from "../connections/integration-facts.ts";
import { knownOf } from "../connections/integrations-data.ts";
import {
  beyond,
  find,
  integrationsOf,
  plain,
} from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { recommendedOf } from "../connections/recommended.ts";
import type { Known } from "../connections/recommended.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { arrival } from "./collapsible-section.tsx";
import { homeStyles } from "./home-styles.ts";

// Once the person's work account is connected: a few more apps they can
// connect, each with its Connect, until they dismiss the card. Never more
// than an offer: it shows nothing while it reads, when a read fails, or
// when nothing is left to connect.

const styles = stylex.create({
  // A row stays on one line each: the words give way, cut with an ellipsis.
  words: { flexBasis: 0 },
  line: { display: "block" },
  all: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    whiteSpace: "nowrap",
  },
});

/** Most apps shown: the rest are one link away, on Connectors. */
const shownAtMost = 4;

// Who dismissed the card, kept in this browser by person. It stays when
// the session ends, unlike what names someone's Apps: it says only that
// the card was dismissed, and a dismissed card must not come back with
// the next sign-in.
const dismissedKey = (userId: string): string =>
  `grasp:home-connect-more-dismissed:${userId}`;

const isDismissed = (userId: string): boolean => {
  try {
    return localStorage.getItem(dismissedKey(userId)) === "1";
  } catch {
    return false;
  }
};

const keepDismissed = (userId: string): void => {
  try {
    localStorage.setItem(dismissedKey(userId), "1");
  } catch {
    // No storage: it shows again on the next visit.
  }
};

/**
 * The apps to offer: those this person can connect and the company hasn't,
 * first the ones recommended to them, then the best known. None until the
 * person's own work account works; never an app a suite covers (Outlook's
 * toolkit beside Microsoft 365).
 */
const moreOf = (
  entries: OfferedCatalog["entries"],
  connections: readonly ListedConnection[],
  known: Known,
  identity: Identity
): Integration[] => {
  const setUp = connections.some(
    ({ suite, scope, status }) =>
      suite === true && scope === "personal" && status === "active"
  );
  if (!setUp) {
    return [];
  }
  const integrations = integrationsOf(entries, connections);
  const covered = new Set(
    integrations.flatMap(({ suite, products = [] }) =>
      suite === true ? products.map(plain) : []
    )
  );
  const open = beyond(integrations).filter(
    (integration) =>
      integration.suite !== true &&
      !covered.has(plain(integration.name)) &&
      canConnect(integration, identity)
  );
  const recommended = recommendedOf(open, known).map(
    ({ integration }) => integration
  );
  return [...new Set([...recommended, ...find(open)])].slice(0, shownAtMost);
};

/** An app's row: its mark, its name, what it is for, and Connect. */
const AppRow = ({
  integration,
  onConnect,
}: {
  integration: Integration;
  onConnect: () => void;
}) => {
  const { t } = useLingui();
  const { id, name, logo } = integration;
  const app = name;
  const about = aboutOf(integration)?.trim() ?? "";
  return (
    <Item size="xs">
      <ItemMedia align="center">
        <ProviderMark id={id} logo={logo} name={name} />
      </ItemMedia>
      <ItemContent style={styles.words}>
        <ItemTitle>
          <Text
            as="span"
            color="default"
            size="sm"
            style={styles.line}
            truncate
            weight="medium"
          >
            {name}
          </Text>
        </ItemTitle>
        {about === "" ? null : (
          <ItemDescription>
            <Text
              as="span"
              color="muted"
              size="sm"
              style={styles.line}
              truncate
            >
              {about}
            </Text>
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        <Button
          aria-label={t`Connect ${app}`}
          onClick={onConnect}
          size="xs"
          variant="outline"
        >
          {t`Connect`}
        </Button>
      </ItemActions>
    </Item>
  );
};

const ConnectMore = ({
  identity,
  onDismiss,
}: {
  identity: Identity;
  onDismiss: () => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const { loaded, again } = useHeldCoreRead(
    `home-connect-more/${identity.userId}/${identity.role}`,
    async (session) => {
      const [{ entries }, connections, known] = await Promise.all([
        session.connections.catalog(),
        session.connections.list(),
        knownOf(
          core,
          identity,
          loadFromCore(
            core,
            async (asked) => await asked.connections.appRequests()
          )
        ),
      ]);
      return moreOf(entries, connections, known, identity);
    }
  );
  // The app chosen last, kept while its dialog closes.
  const [chosen, setChosen] = useState<Integration | null>(null);
  const [connecting, setConnecting] = useState(false);
  const apps = loaded?.state === "ready" ? loaded.data : [];
  const title = t`Connect more apps`;
  return (
    <>
      {apps.length === 0 ? null : (
        <Card asChild size="sm">
          <section {...stylex.props(homeStyles.more, arrival.fade)}>
            <CardHeader>
              <CardTitle level={2}>{title}</CardTitle>
              <CardDescription>
                {t`Other apps Grasp can use for you.`}
              </CardDescription>
              <CardAction>
                <Button onClick={onDismiss} size="xs" variant="ghost">
                  {t`Dismiss`}
                </Button>
              </CardAction>
            </CardHeader>
            <CardContent flush>
              <ItemGroup aria-label={title} separated>
                {apps.map((integration) => (
                  <AppRow
                    key={integration.key}
                    integration={integration}
                    onConnect={() => {
                      setChosen(integration);
                      setConnecting(true);
                    }}
                  />
                ))}
              </ItemGroup>
            </CardContent>
            <CardFooter>
              <TextLink asChild variant="plain">
                <Link to="/connectors">
                  <span {...stylex.props(styles.all)}>
                    {t`All connectors`}
                    <Icon icon={ArrowRightIcon} />
                  </span>
                </Link>
              </TextLink>
            </CardFooter>
          </section>
        </Card>
      )}
      {chosen === null ? null : (
        <ConnectDialog
          open={connecting}
          identity={identity}
          integration={chosen}
          onOpenChange={(open) => {
            setConnecting(open);
            // An app that takes a key is connected without leaving the page.
            if (!open) {
              again();
            }
          }}
        />
      )}
    </>
  );
};

/** One person's card: drawn afresh for another (its key, in home-page.tsx). */
export const HomeConnectMore = ({
  identity,
  onDismissed,
}: {
  identity: Identity;
  /** The card is gone, and with it the button that held focus. */
  onDismissed: () => void;
}) => {
  const [dismissed, setDismissed] = useState(() =>
    isDismissed(identity.userId)
  );
  // Staff sign in to help: they connect no accounts of their own here.
  if (dismissed || identity.staff) {
    return null;
  }
  return (
    <ConnectMore
      identity={identity}
      onDismiss={() => {
        keepDismissed(identity.userId);
        setDismissed(true);
        onDismissed();
      }}
    />
  );
};
