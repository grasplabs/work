/**
 * The apps the companies asked Grasp to add, as Grasp's catalog doesn't
 * have them, for every organization at once (`askedApps`): each app once,
 * with how many companies asked, who and when. A row opens it (`?app=`),
 * listing each company that asked with a link to its integrations. Once
 * the list is long, a search finds an app or a company, and it can be put
 * in another order (src/admin/connector-find.tsx).
 */
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link } from "@grasp-os/ui/components/link";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@grasp-os/ui/components/sheet";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import type { ListedAdmin } from "../clients/admin.ts";
import { AdminsLoading, WithAdmins } from "./admins.tsx";
import { Choice } from "./choice.tsx";
import { findFrom, FindBar, NoneFound } from "./connector-find.tsx";
import { DataRows } from "./data-rows.tsx";
import type { DataColumn, RowLook } from "./data-rows.tsx";
import { askedApps } from "./integrations-asked.ts";
import type { AskedApp } from "./integrations-asked.ts";
import { AdminPage } from "./page.tsx";
import { matches } from "./search-words.ts";
import type { Deferred } from "./settled.tsx";
import { formatDate, formatList } from "./words.ts";

const styles = stylex.create({
  cell: { display: "flex", flexDirection: "column", gap: space["1"] },
});

/** The companies that asked for an app, by name. */
const askedByOf = (app: AskedApp): string =>
  formatList(app.asks.map((ask) => ask.orgName));

/** Who asked for an app, over when it was first asked for. */
const AskedBy = ({ app }: { app: AskedApp }) => (
  <span {...stylex.props(styles.cell)}>
    <span>{askedByOf(app)}</span>
    <Text as="span" color="muted" size="xs">
      {`First requested on ${formatDate(app.asks[0]?.on ?? "")}`}
    </Text>
  </span>
);

const appColumns: DataColumn<AskedApp>[] = [
  {
    id: "companies",
    head: "Organizations",
    cell: (app) => String(app.asks.length),
  },
  {
    id: "asked",
    head: "Requested by",
    cell: (app) => <AskedBy app={app} />,
    wrap: true,
  },
];

/** The orders the list is put in: most asked (as `askedApps` gives it), newest ask, or by name. */
type Order = "most" | "newest" | "name";

const orderItems: readonly { value: Order; label: string }[] = [
  { value: "most", label: "Most requested first" },
  { value: "newest", label: "Newest request first" },
  { value: "name", label: "By name" },
];

/** When an app was last asked for. */
const lastAsked = (app: AskedApp): string => app.asks.at(-1)?.on ?? "";

/** `apps` in `order`. */
const ordered = (apps: readonly AskedApp[], order: Order): AskedApp[] => {
  if (order === "newest") {
    return apps.toSorted((a, b) => lastAsked(b).localeCompare(lastAsked(a)));
  }
  return order === "name"
    ? apps.toSorted((a, b) => a.name.localeCompare(b.name, "en"))
    : [...apps];
};

/** A row and a card open the app in its sheet. */
const appLink = (app: AskedApp, look: RowLook) => (
  <RouterLink
    {...look}
    aria-label={`Open ${app.name}`}
    search={{ app: app.key }}
    to="/connectors"
  />
);

const appName = (app: AskedApp): string => app.name;

const appKeyOf = (app: AskedApp): string => app.key;

/** Every app asked for, one row each (a card on a phone), in the order given. */
const AppTable = ({ apps }: { apps: readonly AskedApp[] }) => (
  <DataRows
    columns={appColumns}
    label="Apps asked for"
    link={appLink}
    name={appName}
    nameHead="App"
    rowKey={appKeyOf}
    rows={apps}
  />
);

/** The app open in its sheet, when `open` names one asked for: each company that asked. */
const AppSheet = ({
  apps,
  open,
}: {
  apps: readonly AskedApp[];
  open: string | undefined;
}) => {
  const navigate = useNavigate({ from: "/connectors" });
  const shown = apps.find((app) => app.key === open);
  return (
    <Sheet
      onOpenChange={(next) => {
        if (!next) {
          void navigate({ search: {}, replace: true });
        }
      }}
      open={shown !== undefined}
    >
      <SheetContent size="lg">
        {shown === undefined ? null : (
          <>
            <SheetHeader>
              <SheetTitle>{shown.name}</SheetTitle>
              <SheetDescription>
                Organizations that requested this app and when.
              </SheetDescription>
            </SheetHeader>
            <SheetBody>
              <ItemGroup>
                {shown.asks.map((ask) => (
                  <Item key={ask.org} size="sm">
                    <ItemContent>
                      <ItemTitle>
                        <Link asChild variant="plain">
                          <RouterLink
                            params={{ clientId: ask.org }}
                            to="/organizations/$clientId/connectors"
                          >
                            {ask.orgName}
                          </RouterLink>
                        </Link>
                      </ItemTitle>
                      <ItemDescription>{`Requested on ${formatDate(ask.on)}`}</ItemDescription>
                    </ItemContent>
                  </Item>
                ))}
              </ItemGroup>
            </SheetBody>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
};

/** Where the table goes, while nothing is asked for. */
const NothingAsked = () => (
  <Empty>
    <EmptyHeader>
      <EmptyMedia illustration="nothing" />
      <EmptyTitle>No apps requested yet</EmptyTitle>
      <EmptyDescription>
        When an organization requests an app Grasp does not support yet, it
        appears here with the organizations that requested it.
      </EmptyDescription>
    </EmptyHeader>
  </Empty>
);

const appsTitle = "Apps asked for";
const appsAbout =
  "Apps organizations requested that Grasp does not support yet. Each app is listed once.";

/**
 * Every app asked for, and once there are `findFrom` or more, a search by
 * app or company and the order they are listed in.
 */
const FoundApps = ({ apps }: { apps: readonly AskedApp[] }) => {
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState<Order>("most");
  if (apps.length < findFrom) {
    return <AppTable apps={apps} />;
  }
  const found = ordered(
    apps.filter((app) =>
      matches(query, [app.name, ...app.asks.map((ask) => ask.orgName)])
    ),
    order
  );
  return (
    <>
      <FindBar
        label="Find an app or organization"
        noun={["app", "apps"]}
        onQuery={setQuery}
        placeholder="Search by app or organization"
        query={query}
        shown={found.length}
        total={apps.length}
      >
        <Choice
          items={orderItems}
          label="Sort"
          onValueChange={(value) => {
            setOrder(
              orderItems.find((item) => item.value === value)?.value ?? "most"
            );
          }}
          value={order}
        />
      </FindBar>
      {found.length === 0 ? (
        <NoneFound
          onClear={() => {
            setQuery("");
          }}
        >
          No matching apps or organizations.
        </NoneFound>
      ) : (
        <AppTable apps={found} />
      )}
    </>
  );
};

/** The page: the apps asked for, and the one open. */
const AppsAskedPage = ({
  admins,
  open,
}: {
  admins: readonly ListedAdmin[];
  open: string | undefined;
}) => {
  const apps = askedApps(admins);
  return (
    <AdminPage description={appsAbout} title={appsTitle}>
      {apps.length > 0 ? <FoundApps apps={apps} /> : <NothingAsked />}
      <AppSheet apps={apps} open={open} />
    </AdminPage>
  );
};

/** The page, once the apps every company asked for are in: its title at once. */
export const AppsAsked = ({
  admins,
  open,
}: {
  admins: Deferred<ListedAdmin[] | null> | undefined;
  open: string | undefined;
}) => (
  <WithAdmins
    admins={admins}
    fallback={
      <AdminPage description={appsAbout} title={appsTitle}>
        <AdminsLoading />
      </AdminPage>
    }
  >
    {(read) => <AppsAskedPage admins={read} open={open} />}
  </WithAdmins>
);
