import { addConnectorSchema } from "@grasp-os/shared/connect";
import type {
  AddConnector as AddConnectorRequest,
  ChatConnectionProposal,
} from "@grasp-os/shared/connect";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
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
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input, SecretInput } from "@grasp-os/ui/components/input";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { ArrowRightIcon, CircleCheckIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";

import { integrationKey } from "../connections/integrations.ts";
import { RedirectAddress } from "../connections/redirect-address.tsx";
import { useCoreAction } from "../use-core-action.ts";

// Inline chat cards for adding a custom MCP server or connecting an offered
// app from Grasp's web chat (`proposeAddMcp` / `proposeConnectApp`).
//
// Nothing is registered automatically: for a new custom MCP server, the card
// displays the exact name, server URL and sign-in method (editable before
// confirming) and calls `session.connections.addConnector` only when the
// signed-in admin explicitly clicks Add MCP. Once added, it flips to an
// Added state linking straight to `/connectors/connector:<id>`.

type AuthKind = AddConnectorRequest["auth"]["kind"];
type ConnectorInput = Omit<AddConnectorRequest, "person" | "origin">;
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

const problemTexts = {
  name: msg`Give it a name of at most 80 characters.`,
  unseen: msg`The name holds a character that doesn't show, such as a zero-width space or a direction mark. Type it again rather than pasting it.`,
  url: msg`The address is the server's own https:// URL, such as https://mcp.example.com/mcp, with no query, fragment or user name in it.`,
  companyUrl: msg`The address is the server's own http:// or https:// URL inside your network, such as http://10.0.0.8:8080/mcp, with no query, fragment or user name in it.`,
  header: msg`The header is a name of letters, digits and dashes, and not one Grasp sets itself.`,
  client: msg`The client ID is at most 512 characters, and its secret at most 4,096.`,
} as const satisfies Record<string, MessageDescriptor>;

const problemOf = (
  issue: { path: readonly PropertyKey[]; code: string } | undefined,
  companyNetwork: boolean
): string => {
  const [field, part] = issue?.path ?? [];
  if (field === "url") {
    return i18n._(companyNetwork ? problemTexts.companyUrl : problemTexts.url);
  }
  if (field === "name") {
    return i18n._(
      issue?.code === "invalid_format" ? problemTexts.unseen : problemTexts.name
    );
  }
  return i18n._(part === "client" ? problemTexts.client : problemTexts.header);
};

const inputOf = ({
  name,
  url,
  companyNetwork,
  kind,
  header,
  clientId,
  clientSecret,
}: {
  name: string;
  url: string;
  companyNetwork: boolean;
  kind: AuthKind;
  header: string;
  clientId: string;
  clientSecret: string;
}): ConnectorInput => {
  if (companyNetwork) {
    return {
      name: name.trim(),
      url: url.trim(),
      companyNetwork,
      auth: { kind: "header", header: header.trim() },
    };
  }
  if (kind === "header") {
    return {
      name: name.trim(),
      url: url.trim(),
      auth: { kind, header: header.trim() },
    };
  }
  const id = clientId.trim();
  return {
    name: name.trim(),
    url: url.trim(),
    auth:
      id === ""
        ? { kind }
        : {
            kind,
            client: {
              id,
              ...(clientSecret === "" ? {} : { secret: clientSecret }),
            },
          },
  };
};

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

/** Sign-in fields for a custom MCP server proposal card. */
const AddMcpAuthFields = ({
  companyNetwork,
  kind,
  onKindChange,
  header,
  onHeaderChange,
  clientId,
  onClientIdChange,
  clientSecret,
  onClientSecretChange,
  showClientFields,
}: {
  companyNetwork: boolean;
  kind: AuthKind;
  onKindChange: (kind: AuthKind) => void;
  header: string;
  onHeaderChange: (header: string) => void;
  clientId: string;
  onClientIdChange: (clientId: string) => void;
  clientSecret: string;
  onClientSecretChange: (clientSecret: string) => void;
  showClientFields: boolean;
}) => {
  const { t } = useLingui();
  return (
    <>
      {companyNetwork ? null : (
        <Field>
          <FieldLabel>{t`How it signs in`}</FieldLabel>
          <Select
            items={[
              { value: "oauth", label: t`People sign in at the server` },
              { value: "header", label: t`A key in a header` },
            ]}
            onValueChange={(value) => {
              onKindChange(value === "header" ? "header" : "oauth");
            }}
            value={kind}
          >
            <SelectTrigger size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent />
          </Select>
        </Field>
      )}
      {companyNetwork || kind === "header" ? (
        <Field>
          <FieldLabel>{t`Header name`}</FieldLabel>
          <Input
            autoComplete="off"
            maxLength={64}
            onValueChange={onHeaderChange}
            placeholder="x-api-key"
            size="sm"
            spellCheck={false}
            value={header}
          />
          <FieldDescription>
            {companyNetwork
              ? t`You type its key when connecting it as a shared connection, and it goes in this header.`
              : t`Each person who connects it types their own key, which goes in this header.`}
          </FieldDescription>
        </Field>
      ) : null}
      {showClientFields ? (
        <>
          <Field>
            <FieldLabel>{t`Client ID (optional)`}</FieldLabel>
            <Input
              autoComplete="off"
              onValueChange={onClientIdChange}
              size="sm"
              spellCheck={false}
              value={clientId}
            />
          </Field>
          {clientId.trim() === "" ? null : (
            <>
              <Field>
                <FieldLabel>{t`Client secret (optional)`}</FieldLabel>
                <SecretInput
                  onValueChange={onClientSecretChange}
                  size="sm"
                  spellCheck={false}
                  value={clientSecret}
                />
                <FieldDescription>
                  {t`Grasp keeps it sealed and never shows it again.`}
                </FieldDescription>
              </Field>
              <RedirectAddress size="sm" />
            </>
          )}
        </>
      ) : null}
    </>
  );
};

/** Admin confirmation card for adding a custom MCP server by URL. */
const AddMcpCard = ({ proposal }: { proposal: AddMcpProposal }) => {
  const { t } = useLingui();
  const formId = useId();
  const router = useRouter();
  const action = useCoreAction();
  const companyNetwork = proposal.companyNetwork === true;
  const [name, setName] = useState(proposal.name);
  const [url, setUrl] = useState(proposal.url);
  const [kind, setKind] = useState<AuthKind>(
    companyNetwork ? "header" : proposal.auth.kind
  );
  const [header, setHeader] = useState(
    proposal.auth.kind === "header" ? proposal.auth.header : ""
  );
  const [clientId, setClientId] = useState(
    proposal.auth.kind === "oauth" ? (proposal.auth.clientId ?? "") : ""
  );
  const [clientSecret, setClientSecret] = useState("");
  const [problem, setProblem] = useState<string>();
  const [added, setAdded] = useState<{
    id: string;
    name: string;
    url: string;
  }>();

  if (added !== undefined) {
    return <AddedMcpCard id={added.id} name={added.name} url={added.url} />;
  }

  const add = (): void => {
    setProblem(undefined);
    const input = inputOf({
      name,
      url,
      companyNetwork,
      kind,
      header,
      clientId,
      clientSecret,
    });
    const parsed = addConnectorSchema
      .refine(
        (connector) =>
          connector.companyNetwork === true ||
          URL.parse(connector.url)?.protocol === "https:",
        { path: ["url"] }
      )
      .safeParse(input);
    if (!parsed.success) {
      setProblem(problemOf(parsed.error.issues[0], companyNetwork));
      return;
    }
    void action.run(async (session) => {
      const result = await session.connections.addConnector(input);
      setClientSecret("");
      setAdded({ id: result.id, name: input.name, url: input.url });
      void router.invalidate();
    });
  };

  const said = problem ?? action.failure;
  const showClientFields =
    !companyNetwork &&
    kind === "oauth" &&
    (clientId.trim() !== "" ||
      (proposal.auth.kind === "oauth" && proposal.auth.clientId !== undefined));

  return (
    <Card asChild>
      <section aria-label={t`Add custom MCP`}>
        <CardHeader>
          <div {...stylex.props(styles.headerRow)}>
            <CardTitle>{t`Add custom MCP`}</CardTitle>
            {companyNetwork ? (
              <Badge variant="secondary">{t`Company network`}</Badge>
            ) : null}
          </div>
          <CardDescription>
            {t`Review the server URL and sign-in method. Nothing is added until you click Add MCP.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            <Field>
              <FieldLabel>{t`Name`}</FieldLabel>
              <Input
                autoComplete="off"
                maxLength={80}
                onValueChange={setName}
                size="sm"
                value={name}
              />
            </Field>
            <Field>
              <FieldLabel>{t`Server URL`}</FieldLabel>
              <Input
                autoComplete="off"
                onValueChange={setUrl}
                placeholder={
                  companyNetwork
                    ? "http://10.0.0.8:8080/mcp"
                    : "https://mcp.example.com/mcp"
                }
                size="sm"
                spellCheck={false}
                type="url"
                value={url}
              />
            </Field>
            <AddMcpAuthFields
              clientId={clientId}
              clientSecret={clientSecret}
              companyNetwork={companyNetwork}
              header={header}
              kind={kind}
              onClientIdChange={setClientId}
              onClientSecretChange={setClientSecret}
              onHeaderChange={setHeader}
              onKindChange={setKind}
              showClientFields={showClientFields}
            />
            {said === undefined ? null : (
              <Alert variant="destructive">
                <AlertTitle>{said}</AlertTitle>
              </Alert>
            )}
          </Form>
        </CardContent>
        <CardFooter>
          <Button
            disabled={action.busy}
            form={formId}
            status={action.busy ? "loading" : "idle"}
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
              {proposal.connected ? t`Open ${name}` : t`Open & connect`}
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
