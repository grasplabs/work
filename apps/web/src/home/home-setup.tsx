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
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { appStateFor } from "../connections/app-of.tsx";
import {
  canConnect,
  signInAgainTarget,
} from "../connections/connect-dialog.tsx";
import { useNoteOf } from "../connections/connector-row.tsx";
import { knownOf } from "../connections/integrations-data.ts";
import { integrationsOf, stateOf } from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";
import { nothingKnown, recommendedOf } from "../connections/recommended.ts";
import type { Known } from "../connections/recommended.ts";
import type { CoreConnection } from "../core-connection.ts";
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
  // ellipsis; words that end the row take at most half of it, a button
  // stays whole.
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
  /** Which of this opening's attempts it answers. */
  attempt: number;
  /** Whom it was read for: what the same person reads in another role, or through another core, isn't this. */
  core: CoreConnection;
  role: Identity["role"];
}

/** `read`, if it was read through `core` for someone in `role`. */
const readFor = (
  read: Read | undefined,
  core: CoreConnection,
  role: Identity["role"]
): Read | undefined =>
  read?.core === core && read.role === role ? read : undefined;

/**
 * The catalog, the person's connections and what the Connectors page
 * recommends from, as `last` is kept: a read that fails leaves what
 * `last` had of it.
 */
const readSetup = async (
  core: CoreConnection,
  identity: Identity,
  last: Read | undefined,
  attempt: number
): Promise<Read> => {
  const requests = loadFromCore(
    core,
    async (session) => await session.connections.appRequests()
  );
  const [catalog, connections, known] = await Promise.all([
    loadFromCore(core, async (session) => await session.connections.catalog()),
    loadFromCore(core, async (session) => await session.connections.list()),
    knownOf(core, identity, requests, last?.known),
  ]);
  return {
    entries: catalog.state === "ready" ? catalog.data.entries : last?.entries,
    connections:
      connections.state === "ready" ? connections.data : last?.connections,
    known,
    fresh: true,
    attempt,
    core,
    role: identity.role,
  };
};

/**
 * What the setup shows, read each time the dialog opens or the person
 * asks again (`readSetup`). `read` is `undefined` until the first comes;
 * `reading` while the newest is on its way. All of it is one person's, in
 * one role, through one core: the setup is drawn afresh for another
 * person (`FirstAccount`'s key), and what was read in another role or
 * through another core is neither shown nor kept.
 */
const useSetupRead = (open: boolean, identity: Identity) => {
  const core = useCore();
  const [read, setRead] = useState<Read>();
  const [attempt, setAttempt] = useState(0);
  // What came last, for a read that fails: kept beside the state, which an
  // effect must not read.
  const kept = useRef<Read>(undefined);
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
      const next = await readSetup(
        core,
        identity,
        readFor(kept.current, core, identity.role),
        attempt
      );
      if (!left) {
        kept.current = next;
        setRead(next);
      }
    };
    void load();
    return () => {
      left = true;
    };
  }, [open, core, identity, attempt]);
  const shown = readFor(read, core, identity.role);
  return {
    read: shown,
    reading: open && (shown?.fresh !== true || shown.attempt !== attempt),
    readAgain: () => {
      setAttempt((count) => count + 1);
    },
  };
};

/** Where an app stands for the person, at its row's end. */
type Stand =
  | { kind: "connect" }
  | { kind: "connected"; as: string }
  /** It needs this person to sign in to `again` once more. */
  | { kind: "signIn"; again: ListedConnection }
  /** It needs something else: the Connectors page's word for it. */
  | { kind: "note"; text: string };

/** The person's own account at an app that works. */
const own = (integration: Integration) =>
  integration.connections.find(
    ({ scope, status }) => scope === "personal" && status === "active"
  );

/**
 * Where an app stands for the person, by the rule its row on the
 * Connectors page reads (`appStateFor`), in that row's words
 * (`useNoteOf`): working, as the person's own account, else connected;
 * needing them, a sign-in again where they can sign in again themselves
 * (`signInAgainTarget`); else Connect. At a suite only the person's own
 * accounts count: a shared one never stands in for theirs.
 */
const useStandOf = (identity: Identity) => {
  const { t } = useLingui();
  const noteOf = useNoteOf(identity);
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
    const state = appStateFor(integration, identity);
    if (state === undefined) {
      return { kind: "connect" };
    }
    if (state === "works") {
      return {
        kind: "connected",
        as: own(integration)?.accountName ?? t`Connected`,
      };
    }
    const again =
      state === "reconnect"
        ? undefined
        : signInAgainTarget(integration, identity);
    if (again !== undefined) {
      return { kind: "signIn", again };
    }
    return { kind: "note", text: noteOf(integration, state)?.text ?? "" };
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
  // Words at the row's end take half of it at most; a button stays whole,
  // and the name gives way to it.
  const wordsEnd = stand.kind === "connected" || stand.kind === "note";
  let end: ReactNode;
  if (stand.kind === "connect") {
    end = (
      <Button
        aria-label={t`Connect ${app}`}
        onClick={() => {
          onConnect();
        }}
        shape="pill"
        size="xs"
        variant="outline"
      >
        {t`Connect`}
      </Button>
    );
  } else if (stand.kind === "signIn") {
    // One thing at the row's end: the button says what is wrong. Whole:
    // the name gives way first, so it needs no tooltip to show its words.
    end = (
      <Button
        aria-label={t`Sign in to ${app} again`}
        onClick={() => {
          onConnect(stand.again);
        }}
        shape="pill"
        size="xs"
        variant="outline"
      >
        {t`Sign in again`}
      </Button>
    );
  } else {
    end = (
      <Text color="muted" size="sm" truncate>
        {stand.kind === "connected" ? stand.as : stand.text}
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
      <ItemActions style={wordsEnd ? styles.end : undefined}>{end}</ItemActions>
    </Item>
  );
};

/** Its apps didn't load: one quiet line, and asking again. */
const NotLoaded = ({
  title,
  busy,
  again,
}: {
  title: string;
  /** Read again now: its button keeps focus, and waits. */
  busy: boolean;
  again: () => void;
}) => {
  const { t } = useLingui();
  return (
    <ItemGroup aria-label={title} separated>
      <Item size="xs">
        <ItemContent style={styles.words}>
          <Text color="muted" size="sm" style={styles.line} truncate>
            {t`This didn't load`}
          </Text>
        </ItemContent>
        <ItemActions>
          <Button
            onClick={again}
            shape="pill"
            size="xs"
            status={busy ? "loading" : "idle"}
            variant="outline"
          >
            {t`Try again`}
          </Button>
        </ItemActions>
      </Item>
    </ItemGroup>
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
  const { read, reading, readAgain } = useSetupRead(open, identity);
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
            {known === undefined && read !== undefined ? (
              <NotLoaded again={readAgain} busy={reading} title={apps} />
            ) : null}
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
