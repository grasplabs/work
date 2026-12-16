import {
  addConnectorSchema,
  connectionErrors,
  connectorExistsSchema,
} from "@grasp-os/shared/connect";
import type {
  AddConnector as AddConnectorRequest,
  ConnectorExists,
} from "@grasp-os/shared/connect";
import { Alert, AlertAction, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input, SecretInput } from "@grasp-os/ui/components/input";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { useCoreAction } from "../use-core-action.ts";
import { RedirectAddress } from "./redirect-address.tsx";

// The form that adds a connector by its MCP server's URL, wherever an admin
// fills it in: the connectors page's dialog (`add-connector.tsx`), and the
// card a chat shows with what the assistant proposed already typed
// (`chat/connector-proposal-card.tsx`). It asks for a name, a URL and how
// the server signs in. What few servers need, a client of their vendor's and
// the company network, is folded away under Advanced options. A server that
// is in the catalog already is one press away instead.

/** How the server signs in, as the form offers it. */
type AuthKind = AddConnectorRequest["auth"]["kind"];

/** What the form sends, without who and where: core adds those. */
type ConnectorInput = Omit<AddConnectorRequest, "person" | "origin">;

const styles = stylex.create({
  // Under the words at every width: a name may be 80 characters, and a
  // button that long beside them would leave them no room.
  underWords: { gridColumn: "1", gridRow: "auto" },
});

/** The field a refusal names, in words people read. */
const problemTexts = {
  name: msg`Give it a name of at most 80 characters.`,
  unseen: msg`The name holds a character that doesn't show, such as a zero-width space or a direction mark. Type it again rather than pasting it.`,
  url: msg`The address is the server's own https:// URL, such as https://mcp.example.com/mcp, with no query, fragment or user name in it.`,
  companyUrl: msg`The address is the server's own http:// or https:// URL inside your network, such as http://10.0.0.8:8080/mcp, with no query, fragment or user name in it.`,
  header: msg`The header is a name of letters, digits and dashes, and not one Grasp sets itself.`,
  client: msg`Enter a client ID of at most 512 characters. Its secret is at most 4,096.`,
} as const satisfies Record<string, MessageDescriptor>;

/** Why the form isn't a connector core takes, by the first field wrong. */
const problemOf = (
  issue: { path: readonly PropertyKey[]; code: string } | undefined,
  companyNetwork: boolean
): string => {
  const [field, part] = issue?.path ?? [];
  if (field === "url") {
    return i18n._(companyNetwork ? problemTexts.companyUrl : problemTexts.url);
  }
  if (field === "name") {
    // Only the characters it may hold are a pattern: a length is its own.
    return i18n._(
      issue?.code === "invalid_format" ? problemTexts.unseen : problemTexts.name
    );
  }
  return i18n._(part === "client" ? problemTexts.client : problemTexts.header);
};

/** What is typed into the form. */
export interface TypedConnector {
  name: string;
  url: string;
  companyNetwork: boolean;
  kind: AuthKind;
  header: string;
  clientId: string;
  clientSecret: string;
}

/**
 * What was typed, as core takes it: a client only where one was typed (a
 * secret without its ID is refused, never dropped), and a server in the
 * company network always with a key in a header.
 */
const inputOf = ({
  name,
  url,
  companyNetwork,
  kind,
  header,
  clientId,
  clientSecret,
}: TypedConnector): ConnectorInput => {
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
      id === "" && clientSecret === ""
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

/** The connector that holds the server already, if that is why adding failed. */
const existingOf = (error: unknown): ConnectorExists | undefined =>
  connectionErrors.codeOf(error) === "connection.connector_exists" &&
  error instanceof Error
    ? connectorExistsSchema.safeParse(Reflect.get(error, "details")).data
    : undefined;

/** Says which connector holds the server already, and opens it. */
const AlreadyAdded = ({
  name,
  onOpen,
}: {
  name: string | undefined;
  onOpen: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Alert variant="warning">
      <AlertTitle>
        {name === undefined
          ? t`This MCP server is already added.`
          : t`This MCP server is already in Grasp as ${name}.`}
      </AlertTitle>
      <AlertAction style={styles.underWords}>
        <Button onClick={onOpen} size="xs" type="button" variant="outline">
          {name === undefined ? t`Open connector` : t`Open ${name}`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

/**
 * The form's state, starting from `start`, and adding what is typed:
 * `onAdded` is told the connector's ID and what was sent. What is typed,
 * the client's secret above all, and why the last try failed live only as
 * long as the component that holds it. Advanced options start open when
 * `start` fills one in, so nothing proposed is added unseen.
 */
export const useConnectorForm = (
  start: TypedConnector,
  onAdded: (connectorId: string, input: ConnectorInput) => void
) => {
  const action = useCoreAction();
  const [problem, setProblem] = useState<string>();
  const [existing, setExisting] = useState<ConnectorExists>();
  const [typed, setTyped] = useState(start);
  const [advanced, setAdvanced] = useState(
    start.companyNetwork || start.clientId !== ""
  );

  // Why the last try failed stands for what was tried: any edit is a new
  // try, so it goes, whichever field it was about.
  const change = (changed: Partial<TypedConnector>): void => {
    setTyped((before) => ({ ...before, ...changed }));
    setProblem(undefined);
    setExisting(undefined);
    action.clear();
  };

  const add = (): void => {
    setProblem(undefined);
    setExisting(undefined);
    const input = inputOf(typed);
    // Read here only to say which field is wrong; core and connect read it
    // again. The schema takes plain HTTP for a server in the company
    // network, which its manifest holds it to; anywhere else it is refused
    // here too.
    const parsed = addConnectorSchema
      .refine(
        (connector) =>
          connector.companyNetwork === true ||
          URL.parse(connector.url)?.protocol === "https:",
        { path: ["url"] }
      )
      .safeParse(input);
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      setProblem(problemOf(issue, typed.companyNetwork));
      if (issue?.path[1] === "client") {
        setAdvanced(true);
      }
      return;
    }
    void action.run(async (session) => {
      try {
        const added = await session.connections.addConnector(input);
        change({ clientSecret: "" });
        onAdded(added.id, input);
      } catch (error) {
        const held = existingOf(error);
        if (held !== undefined) {
          setExisting(held);
          return;
        }
        // It asks for the client ID, whose field may be folded away.
        if (connectionErrors.codeOf(error) === "connection.client_required") {
          setAdvanced(true);
        }
        throw error;
      }
    });
  };

  return {
    typed,
    change,
    add,
    advanced,
    setAdvanced,
    existing,
    busy: action.busy,
    said: problem ?? action.failure,
  };
};

/**
 * The form's fields and why the last try failed; `id` ties its button to
 * it. `onOpenExisting` opens the connector that holds the server already.
 */
export const ConnectorForm = ({
  id,
  form: { typed, change, add, advanced, setAdvanced, existing, said },
  onOpenExisting,
}: {
  id: string;
  form: ReturnType<typeof useConnectorForm>;
  onOpenExisting: (connectorId: string) => void;
}) => {
  const { t } = useLingui();
  const { companyNetwork } = typed;
  const withKey = companyNetwork || typed.kind === "header";
  return (
    <Form
      id={id}
      onSubmit={(event) => {
        event.preventDefault();
        add();
      }}
    >
      <Field>
        <FieldLabel>{t`Name`}</FieldLabel>
        <Input
          size="sm"
          autoComplete="off"
          maxLength={80}
          onValueChange={(name) => {
            change({ name });
          }}
          placeholder="Granola"
          value={typed.name}
        />
      </Field>
      <Field>
        <FieldLabel>{t`Server URL`}</FieldLabel>
        <Input
          size="sm"
          autoComplete="off"
          onValueChange={(url) => {
            change({ url });
          }}
          placeholder={
            companyNetwork
              ? "http://10.0.0.8:8080/mcp"
              : "https://mcp.granola.ai/mcp"
          }
          spellCheck={false}
          type="url"
          value={typed.url}
        />
        <FieldDescription>
          {companyNetwork
            ? t`The address of the MCP server inside your network.`
            : t`The HTTPS address of the MCP server.`}
        </FieldDescription>
      </Field>
      {companyNetwork ? null : (
        <Field>
          <FieldLabel>{t`Sign-in`}</FieldLabel>
          <Select
            items={[
              { value: "oauth", label: t`OAuth (sign in with account)` },
              { value: "header", label: t`API key (HTTP header)` },
            ]}
            onValueChange={(value) => {
              change({ kind: value === "header" ? "header" : "oauth" });
            }}
            value={typed.kind}
          >
            <SelectTrigger size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent />
          </Select>
          <FieldDescription>
            {typed.kind === "header"
              ? t`Send a static API key or Bearer token in an HTTP header.`
              : t`People sign in with their own account at the service.`}
          </FieldDescription>
        </Field>
      )}
      {withKey ? (
        <Field>
          <FieldLabel>{t`Header name`}</FieldLabel>
          <Input
            size="sm"
            autoComplete="off"
            maxLength={64}
            onValueChange={(header) => {
              change({ header });
            }}
            placeholder="X-API-Key"
            spellCheck={false}
            value={typed.header}
          />
          <FieldDescription>
            {t`Whoever connects it types the key. Grasp sends it in this header exactly as typed.`}
          </FieldDescription>
        </Field>
      ) : null}
      <Collapsible
        fitContent
        onOpenChange={setAdvanced}
        open={advanced}
        variant="plain"
      >
        <CollapsibleTrigger>{t`Advanced options`}</CollapsibleTrigger>
        <CollapsibleContent>
          <FieldGroup>
            {withKey ? null : (
              <>
                <Field>
                  <FieldLabel>{t`Client ID (optional)`}</FieldLabel>
                  <Input
                    size="sm"
                    autoComplete="off"
                    onValueChange={(clientId) => {
                      change({ clientId });
                    }}
                    spellCheck={false}
                    value={typed.clientId}
                  />
                  <FieldDescription>
                    {t`Only needed if the server doesn't support automatic OAuth registration.`}
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel>{t`Client secret (optional)`}</FieldLabel>
                  <SecretInput
                    size="sm"
                    onValueChange={(clientSecret) => {
                      change({ clientSecret });
                    }}
                    spellCheck={false}
                    value={typed.clientSecret}
                  />
                  <FieldDescription>
                    {t`Grasp keeps it sealed and never shows it again.`}
                  </FieldDescription>
                </Field>
                {typed.clientId.trim() === "" ? null : (
                  <RedirectAddress size="sm" />
                )}
              </>
            )}
            <Field orientation="horizontal">
              <Checkbox
                checked={companyNetwork}
                onCheckedChange={(checked) => {
                  change({ companyNetwork: checked === true });
                }}
              />
              <FieldContent>
                <FieldLabel>{t`Private company network`}</FieldLabel>
                <FieldDescription>
                  {companyNetwork
                    ? t`Its host and port are the one address Grasp reaches inside your network, and plain HTTP is allowed there. An IP address is safer than a name, which trusts your company's own DNS. It signs in with a key in a header, and only admins connect it, as a shared connection.`
                    : t`Only for internal servers behind your company VPN or firewall with no public URL.`}
                </FieldDescription>
              </FieldContent>
            </Field>
          </FieldGroup>
        </CollapsibleContent>
      </Collapsible>
      {existing === undefined ? null : (
        <AlreadyAdded
          name={existing.name}
          onOpen={() => {
            onOpenExisting(existing.connector);
          }}
        />
      )}
      {said === undefined ? null : (
        <Alert variant="destructive">
          <AlertTitle>{said}</AlertTitle>
        </Alert>
      )}
    </Form>
  );
};
