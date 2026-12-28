import {
  connectionErrors,
  connectorExistsSchema,
} from "@grasp-os/shared/connections-api";
import type { ConnectorExists } from "@grasp-os/shared/connections-api";
import {
  addConnectorSchema,
  publicServerUrlSchema,
} from "@grasp-os/shared/connectors";
import type {
  AddConnector as AddConnectorRequest,
  ServerCheck,
} from "@grasp-os/shared/connectors";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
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
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";

import type { Repeat } from "../core/core-connection.ts";
import type { Session } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { RedirectAddress } from "./redirect-address.tsx";

// The form that adds a connector by its MCP server's URL, wherever an admin
// fills it in: the connectors page's dialog (`add-connector.tsx`), and the
// card a chat shows with what the assistant proposed already typed
// (`chat/cards/connector-proposal-card.tsx`). It starts from the server's URL
// alone: core asks the server how it signs in (`ServerCheck`), and the form
// asks only for what that leaves open, an app registered at the service or
// the header a key goes in, and shows the name it found. A client goes to
// the sign-in the server names, so it is never sent before the form showed
// where that is and, if it is elsewhere, where people sign in, and what was
// shown goes along for connect to hold it to. A server inside the company
// network, which few have, is folded away under Advanced options: nothing
// asks it before it is added. A server that is in the catalog already is
// one press away instead. Whoever named the server, the admin, the chat or
// a search by the app's website (`find-server.tsx`), the form says that
// Grasp hasn't reviewed it.

/** How the server signs in, as the form offers it. */
type AuthKind = AddConnectorRequest["auth"]["kind"];

/** What the form sends, without who and where: core adds those. */
type ConnectorInput = Omit<AddConnectorRequest, "person" | "origin">;

/**
 * What the form knows of how the server at the typed address signs in: what
 * the server said, or `proposed`, what the form was opened with and nobody
 * asked the server about.
 */
type SignIn = ServerCheck["signIn"] | "proposed";

const styles = stylex.create({
  // Under the words at every width: a name may be 80 characters, and a
  // button that long beside them would leave them no room.
  underWords: { gridColumn: "1", gridRow: "auto" },
});

/** The field a refusal names, in words people read. */
const problemTexts = {
  name: msg`Give it a name of at most 80 characters.`,
  unseen: msg`The name holds a character that doesn't show, such as a zero-width space or a direction mark. Type it again rather than pasting it.`,
  url: msg`The address is the server's own https:// URL, such as https://mcp.example.com/mcp, with no query, fragment or user name in it. For a server inside your company's network, choose Private company network under Advanced options.`,
  companyUrl: msg`The address is the server's own http:// or https:// URL inside your network, such as http://10.0.0.8:8080/mcp, with no query, fragment or user name in it.`,
  header: msg`The header is a name of letters, digits and dashes, and not one Grasp sets itself.`,
  client: msg`Enter a client ID of at most 512 characters. Its secret is at most 4,096.`,
  clientRefused: msg`The service didn't accept this client ID and secret. Check both at the service, then enter them again.`,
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
 * The hosts of the server's sign-in, as it named them and the form shows
 * them: where a client goes, and where people sign in.
 */
type SignInHosts = Pick<ServerCheck, "tokenHost" | "authorizationHost">;

const noHosts: SignInHosts = { tokenHost: null, authorizationHost: null };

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

/** Whether `typed` signs in with a key in a header, as `signIn` leaves it. */
const signsInWithKey = (
  { companyNetwork, kind }: TypedConnector,
  signIn: SignIn | undefined
): boolean =>
  companyNetwork ||
  signIn === "key" ||
  signIn === "unsupported" ||
  (signIn !== undefined && kind === "header");

/**
 * Whether the form asks for the client `typed` signs in with: where the
 * server takes no other, and where a proposal signs in with an account.
 */
const asksForClient = (
  typed: TypedConnector,
  signIn: SignIn | undefined
): boolean =>
  !signsInWithKey(typed, signIn) &&
  (signIn === "client" || signIn === "proposed");

/** Whether `typed` holds a client, or a part of one. */
const holdsClient = ({ clientId, clientSecret }: TypedConnector): boolean =>
  clientId.trim() !== "" || clientSecret !== "";

/**
 * Whether adding `typed` sends a client: one the server needs goes even
 * when it is empty, and a secret without its ID, to be refused rather than
 * dropped.
 */
const sendsClient = (
  typed: TypedConnector,
  signIn: SignIn | undefined
): boolean =>
  asksForClient(typed, signIn) && (signIn === "client" || holdsClient(typed));

/**
 * What was typed, as core takes it, of the fields the form shows for
 * `signIn` alone, a client with the hosts the form showed for it.
 */
const inputOf = (
  typed: TypedConnector,
  signIn: SignIn | undefined,
  { tokenHost, authorizationHost }: SignInHosts
): ConnectorInput => {
  const server = {
    name: typed.name.trim(),
    url: typed.url.trim(),
    ...(typed.companyNetwork && { companyNetwork: true }),
  };
  if (signsInWithKey(typed, signIn)) {
    return { ...server, auth: { kind: "header", header: typed.header.trim() } };
  }
  const id = typed.clientId.trim();
  const { clientSecret } = typed;
  return {
    ...server,
    auth: {
      kind: "oauth",
      ...(sendsClient(typed, signIn) && {
        client: {
          id,
          ...(clientSecret === "" ? {} : { secret: clientSecret }),
          // None is refused, never sent unseen.
          tokenHost: tokenHost ?? "",
          authorizationHost: authorizationHost ?? "",
        },
      }),
    },
  };
};

/** The connector that is there already, if that is why core refused. */
export const existingOf = (error: unknown): ConnectorExists | undefined =>
  connectionErrors.codeOf(error) === "connection.connector_exists" &&
  error instanceof Error
    ? connectorExistsSchema.safeParse(Reflect.get(error, "details")).data
    : undefined;

/** Says, in `children`, which connector is there already, and opens it. */
export const AlreadyAdded = ({
  name,
  onOpen,
  children,
}: {
  name: string | undefined;
  onOpen: () => void;
  children: string;
}) => {
  const { t } = useLingui();
  return (
    <Alert variant="warning">
      <AlertTitle>{children}</AlertTitle>
      <AlertAction style={styles.underWords}>
        <Button onClick={onOpen} size="xs" type="button" variant="outline">
          {name === undefined ? t`Open connector` : t`Open ${name}`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

/** What an admin should know of any server that isn't Grasp's own choice. */
export const NotReviewed = () => {
  const { t } = useLingui();
  return (
    <Alert variant="warning">
      <AlertTitle>{t`Not reviewed by Grasp`}</AlertTitle>
      <AlertDescription>
        {t`Grasp hasn't tested this server and can't vouch for what its tools do or answer. Every tool starts off: you choose what Grasp may use once it is connected.`}
      </AlertDescription>
    </Alert>
  );
};

/** What `start` says of the sign-in already, so nothing proposed goes unseen. */
const proposedSignIn = (start: TypedConnector): SignIn | undefined =>
  start.kind === "header" || start.clientId !== "" ? "proposed" : undefined;

/**
 * The form's state, starting from `start`, and what its button does: asks
 * the server at the typed address what adding it needs, then adds it.
 * `onAdded` is told the connector's ID and what was sent. What is typed,
 * the client's secret above all, and why the last try failed live only as
 * long as the component that holds it. Advanced options start open when
 * `start` fills one in, so nothing proposed is added unseen. `told` is
 * what the server at `start`'s address said already, where it was asked.
 */
export const useConnectorForm = (
  start: TypedConnector,
  onAdded: (connectorId: string, input: ConnectorInput) => void,
  told?: ServerCheck
) => {
  const action = useCoreAction();
  const [problem, setProblem] = useState<string>();
  const [existing, setExisting] = useState<ConnectorExists>();
  const [typed, setTyped] = useState({
    ...start,
    name: start.name === "" ? (told?.name ?? "") : start.name,
  });
  // Of the server at the typed address alone: another address, another one.
  const [signIn, setSignIn] = useState(told?.signIn ?? proposedSignIn(start));
  const [hosts, setHosts] = useState<SignInHosts>(told ?? noHosts);
  // The name the server was found with, which goes with its address.
  const [found, setFound] = useState(told?.name ?? "");
  const [advanced, setAdvanced] = useState(start.companyNetwork);
  /** Counts the servers the form was about: an answer is of one alone. */
  const server = useRef(0);

  // Why the last try failed stands for what was tried: any edit is a new
  // try, so it goes, whichever field it was about. That the server is added
  // already stays true until its address changes.
  const change = (changed: Partial<Omit<TypedConnector, "url">>): void => {
    if (changed.companyNetwork !== undefined) {
      server.current += 1;
    }
    setTyped((before) => ({ ...before, ...changed }));
    setProblem(undefined);
  };

  const changeUrl = (url: string): TypedConnector => {
    server.current += 1;
    const next = {
      ...typed,
      url,
      name: typed.name === found ? "" : typed.name,
      // Of the server they were typed for alone.
      clientId: "",
      clientSecret: "",
    };
    setTyped(next);
    setFound("");
    setSignIn(undefined);
    setHosts(noHosts);
    setExisting(undefined);
    setProblem(undefined);
    return next;
  };

  /**
   * Runs `work` as the new try, saying why it failed or which connector
   * holds the server. Its answer, unless it failed or the form is about
   * another server by then.
   */
  const attempt = async <T,>(
    work: (session: Session) => Promise<T>,
    repeat?: Repeat
  ): Promise<T | undefined> => {
    setProblem(undefined);
    setExisting(undefined);
    const about = server.current;
    let held: ConnectorExists | undefined;
    const answer = await action.run(
      async (session) => {
        try {
          return await work(session);
        } catch (error) {
          held = existingOf(error);
          throw error;
        }
      },
      (reason) => {
        if (about !== server.current) {
          return;
        }
        if (held === undefined) {
          setProblem(reason);
        } else {
          setExisting(held);
        }
      },
      repeat
    );
    return about === server.current ? answer : undefined;
  };

  /**
   * Adds `connector`, saying why it can't be; whether the server takes no
   * client but one entered for it, whatever it said when it was asked.
   */
  const add = async (
    session: Session,
    connector: TypedConnector,
    known: SignIn | undefined
  ): Promise<boolean> => {
    const input = inputOf(connector, known, hosts);
    // Read here only to say which field is wrong; core and connect read it
    // again. The schema takes plain HTTP for a server in the company
    // network, which its manifest holds it to; anywhere else it is refused
    // here too.
    const parsed = addConnectorSchema
      .refine(
        ({ companyNetwork, url }) =>
          companyNetwork === true ||
          publicServerUrlSchema.safeParse(url).success,
        { path: ["url"] }
      )
      .safeParse(input);
    if (!parsed.success) {
      setProblem(problemOf(parsed.error.issues[0], connector.companyNetwork));
      return false;
    }
    let added: { id: string };
    try {
      added = await session.connections.addConnector(input);
    } catch (error) {
      const code = connectionErrors.codeOf(error);
      if (code === "connection.client_refused") {
        setProblem(i18n._(problemTexts.clientRefused));
        return false;
      }
      if (code === "connection.sign_in_changed") {
        // What was typed was for the sign-in the form showed, so it goes
        // with it: the server is asked again first.
        setSignIn(undefined);
        setHosts(noHosts);
        setTyped((before) => ({ ...before, clientId: "", clientSecret: "" }));
      }
      if (
        code === "connection.client_required" ||
        (code === "connection.sign_in_unsupported" && known === "registers")
      ) {
        return true;
      }
      throw error;
    }
    change({ clientSecret: "" });
    onAdded(added.id, input);
    return false;
  };

  /**
   * Asks the server `connector` names how it signs in, for the form to show
   * what is left to enter. With nothing left, what to add it with. A server
   * that `refusedGrasp`, having said it registers clients, takes only those
   * its service issued.
   */
  const check = async (
    connector: TypedConnector,
    refusedGrasp = false
  ): Promise<TypedConnector | undefined> => {
    const url = connector.url.trim();
    if (!publicServerUrlSchema.safeParse(url).success) {
      setProblem(i18n._(problemTexts.url));
      return undefined;
    }
    const answer = await attempt(
      async (session) => await session.connections.checkServer(url),
      // A question, safe to ask again when its connection drops.
      { repeatable: true }
    );
    if (answer === undefined) {
      return undefined;
    }
    const named = connector.name.trim() !== "";
    const next: TypedConnector = {
      ...connector,
      name: named ? connector.name : (answer.name ?? ""),
      kind:
        answer.signIn === "key" || answer.signIn === "unsupported"
          ? "header"
          : "oauth",
    };
    let known: SignIn = answer.signIn;
    if (known === "registers" && refusedGrasp) {
      known = "client";
    } else if (
      known === "registers" &&
      connector.kind === "oauth" &&
      holdsClient(connector)
    ) {
      // A client proposed for a server that would take Grasp without one is
      // still the one to add it with. Read from `connector` alone: what the
      // form knew of its last address says nothing of this one.
      known = "proposed";
    }
    setTyped(next);
    if (!named) {
      setFound(next.name);
    }
    setSignIn(known);
    setHosts({
      tokenHost: answer.tokenHost,
      authorizationHost: answer.authorizationHost,
    });
    return known === "registers" ? next : undefined;
  };

  /** Adds `connector`, or asks its server again when that needs a client. */
  const addOrAsk = async (
    connector: TypedConnector,
    known: SignIn | undefined
  ): Promise<void> => {
    const needsClient = await attempt(
      async (session) => await add(session, connector, known)
    );
    if (needsClient === true) {
      // Nothing of the earlier answer stands, if this one fails too.
      setSignIn(undefined);
      setHosts(noHosts);
      await check(connector, true);
    }
  };

  const named = start.name !== "";

  /**
   * What the button does where the server wasn't asked yet. It also adds one
   * with nothing left to enter only where the form was `named` from the
   * start, and so said from the start that Grasp hasn't reviewed it. Any
   * other form shows that and what was found first, whatever was typed into
   * it before, and adds on the next press.
   */
  const checkOrAdd = async (): Promise<void> => {
    const ready = await check(typed);
    if (named && ready !== undefined && typed.name.trim() !== "") {
      await addOrAsk(ready, "registers");
    }
  };

  const checked = typed.companyNetwork || signIn !== undefined;

  return {
    typed,
    change,
    // A cancelled review must discard the checked server and its sign-in
    // hosts along with the edited URL and credentials.
    reset: (): void => {
      server.current += 1;
      setTyped(start);
      setSignIn(proposedSignIn(start));
      setHosts(noHosts);
      setFound("");
      setExisting(undefined);
      setProblem(undefined);
      setAdvanced(start.companyNetwork);
    },
    changeUrl: (url: string, pasted: boolean): void => {
      const next = changeUrl(url);
      // A whole address pasted is asked at once; typed, once its admin
      // says it is whole.
      if (
        pasted &&
        !next.companyNetwork &&
        publicServerUrlSchema.safeParse(url.trim()).success
      ) {
        void check(next);
      }
    },
    submit: (): void => {
      if (action.busy) {
        return;
      }
      // A client is sent only once the form showed where it goes.
      if (
        checked &&
        (hosts.tokenHost !== null || !sendsClient(typed, signIn))
      ) {
        void addOrAsk(typed, signIn);
      } else {
        void checkOrAdd();
      }
    },
    /** Whether the button adds the server, rather than asks it first. */
    checked,
    /** Whether a name was given from the start, so its field always shows. */
    named,
    signIn: typed.companyNetwork ? undefined : signIn,
    hosts,
    advanced,
    setAdvanced,
    existing,
    busy: action.busy,
    said: problem,
  };
};

/** Says what the server's own answer leaves to enter, and why. */
const SignInFound = ({ signIn }: { signIn: SignIn | undefined }) => {
  const { t } = useLingui();
  switch (signIn) {
    case "registers": {
      return (
        <Alert variant="success">
          <AlertTitle>{t`This server is ready to add`}</AlertTitle>
          <AlertDescription>
            {t`People sign in with their own account at the service.`}
          </AlertDescription>
        </Alert>
      );
    }
    case "client": {
      return (
        <Alert variant="info">
          <AlertTitle>{t`This service needs an app registered for Grasp`}</AlertTitle>
          <AlertDescription>
            {t`In the service's developer settings, create an OAuth app with the redirect URL below, then enter the client ID and secret it gives you.`}
          </AlertDescription>
        </Alert>
      );
    }
    case "key": {
      return (
        <Alert variant="info">
          <AlertTitle>{t`This server takes an API key`}</AlertTitle>
          <AlertDescription>
            {t`It doesn't offer signing in with an account. The service's documentation says which header the key goes in.`}
          </AlertDescription>
        </Alert>
      );
    }
    case "unsupported": {
      return (
        <Alert variant="warning">
          <AlertTitle>{t`Grasp can't use this server's sign-in`}</AlertTitle>
          <AlertDescription>
            {t`It doesn't meet the security standard Grasp needs. If the service also gives out API keys, use one: its documentation says which header the key goes in.`}
          </AlertDescription>
        </Alert>
      );
    }
    case "unknown": {
      return (
        <Alert variant="info">
          <AlertTitle>{t`Grasp couldn't tell how this server signs in`}</AlertTitle>
          <AlertDescription>
            {t`Choose it below. The service's documentation says which one it uses.`}
          </AlertDescription>
        </Alert>
      );
    }
    case "proposed":
    case undefined: {
      return null;
    }
    default: {
      return signIn satisfies never;
    }
  }
};

/**
 * The form's fields and why the last try failed; `id` ties its button to
 * it. `onOpenExisting` opens the connector that holds the server already.
 */
export const ConnectorForm = ({
  id,
  form: {
    typed,
    change,
    changeUrl,
    submit,
    checked,
    named,
    signIn,
    hosts: { tokenHost, authorizationHost },
    advanced,
    setAdvanced,
    existing,
    busy,
    said,
  },
  onOpenExisting,
}: {
  id: string;
  form: ReturnType<typeof useConnectorForm>;
  onOpenExisting: (connectorId: string) => void;
}) => {
  const { t } = useLingui();
  const { companyNetwork } = typed;
  const name = existing?.name;
  const chooses = signIn === "unknown" || signIn === "proposed";
  const saidId = useId();
  // Why a try failed stands last, below the fold of a dialog that asks for
  // a client, while the button that failed stays in view.
  useEffect(() => {
    if (said !== undefined) {
      document.querySelector(`#${CSS.escape(saidId)}`)?.scrollIntoView({
        block: "nearest",
      });
    }
  }, [said, saidId]);
  return (
    <Form
      id={id}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Field>
        <FieldLabel>{t`Server URL`}</FieldLabel>
        <Input
          size="sm"
          autoComplete="off"
          onValueChange={(url, { event }) => {
            changeUrl(
              url,
              event instanceof InputEvent &&
                event.inputType === "insertFromPaste"
            );
          }}
          placeholder={
            companyNetwork
              ? "http://10.0.0.8:8080/mcp"
              : "https://mcp.granola.ai/mcp"
          }
          readOnly={busy}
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
      {/* A server named from the start may be added on the first press. */}
      {checked || named ? <NotReviewed /> : null}
      <SignInFound signIn={signIn} />
      {checked || named ? (
        <Field>
          <FieldLabel>{t`Name`}</FieldLabel>
          <Input
            size="sm"
            autoComplete="off"
            maxLength={80}
            onValueChange={(title) => {
              change({ name: title });
            }}
            placeholder="Granola"
            readOnly={busy}
            value={typed.name}
          />
        </Field>
      ) : null}
      {chooses ? (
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
            disabled={busy}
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
      ) : null}
      {signsInWithKey(typed, signIn) ? (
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
            readOnly={busy}
            spellCheck={false}
            value={typed.header}
          />
          <FieldDescription>
            {t`Whoever connects it types the key. Grasp sends it in this header exactly as typed.`}
          </FieldDescription>
        </Field>
      ) : null}
      {asksForClient(typed, signIn) ? (
        <>
          <RedirectAddress size="sm" />
          {tokenHost === null ? null : (
            <Field>
              <KeyValueList
                items={[
                  {
                    id: "tokenHost",
                    label: t`The client ID and secret go to`,
                    value: tokenHost,
                    mono: true,
                  },
                ]}
              />
              <FieldDescription>
                {t`Add the server only if you trust this address with them.`}
              </FieldDescription>
            </Field>
          )}
          {authorizationHost === tokenHost ||
          authorizationHost === null ? null : (
            <Field>
              <KeyValueList
                items={[
                  {
                    id: "authorizationHost",
                    label: t`People sign in at`,
                    value: authorizationHost,
                    mono: true,
                  },
                ]}
              />
              <FieldDescription>
                {t`Everyone who connects it is sent to this address to sign in. Add the server only if it belongs to the service.`}
              </FieldDescription>
            </Field>
          )}
          <Field>
            <FieldLabel>{t`Client ID`}</FieldLabel>
            <Input
              size="sm"
              autoComplete="off"
              onValueChange={(clientId) => {
                change({ clientId });
              }}
              readOnly={busy}
              spellCheck={false}
              value={typed.clientId}
            />
          </Field>
          <Field>
            <FieldLabel>{t`Client secret`}</FieldLabel>
            <SecretInput
              size="sm"
              onValueChange={(clientSecret) => {
                change({ clientSecret });
              }}
              readOnly={busy}
              spellCheck={false}
              value={typed.clientSecret}
            />
            <FieldDescription>
              {t`Leave it empty if the service gave you none. Grasp keeps it sealed and never shows it again.`}
            </FieldDescription>
          </Field>
        </>
      ) : null}
      <Collapsible
        fitContent
        onOpenChange={setAdvanced}
        open={advanced}
        variant="plain"
      >
        <CollapsibleTrigger>{t`Advanced options`}</CollapsibleTrigger>
        <CollapsibleContent>
          <Field orientation="horizontal">
            <Checkbox
              checked={companyNetwork}
              disabled={busy}
              onCheckedChange={(inside) => {
                change({ companyNetwork: inside === true });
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
        </CollapsibleContent>
      </Collapsible>
      {existing === undefined ? null : (
        <AlreadyAdded
          name={name}
          onOpen={() => {
            onOpenExisting(existing.connector);
          }}
        >
          {name === undefined
            ? t`This MCP server is already added.`
            : t`This MCP server is already in Grasp as ${name}.`}
        </AlreadyAdded>
      )}
      {said === undefined ? null : (
        <Alert id={saidId} variant="destructive">
          <AlertTitle>{said}</AlertTitle>
        </Alert>
      )}
    </Form>
  );
};
