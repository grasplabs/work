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
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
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
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";

import { useCoreAction } from "../use-core-action.ts";
import { integrationKey } from "./integrations.ts";
import { RedirectAddress } from "./redirect-address.tsx";

// Adding a connector by its MCP server's URL (GRA-1375), for an admin: its
// name, the server's address, and how it signs in, at the server (MCP's
// OAuth, with the client its vendor issued where the server registers none
// itself) or with a key each connection gives in a header. Connect checks
// the address, learns the server's sign-in and registers there; the
// connector is then in the catalog, offered, and its page opens. A server
// that is in the catalog already is one press away instead. What few
// servers need, a client of their vendor's and the company network, is
// folded away under Advanced options. A server inside the company's own network (GRA-2327) is reached through the
// company network at its URL's host and port: plain HTTP is taken there,
// it signs in with a key in a header, and only admins connect it, shared.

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

/**
 * What was typed, as core takes it: a client only where one was typed (a
 * secret without its ID is refused, never dropped), and a server in the company network always with a key in a header.
 */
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
          : t`This MCP server is already added as ${name}.`}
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
 * The form: what is typed, the client's secret above all, and why the
 * last try failed live only as long as it is open.
 */
const AddConnectorForm = ({
  onAdded,
  onOpenExisting,
}: {
  onAdded: (connectorId: string) => void;
  onOpenExisting: (connectorId: string) => void;
}) => {
  const { t } = useLingui();
  const id = useId();
  const action = useCoreAction();
  const [problem, setProblem] = useState<string>();
  const [existing, setExisting] = useState<ConnectorExists>();
  const [advanced, setAdvanced] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [companyNetwork, setCompanyNetwork] = useState(false);
  const [kind, setKind] = useState<AuthKind>("oauth");
  const [header, setHeader] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");

  const add = (): void => {
    setProblem(undefined);
    setExisting(undefined);
    const input = inputOf({
      name,
      url,
      companyNetwork,
      kind,
      header,
      clientId,
      clientSecret,
    });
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
      setProblem(problemOf(issue, companyNetwork));
      if (issue?.path[1] === "client") {
        setAdvanced(true);
      }
      return;
    }
    void action.run(async (session) => {
      try {
        const added = await session.connections.addConnector(input);
        setClientSecret("");
        onAdded(added.id);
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

  const said = problem ?? action.failure;
  const withKey = companyNetwork || kind === "header";
  return (
    <>
      <DialogBody>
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
              onValueChange={setName}
              placeholder="Granola"
              value={name}
            />
          </Field>
          <Field>
            <FieldLabel>{t`Server URL`}</FieldLabel>
            <Input
              size="sm"
              autoComplete="off"
              onValueChange={setUrl}
              placeholder={
                companyNetwork
                  ? "http://10.0.0.8:8080/mcp"
                  : "https://mcp.granola.ai/mcp"
              }
              spellCheck={false}
              type="url"
              value={url}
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
                  setKind(value === "header" ? "header" : "oauth");
                }}
                value={kind}
              >
                <SelectTrigger size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent />
              </Select>
              <FieldDescription>
                {kind === "header"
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
                onValueChange={setHeader}
                placeholder="X-API-Key"
                spellCheck={false}
                value={header}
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
                        onValueChange={setClientId}
                        spellCheck={false}
                        value={clientId}
                      />
                      <FieldDescription>
                        {t`Only needed if the server doesn't support automatic OAuth registration.`}
                      </FieldDescription>
                    </Field>
                    <Field>
                      <FieldLabel>{t`Client secret (optional)`}</FieldLabel>
                      <SecretInput
                        size="sm"
                        onValueChange={setClientSecret}
                        spellCheck={false}
                        value={clientSecret}
                      />
                      <FieldDescription>
                        {t`Grasp keeps it sealed and never shows it again.`}
                      </FieldDescription>
                    </Field>
                    {clientId.trim() === "" ? null : (
                      <RedirectAddress size="sm" />
                    )}
                  </>
                )}
                <Field orientation="horizontal">
                  <Checkbox
                    checked={companyNetwork}
                    onCheckedChange={(checked) => {
                      setCompanyNetwork(checked === true);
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
      </DialogBody>
      <DialogFooter>
        <DialogClose>{t`Cancel`}</DialogClose>
        <Button disabled={action.busy} form={id} type="submit">
          {t`Add MCP`}
        </Button>
      </DialogFooter>
    </>
  );
};

/**
 * Adding a custom MCP, in a dialog the page opens from its head's Add
 * menu: for the company's admins, as the page decides.
 */
export const AddConnector = ({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { t } = useLingui();
  // One more each time it opens: the form mounts anew, with nothing of
  // the last time in it, not even while the dialog is still closing.
  const [opened, setOpened] = useState(0);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setOpened(opened + 1);
    }
  }
  // The opening now showing, none once it closed: an add that ends after
  // its dialog was closed only shows in the list, and never leaves the page.
  const showing = useRef(0);
  useEffect(() => {
    showing.current = open ? opened : 0;
  }, [open, opened]);
  const navigate = useNavigate();
  const router = useRouter();
  const openConnector = (connectorId: string): void => {
    onOpenChange(false);
    void navigate({
      to: "/connectors/$integration",
      params: { integration: integrationKey("connector", connectorId) },
    });
  };
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Add a custom MCP`}</DialogTitle>
          <DialogDescription>
            {t`Connect any app or service that provides an MCP server URL.`}
          </DialogDescription>
        </DialogHeader>
        <AddConnectorForm
          key={opened}
          onAdded={(connectorId) => {
            if (showing.current !== opened) {
              void router.invalidate();
              return;
            }
            openConnector(connectorId);
          }}
          onOpenExisting={openConnector}
        />
      </DialogContent>
    </Dialog>
  );
};
