import type { ViewedApp } from "@grasp-os/shared/apps";
import type { CatalogTool } from "@grasp-os/shared/connector-catalog";
import {
  bindingNameSchema,
  permissionMaxActions,
} from "@grasp-os/shared/permissions";
import type {
  Permission,
  PermissionRequest,
} from "@grasp-os/shared/permissions";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { Checkbox, CheckboxGroup } from "@grasp-os/ui/components/checkbox";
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
  FieldError,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import { ScrollArea } from "@grasp-os/ui/components/scroll-area";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { Text } from "@grasp-os/ui/components/text";
import { toast } from "@grasp-os/ui/components/toast";
import { Icon, KeyIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";

import { grantReviewed, workflowNamed } from "../activity/pending.tsx";
import { connectionName } from "../connections/connection-name.ts";
import { integrationsOf } from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";
import { changeThenRefresh } from "../core/change-then-refresh.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { useCore } from "../core/use-core.ts";
import { formatDateTime, formatList } from "../format.ts";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import type { AccessNames, AppAccess } from "./app-access.ts";
import { buildsApp } from "./app-role.ts";
import { nextBindingName } from "./binding-connect.ts";
import { brainGrantName } from "./brain-grant-name.ts";

// Asking for a permission for an App's App outside chat, on its
// Integrations tab (`permissions.request`), and the App's requests still
// waiting for an admin. Core takes a request only from the App's builders,
// and only for what the App may hold: a connection, by the tools it may
// call, under a name that tells it apart from the App's other access. A request
// allows nothing until an admin grants it, from what they review; this
// page only asks. The connections offered are those the person sees; core
// refuses any the App can't hold (a connection that isn't there) with its
// reason.

/** What a request names, as a client sends it. */
type AskedObject = PermissionRequest["object"];

/** A connection the person sees, with the name of its integration. */
interface Connectable {
  id: string;
  label: string;
  source: Integration["source"];
  provider: string;
}

/** The connections the App may ask for, each by its integration and account. */
const connectablesOf = (
  { connections }: AppAccess,
  { catalog }: AccessNames
): Connectable[] =>
  integrationsOf(catalog ?? [], connections).flatMap((integration) =>
    integration.connections
      .filter(({ status }) => status !== "disconnected")
      .map((connection) => ({
        id: connection.id,
        label: connectionName(integration.name, connection.accountName),
        source: connection.source,
        provider: connection.provider,
      }))
  );

const styles = stylex.create({
  // The tools of a connection scroll inside the dialog, so it keeps its
  // size with a connection of sixty.
  tools: { maxHeight: "15rem" },
  failure: { marginTop: space[3], marginInline: space[4] },
});

/**
 * How a request names what it asks for, in the words the person knows it
 * by: a connection as the dialog offers it, a workflow by its name, the
 * Brain with its teams (`brainGrantName`).
 */
const objectName = (
  { object, workflowNames }: Permission,
  connections: readonly Connectable[],
  teams: AccessNames["teams"],
  words: { connection: string }
): string => {
  switch (object.type) {
    case "connection": {
      const { connectionId } = object;
      const found = connections.find(({ id }) => id === connectionId);
      return found === undefined ? words.connection : found.label;
    }
    case "workflow": {
      return workflowNamed(object.workflowId, workflowNames);
    }
    case "platform": {
      return brainGrantName(object.teams ?? [], teams);
    }
    case "app": {
      // Never an App's: only agents and workflows call an App's functions.
      return object.appId;
    }
    default: {
      return object satisfies never;
    }
  }
};

/** The tools of the connection chosen, to tick those the App may call. */
const ToolChoice = ({
  connection,
  chosen,
  onChange,
}: {
  connection: Connectable;
  chosen: readonly string[];
  onChange: (tools: string[]) => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const [tools, setTools] = useState<Loaded<CatalogTool[]>>();
  // Counts the tries, so Try again reads them again.
  const [tried, setTried] = useState(0);
  useEffect(() => {
    const left = new AbortController();
    const read = async (): Promise<void> => {
      const loaded = await loadFromCore(
        core,
        async (session) =>
          await session.connections.catalogTools(
            connection.source,
            connection.provider
          ),
        left.signal
      );
      if (!left.signal.aborted) {
        setTools(loaded);
      }
    };
    void read();
    return () => {
      left.abort();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `tried` says when to read again
  }, [connection.provider, connection.source, core, tried]);
  if (tools === undefined) {
    return <LoadingLines lines={2} />;
  }
  if (tools.state !== "ready") {
    return (
      <NotLoadedState
        again={() => {
          setTried(tried + 1);
        }}
        heading="h3"
        page={tools}
      />
    );
  }
  const choices = tools.data;
  const full = chosen.length >= permissionMaxActions;
  return (
    <Field>
      <FieldLabel>{t`What the App may do with it`}</FieldLabel>
      <ScrollArea
        aria-label={t`What the App may do with it`}
        style={styles.tools}
      >
        <CheckboxGroup onValueChange={onChange} value={[...chosen]}>
          {choices.map((tool) => (
            <Field key={tool.name} orientation="horizontal">
              <Checkbox
                disabled={full && !chosen.includes(tool.name)}
                value={tool.name}
              />
              <FieldContent>
                <FieldLabel>{tool.name}</FieldLabel>
                {tool.description === null ? null : (
                  <FieldDescription>{tool.description}</FieldDescription>
                )}
              </FieldContent>
            </Field>
          ))}
        </CheckboxGroup>
      </ScrollArea>
    </Field>
  );
};

/** Asking for a connection's tools, under a name. */
const AskDialog = ({
  app,
  connections,
  permissions,
  onClose,
  onAsked,
}: {
  app: string;
  connections: readonly Connectable[];
  /** What the App holds or asked for, whose names are taken. */
  permissions: readonly Permission[];
  onClose: () => void;
  onAsked: () => void;
}) => {
  const { t } = useLingui();
  const formId = useId();
  const { busy, failure, run } = useCoreAction();
  const [target, setTarget] = useState<string | null>(null);
  const [tools, setTools] = useState<string[]>([]);
  const [binding, setBinding] = useState("");
  const connection = connections.find(({ id }) => id === target);
  const named = bindingNameSchema.safeParse(binding).success;
  const asked: AskedObject | undefined =
    connection === undefined
      ? undefined
      : { type: "connection", connectionId: connection.id };
  const ready = asked !== undefined && tools.length > 0 && named;
  const ask = async (): Promise<void> => {
    if (asked === undefined) {
      return;
    }
    const permission = await run(
      async (session) =>
        await session.permissions.request({
          subject: { type: "app", appId: app },
          object: asked,
          actions: tools,
          binding,
        })
    );
    if (permission === undefined) {
      // The dialog stays open, with core's reason in it.
      throw new Error("Not asked");
    }
    onAsked();
    onClose();
  };
  const targets = connections.map(({ id, label }) => ({
    value: id,
    label,
  }));
  const choose = (value: string): void => {
    setTarget(value);
    setTools([]);
    const label = targets.find((each) => each.value === value)?.label ?? "";
    setBinding(nextBindingName(label, permissions));
  };
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Ask for access for this App`}</DialogTitle>
          <DialogDescription>
            {t`The request allows nothing until an admin grants it. They see what the app asks for and decide.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
            }}
          >
            <Field>
              <FieldLabel>{t`Connection`}</FieldLabel>
              <Select
                items={targets}
                onValueChange={(value) => {
                  if (value !== null) {
                    choose(value);
                  }
                }}
                value={target}
              >
                <SelectTrigger>
                  <SelectValue placeholder={t`Choose one`} />
                </SelectTrigger>
                <SelectContent />
              </Select>
            </Field>
            {connection === undefined ? null : (
              <ToolChoice
                chosen={tools}
                connection={connection}
                onChange={setTools}
              />
            )}
            <Field data-invalid={binding !== "" && !named}>
              <FieldLabel>{t`Name of this access`}</FieldLabel>
              <Input
                maxLength={64}
                onValueChange={setBinding}
                value={binding}
              />
              {binding === "" || named ? (
                <FieldDescription>
                  {t`Tells this access apart from the App's other access. Capital letters, digits and underscores, starting with a letter, such as CRM.`}
                </FieldDescription>
              ) : (
                <FieldError match>
                  {t`Use capital letters, digits and underscores, starting with a letter, and not a name the platform uses itself.`}
                </FieldError>
              )}
            </Field>
            {failure === undefined ? null : (
              <Alert variant="destructive">
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            )}
          </Form>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button
            disabled={busy || !ready}
            errorText={t`Could not ask`}
            loadingText={t`Asking`}
            onClick={ask}
            variant="default"
          >
            {t`Ask an admin`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** The App's requests waiting for an admin, and asking for another. */
const RequestsView = ({
  app,
  version,
  access,
  names,
  asks,
  decides,
}: {
  app: string;
  version: number | null;
  access: AppAccess;
  names: AccessNames;
  /** Whether the person may ask: not on an archived App. */
  asks: boolean;
  /** Whether the person may approve requests inline (org admin, not archived). */
  decides: boolean;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  const [asking, setAsking] = useState(false);
  const { permissions } = access;
  const requested = permissions.filter(({ status }) => status === "requested");
  const connections = connectablesOf(access, names);
  const refresh = async (): Promise<void> => {
    // `sync` waits for the page's reads, so the controls stay off until then.
    await router.invalidate({ sync: true });
  };
  const unnamed = {
    connection: t`A connection`,
  };
  const grant = (permission: Permission): void => {
    void run(async (session) => {
      await changeThenRefresh(async () => {
        await grantReviewed(session.permissions, permission, version);
        toast.success(t`Approved access`);
      }, refresh);
    });
  };
  return (
    <Card size="sm" asChild>
      <section aria-label={t`Access waiting for an admin`}>
        <CardHeader>
          <CardTitle level={3}>{t`Access waiting for an admin`}</CardTitle>
          <CardAction>
            {asks ? (
              <Button
                onClick={() => {
                  setAsking(true);
                }}
                size="sm"
                variant="outline"
              >
                <Icon icon={KeyIcon} />
                {t`Ask for access`}
              </Button>
            ) : undefined}
          </CardAction>
        </CardHeader>
        <CardContent flush={requested.length > 0}>
          {requested.length === 0 ? (
            <Text size="sm" color="muted">
              {t`Nothing this App asked for is waiting.`}
            </Text>
          ) : (
            <Table
              aria-label={t`Access waiting for an admin`}
              density="compact"
            >
              <TableHeader>
                <TableRow>
                  <TableHead>{t`Asked for`}</TableHead>
                  <TableHead>{t`To`}</TableHead>
                  <TableHead>{t`Name of this access`}</TableHead>
                  <TableHead>{t`Asked`}</TableHead>
                  {decides ? <TableHead aria-label={t`Actions`} /> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {requested.map((permission) => {
                  const bindingName = permission.binding;
                  return (
                    <TableRow key={permission.id}>
                      <TableCell rowHeader>
                        {objectName(
                          permission,
                          connections,
                          names.teams,
                          unnamed
                        )}
                      </TableCell>
                      <TableCell wrap>
                        {formatList(permission.actions)}
                      </TableCell>
                      <TableCell>{bindingName}</TableCell>
                      <TableCell>
                        {formatDateTime(permission.requestedAt)}
                      </TableCell>
                      {decides ? (
                        <TableCell align="end">
                          <Button
                            aria-label={t`Approve ${bindingName}`}
                            disabled={busy}
                            onClick={() => {
                              grant(permission);
                            }}
                            size="xs"
                            variant="success"
                          >
                            {t`Approve`}
                          </Button>
                        </TableCell>
                      ) : null}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
          {failure === undefined ? null : (
            <div {...stylex.props(requested.length > 0 && styles.failure)}>
              <Alert variant="destructive">
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            </div>
          )}
          {asking ? (
            <AskDialog
              app={app}
              connections={connections}
              onAsked={() => {
                void refresh();
              }}
              onClose={() => {
                setAsking(false);
              }}
              permissions={permissions}
            />
          ) : null}
        </CardContent>
      </section>
    </Card>
  );
};

/**
 * An App's requests for access, and asking for more, for its builders (and
 * inline approval for organization admins).
 */
export const AppAccessRequests = ({
  app,
  access,
  names,
  decides = false,
}: {
  app: ViewedApp;
  access: AppAccess;
  names: AccessNames;
  decides?: boolean;
}) => {
  const builds = buildsApp(app);
  return builds || decides ? (
    <RequestsView
      access={access}
      app={app.id}
      asks={builds && !app.archived}
      decides={decides && !app.archived}
      names={names}
      version={app.currentVersion}
    />
  ) : null;
};
