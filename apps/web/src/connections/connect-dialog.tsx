import {
  canSignInAgain,
  composioConsentText,
  composioKeyConsentText,
  connectionErrors,
} from "@grasp-os/shared/connect";
import type {
  CatalogLogin,
  CatalogTool,
  ConnectionScope,
  ListedConnection,
  ToolkitKeyField,
} from "@grasp-os/shared/connect";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input, SecretInput } from "@grasp-os/ui/components/input";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { Session } from "../core.ts";
import { failureText } from "../error-words.ts";
import { LoadingLines } from "../frame/page-states.tsx";
import { loadFromCore, notLoadedText } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { AppLogo } from "./app-logo.tsx";
import type { Integration } from "./integrations.ts";
import { sortTools, startingChoice } from "./permissions/model.ts";
import type { SortedTool } from "./permissions/model.ts";
import { TrustLine, useTallyWords } from "./permissions/parts.tsx";
import { PermissionChoice } from "./permissions/permission-choice.tsx";
import { RedirectAddress } from "./redirect-address.tsx";
import { SupportDetails, supportOfError } from "./support-details.tsx";
import type { Support } from "./support-details.tsx";
import { allowedOf, toolRules } from "./tool-choices.ts";
import type { AllowedTool } from "./tool-choices.ts";

// Connecting an app, in one dialog wherever it opens (onboarding, the
// Integrations page and panel, an app's page): the app's logo and name, what
// happens, the one choice it takes, a trust line, and the main action pinned
// in the footer. A native provider (a suite's connector) asks an admin who
// uses it, then signs in. A connector an admin made from a URL is connected
// as a native suite is: signing in at its server, or typing the key it
// takes; one whose server is inside the company's own network only by an
// admin, for everyone. A Composio toolkit asks an admin what Grasp may
// do (`PermissionChoice`), with the consent word for word behind the trust
// line, then signs in, or takes the key typed in here. Signing in again to
// a connection whose access ran out is the same sign-in for its provider and
// scope. Core and connect check every step: the dialog offers only what the
// role can do. The corner's close cancels.

/**
 * Where a flow sends the browser back to: the integration's own page, which
 * says the app is connected again when `again`.
 */
export const returnToOf = (key: string, again = false): string =>
  again ? `/connectors/${key}?again=1` : `/connectors/${key}`;

/** Sends the browser to the provider, once core started the flow. */
export const goTo = (started: { url: string } | undefined): void => {
  if (started !== undefined) {
    window.location.assign(started.url);
  }
};

/**
 * Whether this person can start connecting `integration`: never an entry
 * that isn't offered (core refuses admins too), never one that needs the
 * organization's own sign-in app (connect refuses it);
 * a native suite's (`suite`) or a connector made from a URL for anyone, a
 * Composio toolkit, a connector reached through the company network and a
 * native app that signs in with a login for admins (connect takes only a
 * shared connection there, which only admins make), and a built-in that
 * needs the company's client for admins, who enter it.
 */
export const canConnect = (
  integration: Integration,
  identity: Identity
): boolean => {
  if (!integration.offered || integration.auth === "own") {
    return false;
  }
  if (
    integration.companyNetwork !== undefined ||
    integration.login !== undefined ||
    integration.companyClient === "needed"
  ) {
    return isAdmin(identity.role);
  }
  if (integration.source === "native") {
    return integration.suite === true;
  }
  return integration.source === "connector" || isAdmin(identity.role);
};

/** Whether an admin connects it for this person: they can't connect it, and they aren't one of the organization's admins. */
export const waitsForAdmin = (
  integration: Integration,
  identity: Identity
): boolean => !canConnect(integration, identity) && !isAdmin(identity.role);

/** Whether this person can sign in again to `connection`, as core decides it. */
export const canReconnect = (
  connection: ListedConnection,
  integration: Pick<Integration, "offered" | "login" | "companyClient">,
  identity: Pick<Identity, "role">
): boolean => canSignInAgain(connection, integration, identity);

/**
 * The connection an integration's page offers to sign in to again: the
 * first whose access ran out that this person may sign in to again. An
 * active one has nothing to sign in to again: connect refuses it as
 * already connected.
 */
export const signInAgainTarget = (
  integration: Integration,
  identity: Pick<Identity, "role">
): ListedConnection | undefined =>
  integration.connections.find(
    (connection) =>
      connection.status === "needs_reauth" &&
      canReconnect(connection, integration, identity)
  );

const styles = stylex.create({
  title: { display: "flex", alignItems: "center", gap: space[3] },
  body: { display: "grid", gap: space[4] },
  part: { display: "grid", gap: space[2] },
  // A secondary action on its own line: as wide as its words.
  aside: { justifySelf: "start" },
  // What the choice adds up to gives way to the button: one line, cut short.
  foot: {
    overflow: "hidden",
    flexBasis: 0,
    flexGrow: 1,
    minWidth: 0,
    alignSelf: "center",
  },
  waiting: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space[2],
  },
});

/**
 * Starting the sign-in at core, which answers with the provider's address
 * to send the browser to. "Try again" starts another attempt while one is
 * still waiting: only the newest attempt counts, so an older one that
 * answers late neither sends the browser away nor ends the wait. `attempt`
 * numbers them, so the waiting row starts over with each. `onFailed` hears
 * the error of the newest attempt, and gives the words for it where the
 * dialog has its own; otherwise it is said in the page's words for its
 * code.
 */
const useSignInStart = () => {
  const core = useCore();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [support, setSupport] = useState<Support>();
  const newest = useRef(0);
  // Closed, the dialog's attempts count no more: one that answers later
  // neither sends the browser away nor says it failed.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  const begin = async (
    action: (session: Session) => Promise<{ url: string }>,
    onFailed?: (error: unknown) => string | undefined
  ): Promise<void> => {
    newest.current += 1;
    const mine = newest.current;
    const current = (): boolean => !closed.current && newest.current === mine;
    setAttempt(mine);
    setBusy(true);
    setFailure(undefined);
    setSupport(undefined);
    try {
      const started = await core.withSession(action);
      if (current()) {
        // Still busy: the browser leaves for the provider.
        goTo(started);
      }
    } catch (error) {
      if (current()) {
        setFailure(onFailed?.(error) ?? failureText(error));
        setSupport(supportOfError(error));
        setBusy(false);
      }
    }
  };
  return { attempt, begin, busy, failure, support };
};

/** How long a start may take before the dialog offers to try again. */
const takingLongMs = 6000;

/**
 * Whether an admin may enter the company's client again in place of the
 * one it has, while connecting it: when its vendor turned that one down,
 * or it was rotated there.
 */
const replacesClient = (
  integration: Pick<Integration, "companyClient">,
  identity: Pick<Identity, "role">,
  again: ListedConnection | undefined
): boolean =>
  again === undefined &&
  integration.companyClient === "entered" &&
  isAdmin(identity.role);

/** The way to enter the company's client again, until it was chosen. */
const EnterClientAgain = ({
  replaceable,
  renewing,
  onEnter,
}: {
  replaceable: boolean;
  renewing: boolean;
  onEnter: () => void;
}) => {
  const { t } = useLingui();
  return replaceable && !renewing ? (
    <Button onClick={onEnter} size="sm" style={styles.aside} variant="outline">
      {t`Enter the client again`}
    </Button>
  ) : null;
};

/**
 * What the dialog says of the client the company registered at `app`'s
 * vendor: why it is entered first, what entering it again does, and the
 * words for a start connect turned down for it. A start that needed a
 * client, or whose client another admin's beat, reads the page again, so
 * the dialog asks for what it needs now (`companyClient`): a member is
 * told an admin connects it, an admin to enter it.
 */
const useClientWords = (app: string, identity: Pick<Identity, "role">) => {
  const { t } = useLingui();
  const router = useRouter();
  return {
    first: t`${app} signs in through an app your company registers with ${app}. Register one with the redirect URL below and enter its client ID and secret: everyone who connects ${app} then signs in through it.`,
    again: t`Enter the client ID and secret of the app your company registered with ${app}. Everyone signed in to ${app} through the client it has now then has to sign in again. Access given through the previous app stays valid at ${app} until that app or its secret is turned off there.`,
    failed: (error: unknown): string | undefined => {
      const code = connectionErrors.codeOf(error);
      if (
        code !== "connection.client_required" &&
        code !== "connection.client_changed"
      ) {
        return undefined;
      }
      void router.invalidate();
      if (code === "connection.client_changed") {
        return undefined;
      }
      return isAdmin(identity.role)
        ? t`${app} needs your company's client first. Enter its client ID and secret.`
        : t`An admin connects this for everyone.`;
    },
  };
};

/**
 * While core starts the sign-in: a spinner and, once it takes long, a way
 * to try again. Trying again is held to what the dialog's button is: with
 * every tool switched off meanwhile, there is nothing to start.
 */
const Starting = ({
  app,
  disabled,
  onRetry,
}: {
  app: string;
  disabled: boolean;
  /** Trying again; none offered without it. */
  onRetry: (() => void) | undefined;
}) => {
  const [long, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setLong(true);
    }, takingLongMs);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.waiting)}>
      {long && onRetry !== undefined ? (
        <Button disabled={disabled} onClick={onRetry} size="xs" variant="ghost">
          {t`Taking long? Try again`}
        </Button>
      ) : null}
      <output {...stylex.props(styles.waiting)}>
        <Spinner aria-hidden />
        <Text as="span" size="sm">
          {t`Waiting for ${app}`}
        </Text>
      </output>
    </div>
  );
};

/** The dialog's main action; while core starts the sign-in, the waiting row instead. */
const MainAction = ({
  app,
  attempt,
  busy,
  disabled = false,
  retries = true,
  form,
  onStart,
  children,
}: {
  app: string;
  /** Which attempt is waiting: each starts the waiting row over. */
  attempt: number;
  busy: boolean;
  disabled?: boolean;
  /**
   * The id of the form it submits, whose submit starts: Enter in any of
   * its fields presses it, and does nothing while it is disabled. Without
   * one, pressing it starts.
   */
  form?: string;
  /**
   * Whether a start that takes long may be tried again meanwhile. Not
   * where each start makes something of its own, which the first, still
   * under way, would make too.
   */
  retries?: boolean;
  onStart: () => void;
  children: ReactNode;
}) =>
  // Each state its own key, so the one that comes in arrives anew (and
  // each attempt's waiting row starts over), rather than swapping in place.
  busy ? (
    <div
      data-slot="fade-in"
      key={`starting-${attempt}`}
      {...stylex.props(fadeIn)}
    >
      <Starting
        app={app}
        disabled={disabled}
        onRetry={retries ? onStart : undefined}
      />
    </div>
  ) : (
    <Button
      data-slot="fade-in"
      disabled={disabled}
      form={form}
      key="ready"
      onClick={form === undefined ? onStart : undefined}
      type={form === undefined ? "button" : "submit"}
    >
      {children}
    </Button>
  );

/** The dialog's parts: its head, the body that scrolls, and the footer that stays. */
const Parts = ({
  integration,
  title,
  description,
  children,
  failure,
  support,
  trust,
  foot,
  action,
}: {
  integration: Integration;
  title: string;
  description: string;
  children?: ReactNode;
  /** Why something failed, over the trust line. */
  failure: string | undefined;
  /** What a refusal names for support, under why it failed. */
  support?: Support | undefined;
  trust: ReactNode;
  /** A line beside the action, such as what the choice adds up to. */
  foot?: string;
  action: ReactNode;
}) => (
  <>
    <DialogHeader>
      <div {...stylex.props(styles.title)}>
        <AppLogo logo={integration.logo} name={integration.name} size="sm" />
        <DialogTitle>{title}</DialogTitle>
      </div>
      <DialogDescription>{description}</DialogDescription>
    </DialogHeader>
    <DialogBody>
      <div {...stylex.props(styles.body)}>
        {children}
        {failure === undefined ? null : (
          <Alert variant="destructive">
            <AlertTitle>{failure}</AlertTitle>
            {support === undefined ? null : <SupportDetails {...support} />}
          </Alert>
        )}
        {trust}
      </div>
    </DialogBody>
    <DialogFooter>
      <span {...stylex.props(styles.foot)}>
        {foot === undefined ? null : (
          <Text as="span" color="muted" size="sm" truncate>
            {foot}
          </Text>
        )}
      </span>
      {action}
    </DialogFooter>
  </>
);

/** An admin's choice: connect for themselves, or for everyone, on one control. */
const ScopeChoice = ({
  scope,
  onScope,
}: {
  scope: ConnectionScope;
  onScope: (scope: ConnectionScope) => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.part)}>
      <Text as="span" size="sm" weight="medium">
        {t`Who uses it`}
      </Text>
      <ToggleGroup
        aria-label={t`Who uses it`}
        fullWidth
        onValueChange={(value) => {
          const [next] = value;
          if (next === "personal" || next === "shared") {
            onScope(next);
          }
        }}
        size="sm"
        value={[scope]}
      >
        <ToggleGroupItem value="personal">{t`Just for you`}</ToggleGroupItem>
        <ToggleGroupItem value="shared">{t`For the company`}</ToggleGroupItem>
      </ToggleGroup>
      <Text color="muted" size="xs">
        {scope === "shared"
          ? t`Nobody uses it in chat until you choose who may, and Apps and workflows only through the permissions you grant.`
          : t`Only you can use it.`}
      </Text>
    </div>
  );
};

/**
 * The key a connector's server takes, typed in here and never shown: it
 * stays in this form until it goes to core, and the form never submits
 * itself (Enter connects, through `onSubmit`), so it never reaches an
 * address or the history.
 */
const KeyEntry = ({
  value,
  disabled,
  onChange,
  onSubmit,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) => {
  const { t } = useLingui();
  return (
    <form
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && value !== "") {
          onSubmit();
        }
      }}
      {...stylex.props(styles.part)}
    >
      <Field>
        <FieldLabel>{t`Key`}</FieldLabel>
        <SecretInput
          disabled={disabled}
          onValueChange={onChange}
          required
          spellCheck={false}
          value={value}
        />
      </Field>
    </form>
  );
};

/**
 * The client a company registered at the vendor of a built-in that signs
 * in with one (`companyClient`), as an admin types it: while it needs one,
 * or once they chose to enter the one it has `again`. What is typed,
 * whether the ID or the secret is still missing, and what the sign-in's
 * start sends, each without the spaces around it a paste brings. Only an
 * admin's: connect refuses one from anyone else.
 */
const useEnteredClient = (
  integration: Pick<Integration, "companyClient">,
  identity: Pick<Identity, "role">,
  again: boolean
) => {
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const needed =
    isAdmin(identity.role) &&
    (integration.companyClient === "needed" ||
      (again && integration.companyClient === "entered"));
  const typed = { id: id.trim(), secret: secret.trim() };
  return {
    needed,
    id,
    secret,
    handleId: setId,
    handleSecret: setSecret,
    missing: needed && (typed.id === "" || typed.secret === ""),
    sent: needed ? { client: typed } : {},
  };
};
type EnteredClient = ReturnType<typeof useEnteredClient>;

/**
 * The client a company registered at the vendor of a built-in that needs
 * one, as an admin enters it while connecting it: the redirect URL to
 * register first, then the client's ID and secret. Nothing otherwise.
 */
const ClientEntry = ({
  app,
  disabled,
  entered,
  onSubmit,
}: {
  app: string;
  disabled: boolean;
  entered: EnteredClient;
  onSubmit: () => void;
}) => {
  const { t } = useLingui();
  if (!entered.needed) {
    return null;
  }
  return (
    <form
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && !entered.missing) {
          onSubmit();
        }
      }}
      {...stylex.props(styles.body)}
    >
      <RedirectAddress />
      <Field>
        <FieldLabel>{t`Client ID`}</FieldLabel>
        <Input
          autoComplete="off"
          disabled={disabled}
          onValueChange={entered.handleId}
          required
          spellCheck={false}
          value={entered.id}
        />
        <FieldDescription>
          {t`The client ID ${app} shows for the app you registered.`}
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel>{t`Client secret`}</FieldLabel>
        <SecretInput
          disabled={disabled}
          onValueChange={entered.handleSecret}
          required
          spellCheck={false}
          value={entered.secret}
        />
        <FieldDescription>
          {t`Grasp keeps it sealed and never shows it again.`}
        </FieldDescription>
      </Field>
    </form>
  );
};

/** Whether every field of `fields` that is needed has something typed in it. */
const filledIn = (
  fields: readonly ToolkitKeyField[],
  values: Readonly<Record<string, string>>
): boolean =>
  fields.every(
    ({ name, required }) => !required || (values[name] ?? "") !== ""
  );

/**
 * The fields a native app's login asks for (`CatalogEntry.login`), as the
 * form asks for them: each needed, labelled by the name its connector
 * declares, which is not translated; the one that names the account shown
 * as it is typed, every other hidden.
 */
const loginFields = (login: CatalogLogin): ToolkitKeyField[] =>
  login.fields.map((name) => ({
    name,
    label: name,
    description: null,
    required: true,
    secret: name !== login.account,
  }));

/**
 * What an admin types to connect with more than a key: a Composio
 * toolkit's fields, as Composio describes each, or a native app's login
 * fields. A secret one is a password, never filled back in; the others
 * are typed in the clear; nothing is suggested in either. Each value goes
 * on exactly as typed or pasted. The values
 * stay in this form until they go to core, and the form never submits
 * itself: its submit (Enter in a field, or the dialog's main action naming
 * it by `id`) is `onSubmit`, so they never reach an address or the
 * history.
 */
const KeyFields = ({
  id,
  fields,
  values,
  disabled,
  onChange,
  onSubmit,
}: {
  id?: string;
  fields: readonly ToolkitKeyField[];
  values: Readonly<Record<string, string>>;
  disabled: boolean;
  onChange: (name: string, value: string) => void;
  onSubmit?: () => void;
}) => {
  const { t } = useLingui();
  return (
    <form
      id={id}
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) {
          onSubmit?.();
        }
      }}
      {...stylex.props(styles.part)}
    >
      {fields.map(({ name, label, description, required, secret }) => (
        <Field key={name}>
          <FieldLabel>{required ? label : t`${label} (optional)`}</FieldLabel>
          {/* Not a SecretInput, which trims what is pasted: a password
              reaches its app exactly as given, spaces and all. */}
          <Input
            autoComplete="off"
            disabled={disabled}
            onValueChange={(value) => {
              onChange(name, value);
            }}
            required={required}
            secret={secret}
            spellCheck={false}
            type={secret ? "password" : "text"}
            value={values[name] ?? ""}
          />
          {description === null ? null : (
            <FieldDescription>{description}</FieldDescription>
          )}
          <FieldError match="valueMissing">{t`Fill in ${label}.`}</FieldError>
        </Field>
      ))}
    </form>
  );
};

/**
 * Signing in to a native provider or a connector made from a URL: who uses
 * it (an admin chooses), then signing in, typing the key a connector's
 * server takes, or typing a native app's login fields. A connector reached
 * through the company network is shared only, and so is a login app,
 * which only admins connect, and whatever Grasp's staff connect, so there
 * is nothing to choose.
 */
const NativeConnect = ({
  integration,
  identity,
  again,
  newClient,
  returnTo,
}: {
  integration: Integration;
  identity: Identity;
  /** The connection to sign in to again, keeping its scope. */
  again: ListedConnection | undefined;
  /** Opened to enter the company's client again (`companyClient`). */
  newClient: boolean;
  returnTo: string;
}) => {
  const { attempt, begin, busy, failure, support } = useSignInStart();
  const { t } = useLingui();
  const address = integration.companyNetwork;
  const { login } = integration;
  // Grasp's staff make no connection of their own (connect refuses it):
  // only one for the company, with nothing to choose. Nor does anyone of
  // a login app, whose account proves no person's own.
  const mayOwn =
    address === undefined && login === undefined && !identity.staff;
  const [scope, setScope] = useState<ConnectionScope>(
    again?.scope ?? (mayOwn ? "personal" : "shared")
  );
  const [key, setKey] = useState("");
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const replaceable = replacesClient(integration, identity, again);
  const [renewing, setRenewing] = useState(newClient);
  const entered = useEnteredClient(integration, identity, renewing);
  const clientWords = useClientWords(integration.name, identity);
  const fields = login === undefined ? undefined : loginFields(login);
  const formId = useId();
  const withKey = integration.auth === "key";
  const app = integration.name;
  // Where its sign-in page is, as the catalog names it: any public host
  // can draw a look-alike one.
  const host = integration.signInHost;
  const start = async (): Promise<void> => {
    if (login !== undefined) {
      await begin(
        async (session) =>
          await session.connections.connectWithKey({
            provider: integration.id,
            scope,
            fields: values,
            returnTo,
          }),
        // The app refused what was typed: said so, and kept to be put
        // right. Anything else clears every field.
        (error) => {
          const refused =
            connectionErrors.codeOf(error) === "connection.provider_refused";
          if (!refused) {
            setValues({});
          }
          return refused
            ? t`${app} didn't accept these sign-in details. Check them and try again.`
            : undefined;
        }
      );
      return;
    }
    await begin(
      async (session) =>
        withKey
          ? await session.connections.connectWithKey({
              provider: integration.id,
              scope,
              key,
              returnTo,
            })
          : await session.connections.start({
              provider: integration.id,
              scope,
              returnTo,
              ...entered.sent,
            }),
      clientWords.failed
    );
  };
  // Why it is connected as it is: through the company's network, once for
  // everyone; with a login's fields, once for everyone; with the key its
  // server takes; or by signing in.
  const description = (): string => {
    // The company's client first: signing in again needs it too.
    if (entered.needed) {
      return replaceable ? clientWords.again : clientWords.first;
    }
    if (again !== undefined) {
      return t`Its access ran out. Sign in again to keep it working.`;
    }
    if (address !== undefined) {
      return t({
        message: `Grasp reaches it through your company network at ${address}. It is connected once, for everyone: your organization uses it through the permissions you grant.`,
        comment:
          "{address} is the server's address inside the company's network, e.g. http://10.0.0.8:8080.",
      });
    }
    if (login !== undefined) {
      return t`Sign in with the ${app} account Grasp should use. It is connected once, for everyone: your organization uses it through the permissions you grant.`;
    }
    return withKey
      ? t`Through ${app}'s own MCP server, which carries out what you allow. Grasp keeps the access in your deployment, and your workflows can use it once it is connected.`
      : t`Sign in at ${app} to connect it. It takes about a minute.`;
  };
  const titleOf = (): string => {
    if (again !== undefined) {
      return t`Sign in to ${app} again`;
    }
    return entered.needed && replaceable
      ? t`Enter the client for ${app} again`
      : t`Connect ${app}`;
  };
  const trust = (): string => {
    if (login !== undefined) {
      return t`Grasp keeps these sign-in details sealed, uses them only to sign in to ${app}, and never shows them again.`;
    }
    if (withKey) {
      return t`The key its server takes. Grasp keeps it sealed and never shows it again.`;
    }
    return host === undefined
      ? t`You sign in on ${app}’s own page. The access stays in your deployment, and Grasp uses it only for what you allow.`
      : t({
          message: `You sign in at ${host}. The access stays in your deployment, and Grasp uses it only for what you allow.`,
          comment:
            "{host} is the web address of the sign-in page, e.g. login.microsoftonline.com.",
        });
  };
  return (
    <Parts
      action={
        <MainAction
          app={app}
          attempt={attempt}
          busy={busy}
          disabled={
            fields === undefined
              ? (withKey && key === "") || entered.missing
              : !filledIn(fields, values)
          }
          form={fields === undefined ? undefined : formId}
          onStart={() => {
            void start();
          }}
          // A key, or the company's client, is made into something of its
          // own by the start: tried again while the first is under way, it
          // would be turned down as a change the first one made.
          retries={!withKey && !entered.needed}
        >
          {withKey ? t`Connect ${app}` : t`Sign in to ${app}`}
        </MainAction>
      }
      description={description()}
      failure={failure}
      support={support}
      integration={integration}
      title={titleOf()}
      trust={<TrustLine words={trust()} />}
    >
      {again === undefined && mayOwn && isAdmin(identity.role) ? (
        <ScopeChoice onScope={setScope} scope={scope} />
      ) : null}
      <EnterClientAgain
        onEnter={() => {
          setRenewing(true);
        }}
        replaceable={replaceable}
        renewing={renewing}
      />
      <ClientEntry
        app={app}
        disabled={busy}
        entered={entered}
        onSubmit={() => {
          void start();
        }}
      />
      {fields === undefined && withKey ? (
        <KeyEntry
          disabled={busy}
          onChange={setKey}
          onSubmit={() => {
            void start();
          }}
          value={key}
        />
      ) : null}
      {fields === undefined ? null : (
        <KeyFields
          disabled={busy}
          fields={fields}
          id={formId}
          onChange={(name, value) => {
            setValues((had) => ({ ...had, [name]: value }));
          }}
          onSubmit={() => {
            void start();
          }}
          values={values}
        />
      )}
    </Parts>
  );
};

/**
 * Disconnects the connections a toolkit's new one replaces, first:
 * Composio's account can't be signed in to again, and the same account
 * can't be connected twice.
 */
const disconnectReplaced = async (
  session: Session,
  replacing: readonly ListedConnection[]
): Promise<void> => {
  await Promise.all(
    replacing.map(async ({ id }) => await session.connections.disconnect(id))
  );
};

/** A toolkit's tools, sorted, or why core couldn't list them. */
const useSortedTools = (
  integration: Integration
): {
  sorted: SortedTool[] | undefined;
  failure: string | undefined;
} => {
  const { i18n } = useLingui();
  const { source, id } = integration;
  const core = useCore();
  const [listed, setListed] = useState<Loaded<CatalogTool[]>>();
  useEffect(() => {
    const left = new AbortController();
    const read = async (): Promise<void> => {
      const loaded = await loadFromCore(
        core,
        async (session) => await session.connections.catalogTools(source, id),
        left.signal
      );
      if (!left.signal.aborted) {
        setListed(loaded);
      }
    };
    void read();
    return () => {
      left.abort();
    };
  }, [core, source, id]);
  const tools = listed?.state === "ready" ? listed.data : undefined;
  const sorted = tools === undefined ? undefined : sortTools(tools, id);
  const failure =
    listed === undefined || listed.state === "ready"
      ? undefined
      : (notLoadedText(listed, i18n) ?? undefined);
  return { sorted, failure };
};

/** The fields a toolkit that takes a key asks for; none read for one that signs in. */
const useKeyFields = (
  id: string,
  key: boolean
): Loaded<ToolkitKeyField[]> | undefined => {
  const core = useCore();
  const [loaded, setLoaded] = useState<Loaded<ToolkitKeyField[]>>();
  useEffect(() => {
    const left = new AbortController();
    const read = async (): Promise<void> => {
      const answer = await loadFromCore(
        core,
        async (session) => await session.connections.keyFields(id),
        left.signal
      );
      if (!left.signal.aborted) {
        setLoaded(answer);
      }
    };
    if (key) {
      void read();
    }
    return () => {
      left.abort();
    };
  }, [core, id, key]);
  return loaded;
};

/** A key toolkit's fields, what is typed in them, and whether every one it needs is filled. */
const useKeyEntry = (id: string, key: boolean) => {
  const { i18n } = useLingui();
  const loaded = useKeyFields(id, key);
  const [values, setValues] = useState<Record<string, string>>({});
  const fields = loaded?.state === "ready" ? loaded.data : undefined;
  const filled = !key || (fields !== undefined && filledIn(fields, values));
  const failure =
    loaded === undefined || loaded.state === "ready"
      ? undefined
      : (notLoadedText(loaded, i18n) ?? undefined);
  const handleChange = (name: string, value: string): void => {
    setValues((current) => ({ ...current, [name]: value }));
  };
  return {
    fields,
    values,
    filled,
    failure,
    loading: key && loaded === undefined,
    handleChange,
  };
};

/**
 * Where a toolkit's choice starts: what `from`, a connection that stopped
 * working, allowed of what the toolkit still lists, each tool keeping the
 * resource it was held to, and a read only where Composio tags the tool
 * read-only; otherwise every tool that only looks.
 */
const startOf = (
  sorted: readonly SortedTool[],
  from: ListedConnection | undefined
): AllowedTool[] => {
  if (from === undefined) {
    return startingChoice(sorted);
  }
  const readOnly = new Map(
    sorted.map(({ tool }) => [tool.name, tool.readOnly] as const)
  );
  // A read only where Composio tags the tool read-only: connect refuses
  // any other, so one the stopped connection held as a read starts as
  // a write.
  return allowedOf(from)
    .filter(({ name }) => readOnly.has(name))
    .map((tool) =>
      tool.read && readOnly.get(tool.name) !== true
        ? { ...tool, read: false }
        : tool
    );
};

/**
 * Connecting a Composio toolkit, for an admin: what Grasp may do, the
 * consent as written behind the trust line, then signing in, or, for one
 * that takes a key, the key typed in here. A Read tool runs without asking;
 * a call of any other waits for its person to confirm it wherever a person
 * is there (chat, an App they use), and a workflow's run makes it as a step.
 */
const ToolkitConnect = ({
  integration,
  replacing,
  startFrom,
  returnTo,
}: {
  integration: Integration;
  replacing: readonly ListedConnection[];
  startFrom: ListedConnection | undefined;
  returnTo: string;
}) => {
  const { attempt, begin, busy, failure, support } = useSignInStart();
  const { t } = useLingui();
  const [chosen, setChosen] = useState<AllowedTool[]>();
  const app = integration.name;
  const { id } = integration;
  const key = integration.auth === "key";
  const { sorted, failure: notListed } = useSortedTools(integration);
  const entry = useKeyEntry(id, key);
  const allowed =
    chosen ?? (sorted === undefined ? [] : startOf(sorted, startFrom));
  const tally = useTallyWords(allowed);
  const connect = async (): Promise<void> => {
    await begin(async (session) => {
      await disconnectReplaced(session, replacing);
      // The consent word for word as the dialog holds it: core records its hash.
      return key
        ? await session.connections.connectToolkitWithKey({
            toolkit: id,
            tools: toolRules(allowed),
            consent: composioKeyConsentText,
            values: entry.values,
            returnTo,
          })
        : await session.connections.connectToolkit({
            toolkit: id,
            tools: toolRules(allowed),
            consent: composioConsentText,
            returnTo,
          });
    });
  };
  return (
    <Parts
      action={
        <MainAction
          app={app}
          attempt={attempt}
          busy={busy}
          disabled={allowed.length === 0 || !entry.filled}
          onStart={() => {
            void connect();
          }}
          retries={!key}
        >
          {key ? t`Allow and connect` : t`Allow and sign in`}
        </MainAction>
      }
      description={
        key
          ? t`Choose what Grasp may do in ${app}, then enter its key.`
          : t`Choose what Grasp may do in ${app}, then sign in there.`
      }
      failure={failure ?? notListed ?? entry.failure}
      support={failure === undefined ? undefined : support}
      foot={tally}
      integration={integration}
      title={
        startFrom === undefined ? t`Connect ${app}` : t`Connect ${app} again`
      }
      trust={
        <TrustLine
          consent={key ? composioKeyConsentText : composioConsentText}
          words={
            key
              ? t`Composio keeps the key in its cloud. Grasp uses it only for what you allow.`
              : t`You sign in at ${app}. Composio keeps the access in its cloud, and Grasp uses it only for what you allow.`
          }
        />
      }
    >
      {sorted === undefined && notListed === undefined ? (
        <LoadingLines />
      ) : null}
      {sorted === undefined ? null : (
        <div {...stylex.props(fadeIn)}>
          <PermissionChoice
            allowed={allowed}
            app={app}
            onAllowed={setChosen}
            sorted={sorted}
          />
        </div>
      )}
      {entry.loading ? <LoadingLines /> : null}
      {entry.fields === undefined ? null : (
        <KeyFields
          disabled={busy}
          fields={entry.fields}
          onChange={entry.handleChange}
          values={entry.values}
        />
      )}
    </Parts>
  );
};

const noneReplaced: readonly ListedConnection[] = [];

/**
 * The dialog: connecting `integration`, or signing in again to `again`.
 * Open only for someone `canConnect` or `canReconnect` allows. The flow
 * sends the browser back to `returnTo`: by default the integration's page.
 */
export const ConnectDialog = ({
  integration,
  identity,
  again,
  replacing = noneReplaced,
  startFrom,
  newClient = false,
  returnTo,
  open,
  onOpenChange,
}: {
  integration: Integration;
  identity: Identity;
  again?: ListedConnection;
  /**
   * Opened to enter the company's client of a built-in again, in place of
   * the one it has (`companyClient` "entered"): an admin's.
   */
  newClient?: boolean;
  /**
   * A toolkit's key connections that stopped working, disconnected as its
   * new key is added: connect keeps one key connection of a toolkit.
   */
  replacing?: readonly ListedConnection[];
  /**
   * A toolkit's connection that stopped working, which this one is
   * connected again beside: the choice starts from what it allowed.
   */
  startFrom?: ListedConnection;
  returnTo?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => (
  <Dialog onOpenChange={onOpenChange} open={open}>
    <DialogContent>
      {/* Only while open, so each opening starts afresh. */}
      {open && integration.source !== "composio" ? (
        <NativeConnect
          again={again}
          identity={identity}
          integration={integration}
          newClient={newClient}
          returnTo={
            returnTo ?? returnToOf(integration.key, again !== undefined)
          }
        />
      ) : null}
      {open && integration.source === "composio" ? (
        <ToolkitConnect
          integration={integration}
          replacing={replacing}
          returnTo={returnTo ?? returnToOf(integration.key)}
          startFrom={startFrom}
        />
      ) : null}
    </DialogContent>
  </Dialog>
);
