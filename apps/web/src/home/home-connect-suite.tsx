import type { ListedConnection } from "@grasp-os/shared/connections";
import { canConnect } from "@grasp-os/shared/connector-catalog";
import type { OfferedCatalog } from "@grasp-os/shared/connector-catalog";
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
import { ConnectDialog } from "../connections/connect-dialog.tsx";
import { aboutOf } from "../connections/integration-facts.ts";
import { integrationsOf } from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { keptWord } from "../stored-preference.ts";
import { arrival } from "./collapsible-section.tsx";

// Until the person's work account is connected: the work suites they can
// connect, each with its Connect, unless they dismiss the card. Never more
// than an offer: it shows nothing while it reads, when a read fails, or
// when there is no suite to connect. Every other app is on Connectors.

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

// Whether the person dismissed the card. It stays when the session ends,
// unlike what names someone's Apps: it says only that, and a dismissed card
// must not come back with the next sign-in, nor one dismissed while it
// still offered more apps, which its name is from.
const card = keptWord("grasp.home.connect-more", "shown");

/**
 * The work suites this person can connect; none once they have an account of
 * their own at one the company offers. One whose access ran out has a card
 * of its own: sign in again.
 */
const suitesOf = (
  entries: OfferedCatalog["entries"],
  connections: readonly ListedConnection[],
  identity: Identity
): Integration[] => {
  const suites = integrationsOf(entries, connections).filter(
    ({ suite, offered }) => suite === true && offered
  );
  return suites.some(({ connections: theirs }) =>
    theirs.some(({ scope }) => scope === "personal")
  )
    ? []
    : suites.filter((suite) => canConnect(suite, identity));
};

/** A suite's row: its mark, its name, what it is for, and Connect. */
const SuiteRow = ({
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

const ConnectSuite = ({
  identity,
  column,
  onDismiss,
}: {
  identity: Identity;
  column: RefObject<HTMLElement | null>;
  onDismiss: () => void;
}) => {
  const { t } = useLingui();
  const { loaded, again } = useHeldCoreRead(
    `home-connect-suite/${identity.userId}/${identity.role}`,
    async (session) => {
      const [{ entries }, connections] = await Promise.all([
        session.connections.catalog(),
        session.connections.list(),
      ]);
      return suitesOf(entries, connections, identity);
    }
  );
  // The suite chosen last and its button, kept while its dialog closes.
  const [chosen, setChosen] = useState<{
    integration: Integration;
    button: HTMLElement;
  } | null>(null);
  const [connecting, setConnecting] = useState(false);
  const suites = loaded?.state === "ready" ? loaded.data : [];
  const title = t`Connect your email and calendar`;
  // Once connected, the card goes, and its button with the focus it got
  // back from the dialog: on to the column, unless the person moved on.
  const left =
    chosen !== null &&
    !connecting &&
    !suites.some(({ key }) => key === chosen.integration.key);
  useEffect(() => {
    if (left && document.activeElement === document.body) {
      column.current?.focus({ preventScroll: true });
    }
  }, [left, column]);
  return (
    <>
      {suites.length === 0 ? null : (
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
                {suites.map((integration) => (
                  <SuiteRow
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
            // It may have been connected in another tab meanwhile.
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
export const HomeConnectSuite = ({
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
    <ConnectSuite
      identity={identity}
      column={column}
      onDismiss={() => {
        card.keep(identity.userId, "dismissed");
        column.current?.focus({ preventScroll: true });
      }}
    />
  );
};
