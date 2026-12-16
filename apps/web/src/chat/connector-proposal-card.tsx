import type { ChatConnectionProposal } from "@grasp-os/shared/connect";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { ArrowRightIcon, CircleCheckIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";

import {
  ConnectorForm,
  useConnectorForm,
} from "../connections/connector-form.tsx";
import { integrationKey } from "../connections/integrations.ts";

// Inline chat cards for adding a custom MCP server or connecting an offered
// app from Grasp's web chat (`proposeAddMcp` / `proposeConnectApp`).
//
// Nothing is registered automatically: for a new custom MCP server, the card
// displays the exact name and server URL, and any sign-in the proposal fills
// in (editable before confirming), asks the server for what is still missing
// (`connector-form.tsx`) and calls `session.connections.addConnector` only when the
// signed-in admin explicitly clicks Add MCP. Once added, it flips to an
// Added state linking straight to `/connectors/connector:<id>`.

type AddMcpProposal = Extract<ChatConnectionProposal, { kind: "add_mcp" }>;
type ExistingMcpProposal = Extract<
  ChatConnectionProposal,
  { kind: "existing_mcp" }
>;
type ConnectAppProposal = Extract<
  ChatConnectionProposal,
  { kind: "connect_app" }
>;

const styles = stylex.create({
  headerRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
});

/** Shown once the admin has added the custom MCP server from the card. */
const AddedMcpCard = ({
  id,
  name,
  url,
}: {
  id: string;
  name: string;
  url: string;
}) => {
  const { t } = useLingui();
  return (
    <Card asChild>
      <section aria-label={t`Custom MCP added`}>
        <CardHeader>
          <div {...stylex.props(styles.headerRow)}>
            <CardTitle>{name}</CardTitle>
            <Badge icon={CircleCheckIcon} variant="success">
              {t`Added`}
            </Badge>
          </div>
          <CardDescription>
            {t`This MCP server is now in your catalog. Connect it on its page to start using its tools.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <KeyValueList
            items={[
              {
                id: "url",
                label: t`Server URL`,
                value: url,
                mono: true,
              },
            ]}
          />
        </CardContent>
        <CardFooter>
          <Button asChild>
            <Link
              params={{ integration: integrationKey("connector", id) }}
              to="/connectors/$integration"
            >
              {t`Connect ${name}`}
              <Icon icon={ArrowRightIcon} />
            </Link>
          </Button>
        </CardFooter>
      </section>
    </Card>
  );
};

/** Admin confirmation card for adding a custom MCP server by URL. */
const AddMcpCard = ({ proposal }: { proposal: AddMcpProposal }) => {
  const { t } = useLingui();
  const formId = useId();
  const router = useRouter();
  const navigate = useNavigate();
  const { auth } = proposal;
  const [added, setAdded] = useState<{
    id: string;
    name: string;
    url: string;
  }>();
  const form = useConnectorForm(
    {
      name: proposal.name,
      url: proposal.url,
      companyNetwork: proposal.companyNetwork === true,
      kind: auth.kind,
      header: auth.kind === "header" ? auth.header : "",
      clientId: auth.kind === "oauth" ? (auth.clientId ?? "") : "",
      clientSecret: "",
    },
    (id, { name, url }) => {
      setAdded({ id, name, url });
      void router.invalidate();
    }
  );

  if (added !== undefined) {
    return <AddedMcpCard id={added.id} name={added.name} url={added.url} />;
  }

  return (
    <Card asChild>
      <section aria-label={t`Add a custom MCP`}>
        <CardHeader>
          <div {...stylex.props(styles.headerRow)}>
            <CardTitle>{t`Add a custom MCP`}</CardTitle>
            {form.typed.companyNetwork ? (
              <Badge variant="secondary">{t`Company network`}</Badge>
            ) : null}
          </div>
          <CardDescription>
            {t`Check the name and the server URL. Nothing is added until you click Add MCP.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ConnectorForm
            form={form}
            id={formId}
            onOpenExisting={(id) => {
              void navigate({
                to: "/connectors/$integration",
                params: { integration: integrationKey("connector", id) },
              });
            }}
          />
        </CardContent>
        <CardFooter>
          <Button
            disabled={form.busy}
            form={formId}
            status={form.busy ? "loading" : "idle"}
            type="submit"
          >
            {t`Add MCP`}
          </Button>
        </CardFooter>
      </section>
    </Card>
  );
};

/** Card for an MCP server URL that is already present in the catalog. */
const ExistingMcpCard = ({ proposal }: { proposal: ExistingMcpProposal }) => {
  const { t } = useLingui();
  const { name } = proposal;
  let description = t`This MCP server is already in your catalog. Open its page to connect it.`;
  if (proposal.connected) {
    description = t`This MCP server is already added and connected.`;
  } else if (!proposal.offered) {
    description = t`This MCP server is already in your catalog, though it is currently hidden.`;
  }
  return (
    <Card asChild>
      <section aria-label={t`${name} is already added`}>
        <CardHeader>
          <div {...stylex.props(styles.headerRow)}>
            <CardTitle>{t`${name} is already added`}</CardTitle>
            {proposal.connected ? (
              <Badge icon={CircleCheckIcon} variant="success">
                {t`Connected`}
              </Badge>
            ) : (
              <Badge variant="secondary">{t`In catalog`}</Badge>
            )}
          </div>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent>
          <KeyValueList
            items={[
              {
                id: "url",
                label: t`Server URL`,
                value: proposal.url,
                mono: true,
              },
            ]}
          />
        </CardContent>
        <CardFooter>
          <Button asChild>
            <Link
              params={{
                integration: integrationKey("connector", proposal.id),
              }}
              to="/connectors/$integration"
            >
              {proposal.connected ? t`Open ${name}` : t`Open and connect`}
              <Icon icon={ArrowRightIcon} />
            </Link>
          </Button>
        </CardFooter>
      </section>
    </Card>
  );
};

/** Card linking straight to an offered catalog app's connector page. */
const ConnectAppCard = ({ proposal }: { proposal: ConnectAppProposal }) => {
  const { t } = useLingui();
  const { name } = proposal;
  let description = t`Open its page to check how this app is connected for your organization.`;
  if (proposal.connected) {
    description = t`Open its page to manage accounts, permissions, or tools.`;
  } else if (!proposal.offered) {
    description = t`This app is currently hidden from the catalog. Open its page to manage its availability.`;
  } else if (proposal.canConnect) {
    description = t`Open its page to sign in and connect it to Grasp.`;
  }
  const title = proposal.connected
    ? t`${name} is connected`
    : t`Connect ${name}`;
  return (
    <Card asChild>
      <section aria-label={title}>
        <CardHeader>
          <div {...stylex.props(styles.headerRow)}>
            <CardTitle>{title}</CardTitle>
            {proposal.connected ? (
              <Badge icon={CircleCheckIcon} variant="success">
                {t`Connected`}
              </Badge>
            ) : null}
          </div>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardFooter>
          <Button asChild>
            <Link
              params={{
                integration: integrationKey(proposal.source, proposal.id),
              }}
              to="/connectors/$integration"
            >
              {proposal.connected || !proposal.canConnect
                ? t`Open ${name}`
                : t`Connect ${name}`}
              <Icon icon={ArrowRightIcon} />
            </Link>
          </Button>
        </CardFooter>
      </section>
    </Card>
  );
};

/** Inline chat card for adding a custom MCP server or connecting an app. */
export const ConnectorProposalCard = ({
  proposal,
}: {
  proposal: ChatConnectionProposal;
}) => {
  if (proposal.kind === "add_mcp") {
    return <AddMcpCard proposal={proposal} />;
  }
  if (proposal.kind === "existing_mcp") {
    return <ExistingMcpCard proposal={proposal} />;
  }
  return <ConnectAppCard proposal={proposal} />;
};
