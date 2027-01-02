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
import type { ReactNode } from "react";

import { useHeldCoreRead } from "../../apps/use-core-read.ts";
import {
  ConnectorForm,
  useConnectorForm,
} from "../../connections/connector-form.tsx";
import type { TypedConnector } from "../../connections/connector-form.tsx";
import { connectorKey } from "../../connections/connectors.ts";
import { descriptionOf } from "../../connections/descriptions.ts";
import { ProviderMark } from "../../connections/provider-mark.tsx";
import { useSignInStart } from "../../connections/sign-in-start.ts";
import { chatPath } from "../chat-link.ts";
import { FailureLine } from "../failure-line.tsx";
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
//
// An app that takes its sign-in alone, as core found it (`signsIn`), is
// connected from its card: Connect starts the person's own sign-in, which
// comes back to this chat, where core has the agent go on. Any other opens its
// page. Core says nothing later of a card the chat holds already, so what is
// connected by now is read as it shows: one that is offers no sign-in again.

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
  failure: { paddingBlockEnd: space["3"], paddingInline: space["4"] },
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

/** What a connection's row says of it, before what is pressed there. */
interface RowWords {
  id: string;
  name: string;
  title: string;
  detail?: string | undefined;
  /** True for curated short taglines; false for URLs so the full address stays visible. */
  truncateDetail?: boolean;
}

/** An app or server on one line, what is pressed there at its end, and why that failed under it. */
const ConnectionRow = ({
  id,
  name,
  title,
  detail,
  truncateDetail = false,
  failure,
  children,
}: RowWords & {
  failure?: string | undefined;
  children: ReactNode;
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
      {children}
    </div>
    {failure === undefined ? null : (
      <div {...stylex.props(styles.failure)}>
        <FailureLine>{failure}</FailureLine>
      </div>
    )}
  </CardShell>
);

/** A connection that opens its own page. */
const ConnectionLink = ({
  action,
  actionLabel,
  source = "connector",
  ...row
}: RowWords & {
  action: string;
  actionLabel: string;
  source?: ConnectAppProposal["source"];
}) => (
  <ConnectionRow {...row}>
    <Button asChild size="sm" style={styles.action} variant="outline">
      <Link
        aria-label={actionLabel}
        params={{ connector: connectorKey(source, row.id) }}
        to="/connectors/$connector"
      >
        {action}
        <Icon icon={ChevronRightIcon} />
      </Link>
    </Button>
  </ConnectionRow>
);

/** What pressing Connect on an app does, and how that stands. */
interface SignInPress {
  begin: () => void;
  /** Its own sign-in is starting. */
  starting: boolean;
  /** One of the cards' is, so no other starts beside it: the browser can leave for one alone. */
  busy: boolean;
  failure: string | undefined;
}

/** An app the person signs in to from here, for an account of their own. */
const ConnectionSignIn = ({
  signIn: { begin, starting, busy, failure },
  ...row
}: RowWords & { signIn: SignInPress }) => {
  const { t } = useLingui();
  const { name } = row;
  return (
    <ConnectionRow {...row} failure={failure}>
      <Button
        aria-label={t`Connect ${name}`}
        disabled={busy}
        focusableWhenDisabled
        onClick={begin}
        size="sm"
        status={starting ? "loading" : "idle"}
        style={styles.action}
        variant="outline"
      >
        {t`Connect`}
      </Button>
    </ConnectionRow>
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

const ConnectAppCard = ({
  proposal,
  signIn,
  connectedSince = false,
}: {
  proposal: ConnectAppProposal;
  /** How they sign in to it from here; none where its page does the rest. */
  signIn?: SignInPress;
  /** They connected their own since the card was made. */
  connectedSince?: boolean;
}) => {
  const { t } = useLingui();
  const { name, id, offered, canConnect, source } = proposal;
  const connected = proposal.connected || connectedSince;
  const connect = !connected && offered && canConnect;
  let title = name;
  if (connected) {
    title = t`${name} is connected`;
  } else if (!offered) {
    title = t`${name} is hidden from the catalog`;
  }
  const row: RowWords = {
    id,
    name,
    title,
    detail: descriptionOf({ source, id }) ?? undefined,
    truncateDetail: true,
  };
  return connect && signIn !== undefined ? (
    <ConnectionSignIn {...row} signIn={signIn} />
  ) : (
    <ConnectionLink
      {...row}
      source={source}
      action={connect ? t`Connect` : t`Open`}
      actionLabel={connect ? t`Connect ${name}` : t`Open ${name}`}
    />
  );
};

/**
 * A card for each of `apps`, any of which the person signs in to from there
 * and comes back to chat `chatId`: one at a time, and none they connected
 * since.
 */
const SignInCards = ({
  chatId,
  apps,
}: {
  chatId: string;
  apps: readonly ConnectAppProposal[];
}) => {
  const { begin, busy, failure } = useSignInStart();
  const [pressed, setPressed] = useState<string>();
  const { loaded } = useHeldCoreRead(
    "connections",
    async (session) => await session.connections.list()
  );
  // Unread, a card stays as it was made: core and connect refuse a second one.
  const theirs = loaded?.state === "ready" ? loaded.data : [];
  return apps.map((app) => {
    const { id, source, signsIn } = app;
    return (
      <ConnectAppCard
        connectedSince={
          signsIn === true &&
          theirs.some(
            (each) =>
              each.source === source &&
              each.provider === id &&
              each.scope === "personal" &&
              each.status === "active"
          )
        }
        key={connectorKey(source, id)}
        proposal={app}
        {...(signsIn === true
          ? {
              signIn: {
                begin: () => {
                  setPressed(id);
                  void begin(
                    async ({ connections }) =>
                      await connections.start({
                        provider: id,
                        scope: "personal",
                        returnTo: chatPath(chatId),
                      })
                  );
                },
                starting: busy && pressed === id,
                busy,
                failure: pressed === id ? failure : undefined,
              },
            }
          : {})}
      />
    );
  });
};

/** Inline card of chat `chatId` for adding a custom MCP server or connecting an app; one for each of several. */
export const ConnectorProposalCard = ({
  chatId,
  proposal,
}: {
  chatId: string;
  proposal: ChatConnectionProposal;
}) => {
  if (proposal.kind === "add_mcp") {
    return <AddMcpCard proposal={proposal} />;
  }
  if (proposal.kind === "existing_mcp") {
    return <ExistingMcpCard proposal={proposal} />;
  }
  const apps = proposal.kind === "connect_one_of" ? proposal.apps : [proposal];
  return apps.some(({ signsIn }) => signsIn === true) ? (
    <SignInCards apps={apps} chatId={chatId} />
  ) : (
    apps.map((app) => (
      <ConnectAppCard key={connectorKey(app.source, app.id)} proposal={app} />
    ))
  );
};
