import type {
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";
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

import { useAppIntegrationWords } from "../connections/app/words.ts";
import {
  canConnect,
  signInAgainTarget,
} from "../connections/connect-dialog.tsx";
import { fixOf } from "../connections/fix.ts";
import { knownOf } from "../connections/integrations-data.ts";
import { integrationsOf, stateOf } from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";
import { nothingKnown, recommendedOf } from "../connections/recommended.ts";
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
  // A row stays on one line: the name gives way first, cut with an
  // ellipsis, and what ends the row takes at most half of it.
  words: { flexBasis: 0 },
  line: { display: "block" },
  end: { flexShrink: 1, minWidth: 0, maxWidth: "50%" },
  moreRow: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    whiteSpace: "nowrap",
  },
});

/** Most other apps shown: the rest are one link away, on Connectors. */
const shownAtMost = 6;

/** What the dialog read last that came: each part kept until a newer read of it comes. */
interface Read {
  entries?: OfferedCatalog["entries"];
  connections?: ListedConnection[];
  known: Known;
  /** Whether it came since the dialog opened this time. */
  fresh: boolean;
}

/**
 * The catalog, the person's connections and what the Connectors page
 * recommends from, read each time the dialog opens; a read that fails
 * leaves what an earlier one brought. `read` is `undefined` until the
 * first comes; `reading` while this opening's read is on its way.
 */
const useSetupRead = (open: boolean, identity: Identity) => {
  const core = useCore();
  const [read, setRead] = useState<Read>();
  // Closed, what was read is no longer this opening's: the next reads again.
  if (!open && read?.fresh === true) {
    setRead({ ...read, fresh: false });
  }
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
      setRead((last) => ({
        entries:
          catalog.state === "ready" ? catalog.data.entries : last?.entries,
        connections:
          connections.state === "ready" ? connections.data : last?.connections,
        known,
        fresh: true,
      }));
    };
    void load();
    return () => {
      left = true;
    };
  }, [open, core, identity]);
  return { read, reading: open && read?.fresh !== true };
};

/** Where an app stands for the person, at its row's end. */
type Stand =
  | { kind: "connect" }
  | { kind: "connected"; as: string }
  /** Its access ran out, and this person signs in to it again. */
  | { kind: "signIn"; again: ListedConnection }
  /** Its access ran out, and it is put right on Connectors: the words there. */
  | { kind: "lapsed"; words: string };

/** The person's own account at an app that works. */
const own = (integration: Integration) =>
  integration.connections.find(
    ({ scope, status }) => scope === "personal" && status === "active"
  );

/**
 * Where an app stands for the person, as the Connectors page says it:
 * connected while a connection works (as the person's own account, or a
 * shared one's plain word, never its account); a lapsed one by `fixOf`,
 * the rule the Connectors page reads; else Connect. At a suite only the
 * person's own accounts count: a shared one never stands in for theirs.
 */
const useStandOf = (identity: Identity) => {
  const { t } = useLingui();
  const words = useAppIntegrationWords();
  return (shown: Integration): Stand => {
    const integration =
      shown.suite === true
        ? {
            ...shown,
            connections: shown.connections.filter(
              ({ scope }) => scope === "personal"
            ),
          }
        : shown;
    const mine = own(integration);
    if (mine !== undefined) {
      return { kind: "connected", as: mine.accountName ?? t`Connected` };
    }
    if (integration.connections.some(({ status }) => status === "active")) {
      return { kind: "connected", as: t`Connected` };
    }
    if (stateOf(integration) !== "needs_reauth") {
      return { kind: "connect" };
    }
    const fix = fixOf(integration, identity);
    const again =
      fix === "sign-in" ? signInAgainTarget(integration, identity) : undefined;
    if (again !== undefined) {
      return { kind: "signIn", again };
    }
    // As the Connectors page's note says it (connector-row.tsx).
    return {
      kind: "lapsed",
      words: fix === "none" ? t`Waiting for an admin` : words.needsConnect,
    };
  };
};

/** A part of the setup: its title, its one line, and its rows. */
const Part = ({
  title,
  line,
  busy = false,
  children,
}: {
  title: string;
  line: string;
  /** While what its rows show is being read. */
  busy?: boolean;
  children: ReactNode;
}) => {
  const id = useId();
  return (
    <section
      aria-busy={busy || undefined}
      aria-labelledby={id}
      {...stylex.props(styles.part)}
    >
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

/** An app's row on one line: its mark, its name, and where it stands at its end. */
const Row = ({
  integration,
  stand,
  onConnect,
}: {
  integration: Integration;
  stand: Stand;
  onConnect: (again?: ListedConnection) => void;
}) => {
  const { t } = useLingui();
  const { id, name, logo } = integration;
  const app = name;
  let end: ReactNode;
  if (stand.kind === "connect") {
    end = (
      <Button
        aria-label={t`Connect ${app}`}
        onClick={() => {
          onConnect();
        }}
        size="xs"
        variant="ghost"
      >
        {t`Connect`}
      </Button>
    );
  } else if (stand.kind === "signIn") {
    end = (
      <>
        <Text color="muted" size="sm" truncate>
          {t`Needs sign-in`}
        </Text>
        <Button
          aria-label={t`Sign in to ${app} again`}
          onClick={() => {
            onConnect(stand.again);
          }}
          size="xs"
          variant="ghost"
        >
          {t`Sign in again`}
        </Button>
      </>
    );
  } else {
    end = (
      <Text color="muted" size="sm" truncate>
        {stand.kind === "connected" ? stand.as : stand.words}
      </Text>
    );
  }
  return (
    <Item size="xs">
      <ItemMedia align="center">
        <HomeSourceMark source={{ id, name, logo }} />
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
      </ItemContent>
      <ItemActions style={styles.end}>{end}</ItemActions>
    </Item>
  );
};

/** While the dialog's first read is on its way: one row's boxes, waiting. */
const Waiting = ({ title }: { title: string }) => (
  <ItemGroup aria-label={title} separated>
    <Item loading size="xs">
      <ItemMedia align="center" />
      <ItemContent>
        <ItemTitle />
      </ItemContent>
    </Item>
  </ItemGroup>
);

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
  /** Connect `integration`, or sign in to `again` once more. */
  onConnect: (integration: Integration, again?: ListedConnection) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const { read, reading } = useSetupRead(open, identity);
  const standOf = useStandOf(identity);
  // Rows only from what is known of both the apps and the person's
  // connections: from the catalog alone every app would read unconnected.
  const known =
    read?.entries === undefined || read.connections === undefined
      ? undefined
      : integrationsOf(read.entries, read.connections);
  const integrations = known ?? [];
  const latest = (suite: Integration) =>
    integrations.find(({ key }) => key === suite.key) ?? suite;
  const connected = integrations.filter(
    (integration) =>
      integration.suite !== true && stateOf(integration) !== "not_connected"
  );
  // Only what this person could connect takes one of the recommended
  // places; what is connected stays, so its name is never recommended.
  const recommended = recommendedOf(
    integrations.filter(
      (integration) =>
        stateOf(integration) !== "not_connected" ||
        (integration.suite !== true && canConnect(integration, identity))
    ),
    read?.known ?? nothingKnown
  ).map(({ integration }) => integration);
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
                    stand={standOf(integration)}
                    onConnect={(again) => {
                      onConnect(integration, again);
                    }}
                  />
                );
              })}
            </ItemGroup>
          </Part>
          <Part
            busy={reading}
            line={t`Other apps Grasp can use for you.`}
            title={apps}
          >
            {read === undefined ? <Waiting title={apps} /> : null}
            {others.length === 0 ? null : (
              <ItemGroup aria-label={apps} separated>
                {others.map((integration) => (
                  <Row
                    key={integration.key}
                    integration={integration}
                    stand={standOf(integration)}
                    onConnect={(again) => {
                      onConnect(integration, again);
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
