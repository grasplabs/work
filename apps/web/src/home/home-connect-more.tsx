import { canConnect } from "@grasp-os/shared/connect";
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
import { useEffect, useState } from "react";
import type { RefObject } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { keptWord } from "../chat/kept-word.ts";
import { ConnectDialog } from "../connections/connect-dialog.tsx";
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

// Whether the person dismissed the card. It stays when the session ends,
// unlike what names someone's Apps: it says only that, and a dismissed card
// must not come back with the next sign-in.
const card = keptWord("grasp.home.connect-more", "shown");

/**
 * The apps to offer: those this person can connect and the company hasn't,
 * first any unconnected work suite when the person has none yet, then the
 * ones recommended to them, then the rest in `find`'s order, the best known
 * first. Never an app an active suite already covers, and each app once by
 * its name, as the first the catalog lists.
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
  const integrations = integrationsOf(entries, connections);
  const covered = new Set(
    integrations.flatMap(({ suite, products = [] }) =>
      suite === true ? products.map(plain) : []
    )
  );
  const connectableSuites = setUp
    ? []
    : integrations.filter(
        (integration) =>
          integration.suite === true &&
          integration.offered &&
          integration.supersededBy === undefined &&
          !integration.connections.some(
            ({ scope, status }) => scope === "personal" && status === "active"
          ) &&
          canConnect(integration, identity)
      );
  const open = beyond(integrations).filter(
    (integration) =>
      integration.suite !== true &&
      !covered.has(plain(integration.name)) &&
      canConnect(integration, identity)
  );
  const names = new Set<string>();
  const apps = open.filter((integration) => {
    const name = plain(integration.name);
    const isFirst = !names.has(name);
    names.add(name);
    return isFirst;
  });
  const recommended = recommendedOf(apps, known).map(
    ({ integration }) => integration
  );
  return [
    ...new Set([...connectableSuites, ...recommended, ...find(apps)]),
  ].slice(0, shownAtMost);
};

/** An app's row: its mark, its name, what it is for, and Connect. */
const AppRow = ({
  integration,
  onConnect,
}: {
  integration: Integration;
  /** With the button pressed, which focus goes back to. */
  onConnect: (button: HTMLElement) => void;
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
          onClick={(event) => {
            onConnect(event.currentTarget);
          }}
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
  column,
  onDismiss,
}: {
  identity: Identity;
  column: RefObject<HTMLElement | null>;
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
  // The app chosen last and its button, kept while its dialog closes.
  const [chosen, setChosen] = useState<{
    integration: Integration;
    button: HTMLElement;
  } | null>(null);
  const [connecting, setConnecting] = useState(false);
  const apps = loaded?.state === "ready" ? loaded.data : [];
  const title = t`Connect more apps`;
  // Once connected, the app's row goes, and its button with the focus it got
  // back from the dialog: on to the column, unless the person moved on.
  const left =
    chosen !== null &&
    !connecting &&
    !apps.some(({ key }) => key === chosen.integration.key);
  useEffect(() => {
    if (left && document.activeElement === document.body) {
      column.current?.focus({ preventScroll: true });
    }
  }, [left, column]);
  return (
    <>
      {apps.length === 0 ? null : (
        <Card asChild size="sm">
          <section {...stylex.props(arrival.fade)}>
            <CardHeader>
              <CardTitle level={2}>{title}</CardTitle>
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
                    onConnect={(button) => {
                      setChosen({ integration, button });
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
          integration={chosen.integration}
          finalFocus={() =>
            chosen.button.isConnected ? chosen.button : column.current
          }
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
  column,
}: {
  identity: Identity;
  /** What the card stands in: takes focus when the button that held it goes. */
  column: RefObject<HTMLElement | null>;
}) => {
  const word = card.useWord(identity.userId);
  // Staff sign in to help: they connect no accounts of their own here.
  if (word === "dismissed" || identity.staff) {
    return null;
  }
  return (
    <ConnectMore
      identity={identity}
      column={column}
      onDismiss={() => {
        card.keep(identity.userId, "dismissed");
        column.current?.focus({ preventScroll: true });
      }}
    />
  );
};
