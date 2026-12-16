import type { ChatConnectionProposal } from "@grasp-os/shared/connect";
import { Button } from "@grasp-os/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@grasp-os/ui/components/sheet";
import { Text } from "@grasp-os/ui/components/text";
import { CableIcon, Icon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";

import {
  ConnectorForm,
  useConnectorForm,
} from "../connections/connector-form.tsx";
import type { TypedConnector } from "../connections/connector-form.tsx";
import { integrationKey } from "../connections/integrations.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { CardDisc, CardHead, CardFoot, ChatCard } from "./chat-card.tsx";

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

/** A proposed or existing connection always opens its own page. */
const ConnectionLink = ({
  id,
  name,
  title,
  action,
  detail,
  source = "connector",
}: {
  id: string;
  name: string;
  title: string;
  action: string;
  detail?: string | undefined;
  source?: ConnectAppProposal["source"];
}) => (
  <ChatCard label={title}>
    <CardHead mark={<ProviderMark size="xs" id={id} name={name} logo={null} />}>
      {title}
    </CardHead>
    {detail === undefined ? null : (
      <Text size="sm" color="muted" wrap="anywhere">
        {detail}
      </Text>
    )}
    <CardFoot>
      <Button asChild size="sm">
        <Link
          params={{ integration: integrationKey(source, id) }}
          to="/connectors/$integration"
        >
          {action}
        </Link>
      </Button>
    </CardFoot>
  </ChatCard>
);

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
  const initial: TypedConnector = {
    name: proposal.name,
    url: proposal.url,
    companyNetwork: proposal.companyNetwork === true,
    kind: auth.kind,
    header: auth.kind === "header" ? auth.header : "",
    clientId: auth.kind === "oauth" ? (auth.clientId ?? "") : "",
    clientSecret: "",
  };
  const form = useConnectorForm(initial, (id, { name, url }) => {
    setAdded({ id, name, url });
    void router.invalidate();
  });

  if (added !== undefined) {
    const { id, name, url } = added;
    return (
      <ConnectionLink
        id={id}
        name={name}
        detail={url}
        title={t`Added ${name}`}
        action={t`Connect ${name}`}
      />
    );
  }

  const { name, url } = proposal;
  const title = t`Add ${name} as a custom MCP server`;
  const method =
    auth.kind === "oauth"
      ? t`OAuth (sign in with account)`
      : t`API key (HTTP header)`;
  return (
    <Sheet
      onOpenChange={(open, details) => {
        if (open) {
          return;
        }
        if (form.busy) {
          details.cancel();
          return;
        }
        // Cancelling discards the edits, including any client secret.
        form.reset();
      }}
    >
      <ChatCard label={title}>
        <CardHead
          mark={
            <CardDisc>
              <Icon icon={CableIcon} />
            </CardDisc>
          }
        >
          {title}
        </CardHead>
        <Text size="sm" wrap="anywhere">
          {url}
        </Text>
        <Text size="sm" color="muted" wrap="anywhere">
          {proposal.companyNetwork === true
            ? t`Private company network`
            : method}
        </Text>
        <CardFoot>
          <SheetTrigger asChild>
            <Button size="sm">{t`Review`}</Button>
          </SheetTrigger>
        </CardFoot>
      </ChatCard>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{t`Add a custom MCP`}</SheetTitle>
        </SheetHeader>
        <SheetBody>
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
        </SheetBody>
        <SheetFooter>
          <SheetClose disabled={form.busy}>{t`Cancel`}</SheetClose>
          <Button
            size="sm"
            disabled={form.busy}
            form={formId}
            status={form.busy ? "loading" : "idle"}
            type="submit"
          >
            {t`Add MCP`}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
};

/** Keep the exact address visible, even for an existing server. */
const ExistingMcpCard = ({ proposal }: { proposal: ExistingMcpProposal }) => {
  const { t } = useLingui();
  const { name, id, connected, offered, url } = proposal;
  let title = t`${name} is already added`;
  if (connected) {
    title = t`${name} is connected`;
  } else if (!offered) {
    title = t`${name} is hidden from the catalog`;
  }
  return (
    <ConnectionLink
      id={id}
      name={name}
      title={title}
      detail={url}
      action={connected || !offered ? t`Open ${name}` : t`Open and connect`}
    />
  );
};

const ConnectAppCard = ({ proposal }: { proposal: ConnectAppProposal }) => {
  const { t } = useLingui();
  const { name, id, connected, offered, canConnect, source } = proposal;
  const connect = !connected && offered && canConnect;
  let title = name;
  if (connected) {
    title = t`${name} is connected`;
  } else if (!offered) {
    title = t`${name} is hidden from the catalog`;
  }
  return (
    <ConnectionLink
      id={id}
      name={name}
      source={source}
      title={title}
      action={connect ? t`Connect ${name}` : t`Open ${name}`}
    />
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
