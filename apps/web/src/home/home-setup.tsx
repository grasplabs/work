import type { ListedConnection } from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemStatusMark,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
} from "@grasp-os/ui/components/popover";
import { useLingui } from "@lingui/react/macro";

import { signInAgainTarget } from "../connections/connect-dialog.tsx";
import { aboutOf } from "../connections/integration-facts.ts";
import type { Integration } from "../connections/integrations.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";

// Home's setup, in a popover on its button (first-account.tsx): the work
// accounts offered to the person, each one row to press, which hands on to
// the app's own ConnectDialog. The rows are there at once, as Home read
// them, with the person's own accounts as first-account.tsx last read them.

/** What a work account brings to Home. */
const useSuiteLine = () => {
  const { t } = useLingui();
  return (suite: Integration): string | undefined => {
    if (suite.id === "microsoft") {
      return t`Outlook & calendar`;
    }
    return suite.id === "google" ? t`Gmail & calendar` : aboutOf(suite);
  };
};

/** One work account: a row to press, or said as connected. */
const AccountRow = ({
  suite,
  identity,
  onConnect,
}: {
  /** With the person's own accounts at it. */
  suite: Integration;
  identity: Identity;
  onConnect: (again?: ListedConnection) => void;
}) => {
  const { t } = useLingui();
  const lineOf = useSuiteLine();
  const { id, name, logo } = suite;
  const again = signInAgainTarget(suite, identity);
  const media = (
    <ItemMedia align="center">
      <ProviderMark id={id} logo={logo} name={name} />
    </ItemMedia>
  );
  if (
    again === undefined &&
    suite.connections.some(({ status }) => status === "active")
  ) {
    return (
      <Item
        size="sm"
        status="complete"
        statusText={t({ message: "connected", context: "setup" })}
        variant="outline"
      >
        {media}
        <ItemContent>
          <ItemTitle>{name}</ItemTitle>
          <ItemDescription>{t`Connected`}</ItemDescription>
        </ItemContent>
        <ItemStatusMark />
      </Item>
    );
  }
  return (
    <Item
      onClick={() => {
        onConnect(again);
      }}
      size="sm"
      variant="outline"
    >
      {media}
      <ItemContent>
        <ItemTitle>{name}</ItemTitle>
        <ItemDescription>
          {again === undefined ? lineOf(suite) : t`Sign in again`}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
};

export const HomeSetup = ({
  identity,
  suites,
  connections,
  handedOn,
  onConnect,
}: {
  identity: Identity;
  /** The work accounts offered to the person, as Home read them. */
  suites: readonly Integration[];
  /** Every connection the person sees; none while unread, or when the read failed. */
  connections: readonly ListedConnection[];
  /** An app was chosen: its ConnectDialog takes focus from here. */
  handedOn: boolean;
  /** Connect `integration`, or sign in to `again` once more. */
  onConnect: (integration: Integration, again?: ListedConnection) => void;
}) => {
  const { t } = useLingui();
  const title =
    suites.length === 1
      ? t`Connect your work account`
      : t`Choose your work account`;
  // Only the person's own: a shared account never stands in for theirs. With
  // none read, every row is there to connect, which core checks again.
  const own = connections.filter(
    ({ scope, status }) => scope === "personal" && status !== "disconnected"
  );
  return (
    <PopoverContent finalFocus={handedOn ? "none" : undefined}>
      <PopoverHeader>
        <PopoverTitle>{title}</PopoverTitle>
      </PopoverHeader>
      <ItemGroup aria-label={title}>
        {suites.map((suite) => {
          const current = {
            ...suite,
            connections: own.filter(
              ({ source, provider }) =>
                source === suite.source && provider === suite.id
            ),
          };
          return (
            <AccountRow
              key={suite.key}
              identity={identity}
              onConnect={(again) => {
                onConnect(current, again);
              }}
              suite={current}
            />
          );
        })}
      </ItemGroup>
    </PopoverContent>
  );
};
