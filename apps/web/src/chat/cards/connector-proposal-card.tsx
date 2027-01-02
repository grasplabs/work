import type { ChatConnectionProposal } from "@grasp-os/shared/connector-catalog";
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
import { CableIcon, ChevronRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";

import {
  ConnectorForm,
  useConnectorForm,
} from "../../connections/connector-form.tsx";
import type { TypedConnector } from "../../connections/connector-form.tsx";
import { connectorKey } from "../../connections/connectors.ts";
import { descriptionOf } from "../../connections/descriptions.ts";
import { ProviderMark } from "../../connections/provider-mark.tsx";
import {
  CardDisc,
  CardHead,
  CardFoot,
  CardShell,
  ChatCard,
} from "./chat-card.tsx";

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
  // Single-row compact connection card: brand mark, title + description, and a quiet outline pill.
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space["4"],
  },
  info: {
    display: "grid",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "12rem",
    minWidth: 0,
  },
  title: {
    fontSize: font.textBase,
    lineHeight: font.textBaseTightLine,
    fontWeight: font.weightSemibold,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  detail: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
  },
  detailTruncate: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  action: {
    flexShrink: 0,
    marginInlineStart: "auto",
  },
});

/** A proposed or existing connection always opens its own page. */
const ConnectionLink = ({
  id,
  name,
  title,
  action,
  actionLabel,
  detail,
  truncateDetail = false,
  source = "connector",
}: {
  id: string;
  name: string;
  title: string;
  action: string;
  actionLabel: string;
  detail?: string | undefined;
  /** True for curated short taglines; false for URLs so the full address stays visible. */
  truncateDetail?: boolean;
  source?: ConnectAppProposal["source"];
}) => (
  <CardShell label={title}>
    <div {...stylex.props(styles.row)}>
      <ProviderMark size="default" id={id} name={name} logo={null} />
      <div {...stylex.props(styles.info)}>
        <span {...stylex.props(styles.title)}>{title}</span>
        {detail === undefined ? null : (
          <span
            title={truncateDetail ? detail : undefined}
            {...stylex.props(
              styles.detail,
              truncateDetail && styles.detailTruncate
            )}
          >
            {detail}
          </span>
        )}
      </div>
      <Button asChild size="sm" style={styles.action} variant="outline">
        <Link
          aria-label={actionLabel}
          params={{ connector: connectorKey(source, id) }}
          to="/connectors/$connector"
        >
          {action}
          <Icon icon={ChevronRightIcon} />
        </Link>
      </Button>
    </div>
  </CardShell>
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
        action={t`Connect`}
        actionLabel={t`Connect ${name}`}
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
                to: "/connectors/$connector",
                params: { connector: connectorKey("connector", id) },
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
      action={connected || !offered ? t`Open` : t`Connect`}
      actionLabel={connected || !offered ? t`Open ${name}` : t`Connect ${name}`}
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
      detail={descriptionOf({ source, id }) ?? undefined}
      truncateDetail
      action={connect ? t`Connect` : t`Open`}
      actionLabel={connect ? t`Connect ${name}` : t`Open ${name}`}
    />
  );
};

/** Inline chat card for adding a custom MCP server or connecting an app; one for each of several. */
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
  if (proposal.kind === "connect_one_of") {
    return proposal.apps.map((app) => (
      <ConnectAppCard key={connectorKey(app.source, app.id)} proposal={app} />
    ));
  }
  return <ConnectAppCard proposal={proposal} />;
};
