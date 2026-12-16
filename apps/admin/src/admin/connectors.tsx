/**
 * An organization's Connectors, set on the page as the product sets one:
 * how its connections stand in four figures, then what is still to
 * connect as rows (or a line saying there is nothing), the company's own
 * connections as a table (a card each on a phone), those that need a look
 * first, and its people's own counted by app. Once the lists are long, a
 * search finds an app in all of them, and a choice shows only what needs
 * a look (src/admin/connector-find.tsx). Only what its core's snapshot sends
 * (`integrations`): names only where the company's connections name who
 * connected them, people's own as counts. A company that hasn't signed
 * in has nothing connected; a core on an older release, or one whose
 * connect didn't answer, sends none, and the page says so. The apps it
 * asked Grasp to add are the admin's own record, shown either way.
 */
import type {
  AdminAppAsked,
  AdminConnection,
  AdminIntegrations,
} from "@grasp-os/shared/admin-snapshot";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { CableIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { Choice } from "./choice.tsx";
import {
  accessOf,
  appName,
  connectionWords,
  decidedByWords,
  needWords,
  neededApps,
} from "./connections.tsx";
import { findFrom, FindBar, matches, NoneFound } from "./connector-find.tsx";
import { appKey } from "./integrations-asked.ts";
import { useOrganization } from "./organization.tsx";
import { formatDate, formatList, plural } from "./words.ts";

const STACKED = "@media (width < 48rem)";

const styles = stylex.create({
  parts: { display: "flex", flexDirection: "column", gap: space["10"] },
  table: { display: { default: "block", [STACKED]: "none" } },
  cards: { display: { default: "none", [STACKED]: "block" } },
  app: { display: "grid", rowGap: space["1"] },
  quiet: {
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  badges: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
});

/** How a connection stands, as its Badge. */
const stateTones: Readonly<Record<AdminConnection["state"], BadgeVariant>> = {
  works: "success",
  again: "warning",
  stopped: "warning",
  unread: "default",
};

/** Who carries a connection's actions out, in a word. */
const throughWords: Readonly<Record<AdminConnection["source"], string>> = {
  // A core of a release before Composio was removed still reports it.
  composio: "Composio",
  native: "Grasp",
  http: "HTTP",
  connector: "Connector",
};

/** When it was connected, and by whom while they are a member. */
const connectedWords = (connection: AdminConnection): string => {
  const on = formatDate(connection.connectedAt);
  return connection.connectedBy === null
    ? on
    : `${on}, by ${connection.connectedBy}`;
};

/** What Grasp may do there, and whether its people see it. */
const accessWords = (connection: AdminConnection): string =>
  connection.hidden
    ? `${accessOf(connection)} · hidden from members`
    : accessOf(connection);

const connectionKey = (connection: AdminConnection): string =>
  `${connection.source}:${connection.provider}:${connection.connectedAt}`;

const StateBadge = ({ connection }: { connection: AdminConnection }) => (
  <Badge dot variant={stateTones[connection.state]}>
    {connectionWords[connection.state]}
  </Badge>
);

/** What the lists show: every row, or only what needs a look. */
type Show = "all" | "attention";

const showItems: readonly { value: Show; label: string }[] = [
  { value: "all", label: "All" },
  { value: "attention", label: "Needs attention" },
];

/** The order connections are listed in: what needs a look first, what works last. */
const stateOrder: Readonly<Record<AdminConnection["state"], number>> = {
  again: 0,
  stopped: 1,
  unread: 2,
  works: 3,
};

/** The company's connections, what needs a look first, each state in the order core sent it. */
const byState = (connected: readonly AdminConnection[]): AdminConnection[] =>
  connected.toSorted((a, b) => stateOrder[a.state] - stateOrder[b.state]);

/** What a connection is found by: its app, the account, who connected it, how it stands. */
const foundBy = (connection: AdminConnection): string[] => [
  appName(connection),
  accessOf(connection),
  connection.connectedBy ?? "",
  throughWords[connection.source],
  connectionWords[connection.state],
];

/** What is still to connect, as rows: what workflows need, what chats asked for, what it asked of Grasp. */
interface StillRows {
  apps: ReturnType<typeof neededApps>;
  requests: AdminIntegrations["requests"];
  asked: readonly AdminAppAsked[];
}

const stillCount = ({ apps, requests, asked }: StillRows): number =>
  apps.length + requests.length + asked.length;

/** Its connections in four figures: working, to sign in again, people's own, and still to connect. */
const Figures = ({
  integrations,
  still,
}: {
  integrations: AdminIntegrations;
  still: StillRows;
}) => {
  const { connected, personal } = integrations;
  const works = connected.filter(({ state }) => state === "works").length;
  const again = connected.filter(({ state }) => state === "again").length;
  const people = personal.reduce((sum, app) => sum + app.people, 0);
  const peopleAgain = personal.reduce((sum, app) => sum + app.again, 0);
  const toConnect = stillCount(still);
  const forWorkflows = still.apps.length;
  return (
    <StatGroup aria-label="Connection summary" columns={4}>
      <Stat
        change={`of ${connected.length} organization ${plural(connected.length, "connection", "connections")}`}
        label="Working"
        value={String(works)}
      />
      <Stat
        change={again > 0 ? "Organization member must reconnect" : ""}
        label="Needs sign-in"
        value={String(again)}
        variant={again > 0 ? "warning" : "default"}
      />
      <Stat
        change={
          peopleAgain > 0
            ? `${peopleAgain} ${plural(peopleAgain, "needs", "need")} to sign in again`
            : `${personal.length} ${plural(personal.length, "app", "apps")}`
        }
        label="Personal connections"
        value={String(people)}
        variant={peopleAgain > 0 ? "warning" : "default"}
      />
      <Stat
        change={
          forWorkflows > 0
            ? `${forWorkflows} ${plural(forWorkflows, "app", "apps")} blocking workflows`
            : ""
        }
        label="Still to connect"
        value={String(toConnect)}
        variant={forWorkflows > 0 ? "warning" : "default"}
      />
    </StatGroup>
  );
};

/** What a part says while what is asked finds none of its rows. */
const NoMatch = ({ onClear }: { onClear: () => void }) => (
  <NoneFound onClear={onClear}>No matching connections.</NoneFound>
);

/** The company's own connections: a table, and a card each on a phone. */
const Connected = ({
  all,
  connected,
  onClear,
}: {
  /** How many it has, before any search. */
  all: number;
  connected: readonly AdminConnection[];
  onClear: () => void;
}) => {
  let rows: ReactNode = (
    <>
      <div {...stylex.props(styles.table)}>
        <Table aria-label="Organization connections">
          <TableHeader>
            <TableRow>
              <TableHead>App</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Connected</TableHead>
              <TableHead align="end">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {connected.map((connection) => (
              <TableRow key={connectionKey(connection)}>
                <TableCell rowHeader wrap>
                  <span {...stylex.props(styles.app)}>
                    <span>{appName(connection)}</span>
                    <span {...stylex.props(styles.quiet)}>
                      {accessWords(connection)}
                    </span>
                  </span>
                </TableCell>
                <TableCell>{throughWords[connection.source]}</TableCell>
                <TableCell wrap>{connectedWords(connection)}</TableCell>
                <TableCell align="end">
                  <StateBadge connection={connection} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div {...stylex.props(styles.cards)}>
        <ItemGroup aria-labelledby="connected" separated>
          {connected.map((connection) => (
            <Item key={connectionKey(connection)}>
              <ItemContent>
                <ItemTitle>{appName(connection)}</ItemTitle>
                <ItemDescription>
                  {`${accessWords(connection)} · ${throughWords[connection.source]} · ${connectedWords(connection)}`}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <StateBadge connection={connection} />
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      </div>
    </>
  );
  if (all === 0) {
    rows = (
      <Empty align="start" size="sm">
        <EmptyHeader>
          <EmptyDescription>
            No apps connected yet beyond sign-in.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else if (connected.length === 0) {
    rows = <NoMatch onClear={onClear} />;
  }
  return (
    <Part aria-labelledby="connected">
      <SectionHeader
        description="Sign-in, document storage, and workflow apps for this organization. Connections needing attention appear first."
        id="connected"
        size="sm"
        title="Organization connections"
        variant="group"
      />
      {rows}
    </Part>
  );
};

/** Its people's own connections, counted by app: never who. */
const PeoplesOwn = ({
  all,
  personal,
  onClear,
}: {
  /** How many apps they connected, before any search. */
  all: number;
  personal: AdminIntegrations["personal"];
  onClear: () => void;
}) =>
  all === 0 ? null : (
    <Part aria-labelledby="own">
      <SectionHeader
        description="Counted by app. Member identities stay inside the organization’s Grasp workspace."
        id="own"
        size="sm"
        title="Personal connections"
        variant="group"
      />
      {personal.length === 0 ? (
        <NoMatch onClear={onClear} />
      ) : (
        <KeyValueList
          divided
          items={personal.map((app) => ({
            id: `${app.source}:${app.provider}`,
            label: appName(app),
            value: (
              <span {...stylex.props(styles.badges)}>
                {`${app.people} ${plural(app.people, "person", "people")}`}
                {app.again > 0 ? (
                  <Badge variant="warning">{`${app.again} ${plural(app.again, "needs", "need")} sign-in`}</Badge>
                ) : null}
              </span>
            ),
          }))}
          orientation="horizontal"
        />
      )}
    </Part>
  );

/**
 * The apps the company asked Grasp to add, as Grasp's catalog doesn't
 * have them: each a row to it on Apps asked for, which lists it once for
 * every company that asked.
 */
const AskedRows = ({ asked }: { asked: readonly AdminAppAsked[] }) =>
  asked.map((app) => (
    <Item asChild key={app.id}>
      <Link search={{ app: appKey(app.name) }} to="/connectors">
        <ItemContent>
          <ItemTitle>{app.name}</ItemTitle>
          <ItemDescription>
            {`Requested from Grasp on ${formatDate(app.askedAt)}. Not in the catalog yet.`}
          </ItemDescription>
        </ItemContent>
      </Link>
    </Item>
  ));

/** The apps it asked Grasp to add, while nothing else of its connections is known. */
const AskedOfGrasp = ({ asked }: { asked: readonly AdminAppAsked[] }) =>
  asked.length === 0 ? null : (
    <Part aria-labelledby="asked">
      <SectionHeader
        id="asked"
        size="sm"
        title="Requested from Grasp"
        variant="group"
      />
      <ItemGroup aria-labelledby="asked" separated>
        <AskedRows asked={asked} />
      </ItemGroup>
    </Part>
  );

/**
 * What the workflows need that isn't connected, what chats asked for that
 * waits on a decision, and the apps it asked Grasp to add: a row each,
 * or a line saying nothing is left.
 */
const StillToConnect = ({
  all,
  still,
  onClear,
}: {
  /** How many rows it has, before any search. */
  all: number;
  still: StillRows;
  onClear: () => void;
}) => {
  const { apps, requests, asked } = still;
  let rows: ReactNode = (
    <ItemGroup aria-labelledby="still" separated>
      {apps.map((app) => (
        <Item key={app.key}>
          <ItemContent>
            <ItemTitle>{app.name}</ItemTitle>
            <ItemDescription>{`Needed by ${formatList(app.workflows)}`}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Badge variant="warning">{needWords[app.state]}</Badge>
          </ItemActions>
        </Item>
      ))}
      {requests.map((request) => (
        <Item
          key={`${request.source}:${request.provider}:${request.decidedBy}`}
        >
          <ItemContent>
            <ItemTitle>{appName(request)}</ItemTitle>
            <ItemDescription>
              {`Requested in ${request.waiting} ${plural(request.waiting, "chat", "chats")} since ${formatDate(request.since)}, waiting on ${decidedByWords[request.decidedBy]}`}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Badge variant="outline">Requested</Badge>
          </ItemActions>
        </Item>
      ))}
      <AskedRows asked={asked} />
    </ItemGroup>
  );
  if (all === 0) {
    rows = (
      <Empty align="start" size="sm">
        <EmptyHeader>
          <EmptyDescription>
            Every app needed by workflows is connected.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else if (stillCount(still) === 0) {
    rows = <NoMatch onClear={onClear} />;
  }
  return (
    <Part aria-labelledby="still">
      <SectionHeader
        description="Apps that workflows or chats need but are not connected yet."
        id="still"
        size="sm"
        title="Still to connect"
        variant="group"
      />
      {rows}
    </Part>
  );
};

/**
 * Its figures and parts, what is still to connect first; once its lists
 * hold `findFrom` rows or more, a search over all of them and a choice
 * to show only what needs a look.
 */
const Reported = ({
  integrations,
  asked,
}: {
  integrations: AdminIntegrations;
  asked: readonly AdminAppAsked[];
}) => {
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<Show>("all");
  const clear = () => {
    setQuery("");
    setShow("all");
  };
  const still: StillRows = {
    apps: neededApps(integrations.needed),
    requests: integrations.requests,
    asked,
  };
  const connected = byState(integrations.connected);
  const total =
    connected.length + integrations.personal.length + stillCount(still);
  const attention = show === "attention";
  const found: StillRows = {
    apps: still.apps.filter((app) =>
      matches(query, [app.name, needWords[app.state], ...app.workflows])
    ),
    requests: still.requests.filter((request) =>
      matches(query, [appName(request), decidedByWords[request.decidedBy]])
    ),
    asked: still.asked.filter((app) => matches(query, [app.name])),
  };
  const foundConnected = connected.filter(
    (connection) =>
      (!attention || connection.state !== "works") &&
      matches(query, foundBy(connection))
  );
  const foundPersonal = integrations.personal.filter(
    (app) => (!attention || app.again > 0) && matches(query, [appName(app)])
  );
  const shown =
    foundConnected.length + foundPersonal.length + stillCount(found);
  return (
    <div {...stylex.props(styles.parts)}>
      <Figures integrations={integrations} still={still} />
      {total < findFrom ? null : (
        <FindBar
          label="Find an app"
          noun={["row", "rows"]}
          onQuery={setQuery}
          placeholder="Search by app, workflow, or person"
          query={query}
          shown={shown}
          total={total}
        >
          <Choice
            items={showItems}
            label="Show"
            onValueChange={(value) => {
              setShow(value === "attention" ? "attention" : "all");
            }}
            value={show}
          />
        </FindBar>
      )}
      <StillToConnect all={stillCount(still)} onClear={clear} still={found} />
      <Connected
        all={connected.length}
        connected={foundConnected}
        onClear={clear}
      />
      <PeoplesOwn
        all={integrations.personal.length}
        onClear={clear}
        personal={foundPersonal}
      />
    </div>
  );
};

/**
 * The Connectors page: before the company signed in, nothing; from a core
 * that doesn't report them, why; else its figures and parts.
 */
export const Connectors = () => {
  const { view, admin } = useOrganization();
  const { integrations, asked } = admin.snapshot;
  if (view.state.client === "none" || integrations === null) {
    const none = view.state.client === "none";
    return (
      <div {...stylex.props(styles.parts)}>
        <Empty>
          <EmptyHeader>
            <EmptyMedia icon={CableIcon} variant="icon" />
            <EmptyTitle level={2}>
              {none ? "Nothing connected yet" : "Connections are not reported"}
            </EmptyTitle>
            <EmptyDescription>
              {none
                ? "This organization starts by configuring sign-in during onboarding. Other apps can be connected once team leads are named. Waiting on the organization admin."
                : "This workspace may need an update to report app connections."}
            </EmptyDescription>
          </EmptyHeader>
          {none ? null : (
            <EmptyContent>
              <Button asChild size="sm" variant="outline">
                <Link
                  to="/organizations/$clientId/setup"
                  params={{ clientId: admin.client.id }}
                  search={{ tab: "releases" }}
                >
                  Check release in Setup
                </Link>
              </Button>
            </EmptyContent>
          )}
        </Empty>
        <AskedOfGrasp asked={asked} />
      </div>
    );
  }
  return <Reported asked={asked} integrations={integrations} />;
};
