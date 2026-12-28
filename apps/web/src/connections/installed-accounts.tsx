import type {
  InstalledAccount,
  InstalledAccounts as Installed,
  ListedConnection,
} from "@grasp-os/shared/connections";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import type { CoreConnection } from "../core-connection.ts";
import type { Session } from "../core.ts";
import { ErrorText } from "../error-text.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { goTo } from "./connect-dialog.tsx";
import { mayDisconnect } from "./connection-list.tsx";
import { connectionLabel } from "./integrations.ts";
import type { Integration } from "./integrations.ts";
import { SectionCard } from "./section-card.tsx";

// Where Grasp's app at a connection's vendor is installed, on the app's
// settings, for whoever manages the connection (its owner, or an admin
// for a shared one): some vendors' apps reach only the accounts an owner
// there installed them on (connect's installations.ts). Core reads it from
// the vendor when the page asks, with the connection's own token, which
// never leaves connect; nothing is kept. Each account shows its name as
// plain text, whether it is an organization or a personal account, whether
// the app reaches everything in it or only what was selected, and whether
// it is suspended. One button sends the person to the vendor's install
// page, and back here through the same way back as connecting, to add or
// change where it is installed. A connection whose built-in lists no
// accounts, or for which the deployment names no install page, shows
// nothing.

const styles = stylex.create({
  // What the card says besides its rows, on the rows' inset.
  note: {
    marginInline: space.tableCellInline,
    marginBlock: space["3"],
  },
  // A notice across the card, on the rows' inset: at its own full width
  // the inset would push it past the card's edge.
  alert: {
    width: "auto",
    marginInline: space.tableCellInline,
    marginBlock: space["2"],
  },
  reading: {
    display: "flex",
    alignItems: "center",
    columnGap: space["2"],
    paddingInline: space.tableCellInline,
    paddingBlock: space["3"],
  },
});

/** What reading the accounts from core came to. */
type AccountsRead =
  | { state: "loading" }
  /** The page shows nothing of it: core answered null. */
  | { state: "none" }
  | { state: "unread" }
  | {
      state: "ready";
      accounts: InstalledAccount[];
      more: number;
    };

/**
 * The accounts of `connectionId`, or why not. Outside the components, as
 * the React Compiler can't compile `try`. Core refusing to say shows
 * nothing, as where it says there is nothing to show: only the vendor's
 * answer failing is said, as unread.
 */
const readAccounts = async (
  core: CoreConnection,
  connectionId: string
): Promise<AccountsRead> => {
  let installed: Installed | null;
  try {
    installed = await core.withSession(
      async (session: Session) =>
        await session.connections.installedAccounts(connectionId),
      undefined,
      { repeatable: true }
    );
  } catch {
    return { state: "none" };
  }
  if (installed === null) {
    return { state: "none" };
  }
  return installed.read
    ? { state: "ready", accounts: installed.accounts, more: installed.more }
    : { state: "unread" };
};

/** What was read of which connection, on which attempt. */
interface Answer {
  connectionId: string;
  attempt: number;
  read: AccountsRead;
}

/**
 * The accounts of `connectionId`, and a way to read them again: each read,
 * the first and every one after, is the effect's, so an answer that comes
 * once the page left, or after a newer read began, is never shown.
 */
const useAccounts = (
  connectionId: string
): { read: AccountsRead; reload: () => void } => {
  const core = useCore();
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<Answer | undefined>();
  useEffect(() => {
    let left = false;
    const load = async (): Promise<void> => {
      const read = await readAccounts(core, connectionId);
      if (!left) {
        setAnswer({ connectionId, attempt, read });
      }
    };
    void load();
    return () => {
      left = true;
    };
  }, [core, connectionId, attempt]);
  const current =
    answer?.connectionId === connectionId && answer.attempt === attempt;
  return {
    read: current ? answer.read : { state: "loading" },
    reload: () => {
      setAttempt((last) => last + 1);
    },
  };
};

/**
 * `accounts` with a key each that no other has, though a vendor may list
 * one name twice.
 */
const keyed = (
  accounts: InstalledAccount[]
): { key: string; account: InstalledAccount }[] => {
  const seen = new Map<string, number>();
  return accounts.map((account) => {
    const before = seen.get(account.name) ?? 0;
    seen.set(account.name, before + 1);
    return { key: `${before}:${account.name}`, account };
  });
};

/** One account Grasp's app is installed on, as its vendor `app` lists it. */
const AccountRow = ({
  account,
  app,
}: {
  account: InstalledAccount;
  app: string;
}) => {
  const { t } = useLingui();
  let line: string | undefined;
  if (account.suspended) {
    line = t({
      message: `Suspended at ${app}. Grasp's app reaches nothing in it until it is unsuspended there.`,
      comment:
        "Under an account Grasp's app is installed on at an app; app is the app's name.",
    });
  } else if (account.reach === "all") {
    line = t`Grasp's app reaches everything in it.`;
  } else if (account.reach === "selected") {
    line = t`Grasp's app reaches only what was selected in it.`;
  }
  let kind: string | undefined;
  if (account.kind === "organization") {
    kind = t`Organization`;
  } else if (account.kind === "personal") {
    kind = t`Personal account`;
  }
  return (
    <Item size="xs">
      <ItemContent>
        {/* The vendor's name for it, as text alone. */}
        <ItemTitle>{account.name}</ItemTitle>
        {line === undefined ? null : <ItemDescription>{line}</ItemDescription>}
      </ItemContent>
      {kind === undefined && !account.suspended ? null : (
        <ItemActions>
          {kind === undefined ? null : (
            <Badge variant="secondary">{kind}</Badge>
          )}
          {account.suspended ? (
            <Badge variant="warning">{t`Suspended`}</Badge>
          ) : null}
        </ItemActions>
      )}
    </Item>
  );
};

/**
 * Where Grasp's app at `integration`'s vendor is installed for
 * `connection`, on a card of its own; nothing where its page shows none of
 * it.
 */
const ConnectionInstalls = ({
  connection,
  integration,
  several,
}: {
  connection: ListedConnection;
  integration: Integration;
  /** The app has several connections: the card names this one. */
  several: boolean;
}) => {
  const { t } = useLingui();
  const { read, reload } = useAccounts(connection.id);
  const action = useCoreAction();
  const app = integration.name;
  const label = connectionLabel(connection, integration);
  if (read.state === "none") {
    return null;
  }
  const change = (
    <Button
      disabled={action.busy || read.state === "loading"}
      onClick={() => {
        void (async () => {
          goTo(
            await action.run(
              async (session) =>
                await session.connections.startInstall({
                  connectionId: connection.id,
                  returnTo: `/connectors/${integration.key}?tab=settings`,
                })
            )
          );
        })();
      }}
      size="xs"
      variant="outline"
    >
      {t`Change where it's installed`}
    </Button>
  );
  const body = (): ReactNode => {
    if (read.state === "loading") {
      return (
        <div {...stylex.props(styles.reading)}>
          <Spinner aria-label={t`Reading where Grasp's app is installed`} />
          <Text color="muted" size="sm">
            {t`Asking ${app} where Grasp's app is installed…`}
          </Text>
        </div>
      );
    }
    if (read.state === "unread") {
      return (
        <Alert style={styles.alert} variant="warning">
          <AlertDescription>
            {t({
              message: `${app} couldn't tell Grasp where its app is installed right now.`,
              comment: "app is the app's name.",
            })}
          </AlertDescription>
          <AlertAction>
            <Button onClick={reload} size="xs" variant="outline">
              {t`Try again`}
            </Button>
          </AlertAction>
        </Alert>
      );
    }
    if (read.accounts.length === 0 && read.more === 0) {
      return (
        <Text color="muted" size="sm" style={styles.note}>
          {t({
            message: `Grasp's app isn't installed on any account at ${app} that this connection reaches. If you asked an owner there to install it, it shows here once they approve.`,
            comment: "app is the app's name.",
          })}
        </Text>
      );
    }
    const { more } = read;
    return (
      <>
        {/* None the vendor listed could be shown: only how many there are. */}
        {read.accounts.length === 0 ? null : (
          <ItemGroup
            aria-label={t`Accounts at ${app} where Grasp's app is installed`}
            separated
          >
            {keyed(read.accounts).map(({ key, account }) => (
              <AccountRow account={account} app={app} key={key} />
            ))}
          </ItemGroup>
        )}
        {more === 0 ? null : (
          <Text color="muted" size="sm" style={styles.note}>
            {t`${plural(more, { one: `${app} lists # more account that isn't shown here.`, other: `${app} lists # more accounts that aren't shown here.` })}`}
          </Text>
        )}
      </>
    );
  };
  return (
    <SectionCard
      actions={change}
      description={t`Grasp's app reaches only the accounts at ${app} it is installed on.`}
      flush
      title={
        several
          ? t`Where Grasp's app is installed for ${label}`
          : t`Where Grasp's app is installed`
      }
    >
      {body()}
      {action.failure === undefined ? null : (
        <div {...stylex.props(styles.note)}>
          <ErrorText>{action.failure}</ErrorText>
        </div>
      )}
    </SectionCard>
  );
};

/**
 * Where Grasp's app at `integration`'s vendor is installed, for each of its
 * connections that works and that `identity` manages (`mayDisconnect`):
 * core and connect check that again, and read nothing for anyone else.
 */
export const InstalledAccounts = ({
  integration,
  identity,
}: {
  integration: Integration;
  identity: Identity;
}) => {
  const managed = integration.connections.filter(
    (connection) =>
      connection.source === "connector" &&
      connection.status === "active" &&
      mayDisconnect(connection, identity)
  );
  return managed.map((connection) => (
    <ConnectionInstalls
      connection={connection}
      integration={integration}
      key={connection.id}
      several={integration.connections.length > 1}
    />
  ));
};
