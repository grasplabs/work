import type {
  ConnectionToolChoices,
  ConnectorTools,
  ConnectorToolView,
  ListedConnection,
} from "@grasp-os/shared/connect";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { toast } from "@grasp-os/ui/components/toast";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import type { Session } from "../core.ts";
import { loadFromCore, notLoadedText } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import type { AppTool, AppToolChoice } from "./app/model.ts";
import { RowAlert } from "./app/rows.tsx";
import { isAllowed } from "./app/tools.ts";
import { useAppIntegrationWords } from "./app/words.ts";
import { canReconnect } from "./connect-dialog.tsx";
import type { PageAudiences } from "./connection-audience.tsx";
import type { Integration } from "./integrations.ts";
import { changeInTurn, inTurn, useChanging } from "./tool-choice-turns.ts";
import { blockToolsOf, choosesTools, chosenToolsOf } from "./tool-choices.ts";
import { useChange } from "./use-change.ts";

// What "What Grasp may do" (app/page.tsx) shows of a connector's or a
// suite's tools (GRA-2383): their choices on one connection, as core has
// them now, Never, Read or Write, set in the card's groups and Selects.
// The card is the connector's, the choice each connection's: a person
// who chooses for several of its connections (their own, and as an
// admin the shared ones) picks which in the card's head, and an admin
// has one more entry there, set apart, for blocking a tool over every
// connection. A member sees counts alone for a shared connection: connect
// answers its choices to its admin only. Above the groups, what to do
// before anything works: sign in again, allow the reads in one press,
// open a shared connection to someone, or the kind of access a tool needs
// that isn't on. Core and connect decide who may and check each choice;
// every change goes to core and the choices are read again, each
// connection's in turn for the whole tab (tool-choice-turns.ts).

const styles = stylex.create({
  // The picker's words start where the card's title does, as a lone
  // connection's name does: past a ghost trigger's start padding.
  pull: { marginInlineStart: `calc(-1 * ${space["2"]})` },
});

/** The picker's entry for the block view: never a connection's ID. */
const BLOCKS = ":blocks";

/** `connectionId`'s tools with their choices, as core has them now. */
const readChoices = async (
  core: Parameters<typeof loadFromCore>[0],
  connectionId: string,
  signal?: AbortSignal
): Promise<Loaded<ConnectionToolChoices>> =>
  await loadFromCore(
    core,
    async (session) =>
      await session.connections.connectionToolChoices(connectionId),
    signal
  );

/** What the card draws for a connector's or a suite's page. */
export interface ConnectionTools {
  /** The tools in place of the catalog's, with their choices; none where they aren't read. */
  tools: AppTool[] | undefined;
  /** Whether their choices may be changed here. */
  editable: boolean;
  head: ReactNode;
  notes: ReactNode;
  onToolsChange:
    | ((changes: readonly { id: string; choice: AppToolChoice }[]) => void)
    | undefined;
  /** Saves a block: it ends once the block worked, and fails when it didn't. */
  onBlock: ((id: string, blocked: boolean) => Promise<unknown>) | undefined;
}

/** How the card names a connection: whose account, and for whom. */
const useConnectionLabel = (
  integration: Integration
): ((connection: ListedConnection) => string) => {
  const { t } = useLingui();
  return (connection) => {
    const account = connection.accountName ?? integration.name;
    return connection.scope === "personal"
      ? t`${account} · Only you`
      : t`${account} · For the company`;
  };
};

/**
 * The card's head: which connection it shows, picked from those its
 * reader chooses for, and for an admin, set apart after them, the block
 * view. Where there is nothing to pick, the head names the account only
 * beside another one listed above (`named`).
 */
const ConnectionPicker = ({
  choosable,
  current,
  blockable,
  integration,
  onPick,
}: {
  choosable: readonly ListedConnection[];
  current: string | undefined;
  blockable: boolean;
  integration: Integration;
  onPick: (picked: string) => void;
}) => {
  const { t } = useLingui();
  const words = useAppIntegrationWords();
  const labelOf = useConnectionLabel(integration);
  return (
    <Select
      value={current ?? null}
      items={[
        ...choosable.map((each) => ({
          value: each.id,
          // One connection: the account row above already names it.
          label: choosable.length === 1 ? t`Allowed tools` : labelOf(each),
          ...(each.status === "active"
            ? {}
            : { description: words.signInAgain }),
        })),
        ...(blockable
          ? [
              { type: "separator" as const },
              {
                value: BLOCKS,
                label: t`Block tools`,
                description: t`For every connection, a person's own too`,
              },
            ]
          : []),
      ]}
      onValueChange={(next) => {
        if (next !== null) {
          onPick(next);
        }
      }}
    >
      <SelectTrigger
        aria-label={t`Connection shown`}
        size="sm"
        style={styles.pull}
        variant="ghost"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
};

/**
 * How many of `name`'s tools Grasp never runs (`isNeverTool` in
 * @grasp-os/runtime), and why: all of them where `none` are left to show,
 * else how many more it offers than are shown. Nothing where it has none.
 */
const NeverNote = ({
  name,
  never,
  none,
}: {
  name: string;
  never: number;
  none: boolean;
}) => {
  const { t } = useLingui();
  if (never === 0) {
    return null;
  }
  const count = none
    ? t`${plural(never, { one: `Grasp doesn't use the one tool ${name} offers.`, other: `Grasp uses none of the # tools ${name} offers.` })}`
    : t`${plural(never, { one: `${name} offers one more tool that Grasp doesn't use.`, other: `${name} offers # more tools that Grasp doesn't use.` })}`;
  return (
    <RowAlert>
      {count}{" "}
      {t`Grasp never runs a tool that deletes, shares or forwards anything, changes rules, permissions or settings, or deals with payments.`}
    </RowAlert>
  );
};

/**
 * What the lists say where the card's tools come from, as connect holds
 * it (`lists`), never by timing: while nothing is shown, that nobody
 * connected it, or that no list was read yet; once one was, how many of
 * its tools Grasp never runs (`NeverNote`), or that it offers none.
 */
const ListNote = ({
  name,
  lists,
  shown,
  never,
}: {
  name: string;
  lists: ConnectorTools["lists"];
  /** How many tools the card shows. */
  shown: number;
  never: number;
}) => {
  const { t } = useLingui();
  if (lists === "read" && never > 0) {
    return <NeverNote name={name} never={never} none={shown === 0} />;
  }
  if (shown > 0) {
    return null;
  }
  if (lists === "read") {
    return <RowAlert>{t`${name} offers no tools.`}</RowAlert>;
  }
  return lists === "unconnected" ? (
    <RowAlert>{t`Its tools show here once someone connects it.`}</RowAlert>
  ) : (
    <RowAlert>{t`Its tools show here once Grasp has loaded them.`}</RowAlert>
  );
};

/**
 * Above the block view: what a block does, and why it may be empty
 * (`ListNote`), of the tools its server still offers: a name blocked that
 * it no longer offers (no class) is shown, but isn't one of them.
 */
const BlockNotes = ({
  name,
  listed,
}: {
  name: string;
  listed: ConnectorTools;
}) => {
  const { t } = useLingui();
  const never = listed.tools.filter((tool) => tool.class === "never").length;
  const offered = listed.tools.filter((tool) => tool.class !== null).length;
  return (
    <>
      <RowAlert>
        {t`A blocked tool can't be allowed on any connection, a person's own too, and Grasp refuses every call to it.`}
      </RowAlert>
      <ListNote
        lists={listed.lists}
        name={name}
        never={never}
        shown={offered - never}
      />
    </>
  );
};

/** Why a connection's choices aren't shown: signed out, or not read. */
const UnreadNote = ({
  account,
  failed,
  signsInAgain = false,
}: {
  account: string;
  /** The read that failed; none for a connection signed out. */
  failed?: Loaded<unknown>;
  /**
   * Whether this person can sign in to it again here. One that can't (an
   * app at an address of the company's own, or someone else's to sign in
   * to) waits to be connected again.
   * @default false
   */
  signsInAgain?: boolean;
}) => {
  const { t, i18n } = useLingui();
  return failed === undefined ? (
    <RowAlert>
      {signsInAgain
        ? t`Sign in to ${account} again to choose what Grasp may do with it.`
        : t`Once ${account} is connected again, choose what Grasp may do with it.`}
    </RowAlert>
  ) : (
    <RowAlert variant="destructive">
      {notLoadedText(failed, i18n) ?? ""}
    </RowAlert>
  );
};

/**
 * Above a connection's groups, what to do before anything works: allow
 * the reads in one press, open a shared connection to someone, or the
 * kind of access a tool needs that isn't on.
 */
const ChoiceNotes = ({
  name,
  listed,
  tools,
  closed,
  admin,
  busy,
  onAllowReads,
}: {
  /** The app's name, as the page heads it. */
  name: string;
  listed: ConnectionToolChoices;
  tools: readonly AppTool[];
  /** A shared connection open to nobody, with something allowed. */
  closed: boolean;
  admin: boolean;
  /** A change of this connection's choices is on its way. */
  busy: boolean;
  onAllowReads: () => void;
}) => {
  const { t } = useLingui();
  const allowed = tools.filter(isAllowed).length;
  // Only those "Allow" can allow: unchosen, unblocked, their kind on.
  const reads = listed.tools.filter(
    ({ readOnly, blocked, classOff, choice }) =>
      readOnly && !blocked && classOff === undefined && choice === null
  ).length;
  const allowReads =
    reads === 0 ? undefined : (
      <Button
        disabled={busy}
        onClick={onAllowReads}
        size="xs"
        variant="outline"
      >
        {t`${plural(reads, { one: "Allow the # tool that only reads", other: "Allow the # tools that only read" })}`}
      </Button>
    );
  let allowing: ReactNode = null;
  if (tools.length > 0 && allowed === 0) {
    allowing = (
      <RowAlert action={allowReads} variant="warning">
        {t`Nothing here can be used in chats yet: every tool stays on Never until you allow it.`}
      </RowAlert>
    );
  } else if (allowReads !== undefined) {
    allowing = (
      <RowAlert action={allowReads}>
        {t`Some tools that only read aren't allowed yet.`}
      </RowAlert>
    );
  }
  const off = tools.some(({ unavailable }) => unavailable === "class-off");
  return (
    <>
      <ListNote
        lists={listed.read ? "read" : "unread"}
        name={name}
        never={listed.never}
        shown={tools.length}
      />
      {allowing}
      {closed && allowed > 0 ? (
        <RowAlert>
          {t`No one can use this connection in chats yet: it's open to nobody. Choose who may use it below, under Who may use this connection.`}
        </RowAlert>
      ) : null}
      {off ? (
        <RowAlert>
          {admin
            ? t`Some tools aren't available yet: your company hasn't turned on the kind of access they need. You can turn it on under Agents, on the company's first agent's page, under Access.`
            : t`Some tools aren't available yet: your company hasn't turned on the kind of access they need.`}
        </RowAlert>
      ) : null}
    </>
  );
};

/** Whether a shared connection is open to nobody, as its audience reads now. */
const openToNobody = (
  connection: ListedConnection,
  audiences: PageAudiences
): boolean => {
  if (connection.scope !== "shared" || audiences.read.state !== "ready") {
    return false;
  }
  const setting = audiences.read.data.settings.find(
    ({ connectionId }) => connectionId === connection.id
  );
  return (setting?.audience.kind ?? "nobody") === "nobody";
};

/**
 * The block list as read last, kept while the page reads it again after a
 * change (`blockable` is none until then): the card stays on it, its groups
 * as they were opened, rather than drop out and back. None for anyone but
 * an admin, or where it didn't load.
 */
const useHeldBlocks = (
  blockable: Loaded<ConnectorTools> | undefined,
  integration: string
): ConnectorTools | undefined => {
  const [held, setHeld] = useState<{
    integration: string;
    tools: ConnectorTools;
  }>();
  const settled = blockable?.state === "ready" ? blockable.data : undefined;
  if (settled !== undefined && held?.tools !== settled) {
    setHeld({ integration, tools: settled });
  }
  if (settled !== undefined || blockable !== undefined) {
    return settled;
  }
  return held?.integration === integration ? held.tools : undefined;
};

/**
 * The block list as read last, each block saved since shown on it until
 * the list is read again: a switch turns once its block worked (its
 * `onSave`), which may be before the list read after it is in, and its
 * words turn with it. A list read again starts afresh, so what core has
 * wins, and a block that failed never shows.
 */
const useSavedBlocks = (
  blocks: ConnectorToolView[] | undefined
): {
  shown: ConnectorToolView[] | undefined;
  saved: (tool: string, blocked: boolean) => void;
} => {
  const [saves, setSaves] = useState<{
    on: ConnectorToolView[] | undefined;
    blocked: ReadonlyMap<string, boolean>;
  }>({ on: blocks, blocked: new Map() });
  if (saves.on !== blocks) {
    setSaves({ on: blocks, blocked: new Map() });
  }
  return {
    shown:
      saves.on === blocks
        ? blocks?.map((each) => {
            const blocked = saves.blocked.get(each.name);
            return blocked === undefined ? each : { ...each, blocked };
          })
        : blocks,
    saved: (tool, blocked) => {
      setSaves((last) => ({
        on: last.on,
        blocked: new Map(last.blocked).set(tool, blocked),
      }));
    },
  };
};

/**
 * What the card shows: what was picked while it can still be shown, else
 * the first connection, else the block view.
 */
const shownOf = (
  picked: string | undefined,
  choosable: readonly ListedConnection[],
  blockable: boolean
): string | undefined => {
  if (
    (picked === BLOCKS && blockable) ||
    choosable.some(({ id }) => id === picked)
  ) {
    return picked;
  }
  return choosable[0]?.id ?? (blockable ? BLOCKS : undefined);
};

/**
 * The card's connection and block view for `integration`, a connector's
 * or a suite's; undefined for any other (a Composio connection keeps its
 * own choices).
 */
export const useConnectionTools = ({
  integration,
  identity,
  blockable,
  audiences,
}: {
  integration: Integration;
  identity: Identity;
  /** Its tools as its admin blocks them; none for anyone else. */
  blockable: Loaded<ConnectorTools> | undefined;
  audiences: PageAudiences;
}): ConnectionTools | undefined => {
  const { t } = useLingui();
  const core = useCore();
  const labelOf = useConnectionLabel(integration);
  const { change } = useChange();
  const [picked, setPicked] = useState<string>();
  // Those working first: the one shown before anyone picks.
  const choosable = integration.connections
    .filter((connection) => choosesTools(connection, identity))
    .toSorted(
      (a, b) => Number(a.status !== "active") - Number(b.status !== "active")
    );
  const blocks = useHeldBlocks(blockable, integration.id);
  const saving = useSavedBlocks(blocks?.tools);
  const current = shownOf(picked, choosable, blocks !== undefined);
  const connection = choosable.find(({ id }) => id === current);
  // Only a connection that works is read: one signed out says so instead.
  const reading = connection?.status === "active" ? connection.id : undefined;
  // What was read of each connection, by its ID: a read that lands late,
  // after another connection was picked, keeps to its own.
  const [read, setRead] = useState<
    Readonly<Record<string, Loaded<ConnectionToolChoices>>>
  >({});
  // Whether the connection read has a change on its way, in this tab.
  const changing = useChanging(core, reading);
  useEffect(() => {
    const left = new AbortController();
    if (reading !== undefined) {
      inTurn(core, reading, async () => {
        if (left.signal.aborted) {
          return;
        }
        const tools = await readChoices(core, reading, left.signal);
        if (!left.signal.aborted) {
          setRead((had) => ({ ...had, [reading]: tools }));
        }
      });
    }
    return () => {
      left.abort();
    };
  }, [core, reading]);
  if (integration.source !== "connector" && integration.source !== "native") {
    return undefined;
  }
  // A change, then what core has now, never a copy of it. One made while
  // another is on its way waits for it and the read after it, then goes:
  // the choices stay open meanwhile, and none is lost. Each is a choice
  // in full (Write, not "one more"), so the last one made is what stays.
  const changed = (make: (session: Session) => Promise<unknown>): void => {
    if (reading === undefined) {
      return;
    }
    changeInTurn(core, reading, async () => {
      await change(make, (reason) => {
        toast.error(reason);
      });
      const tools = await readChoices(core, reading);
      setRead((had) => ({ ...had, [reading]: tools }));
    });
  };
  const picking = choosable.length + (blocks === undefined ? 0 : 1) > 1;
  // Nothing to pick, but more than one account listed above (a member's
  // own beside the company's): say whose tools these are.
  const named =
    integration.connections.length > 1 && connection !== undefined
      ? labelOf(connection)
      : undefined;
  const shown: ConnectionTools = {
    tools: undefined,
    editable: false,
    head: picking ? (
      <ConnectionPicker
        blockable={blocks !== undefined}
        choosable={choosable}
        current={current}
        integration={integration}
        onPick={setPicked}
      />
    ) : (
      named
    ),
    notes: undefined,
    onToolsChange: undefined,
    onBlock: undefined,
  };
  if (
    current === BLOCKS &&
    blocks !== undefined &&
    saving.shown !== undefined
  ) {
    const blockTools = blockToolsOf(
      saving.shown,
      integration.id,
      t`No longer offered`
    );
    return {
      ...shown,
      tools: blockTools,
      // Each switch holds still while its own block saves; the others stay
      // where a keyboard left them.
      editable: true,
      notes: <BlockNotes listed={blocks} name={integration.name} />,
      onBlock: async (tool, blocked) => {
        const done = await change(
          async (session) => {
            await (integration.suite === true
              ? session.connections.blockSuiteTool({
                  provider: integration.id,
                  tool,
                  blocked,
                })
              : session.connections.blockConnectorTool({
                  connector: integration.id,
                  tool,
                  blocked,
                }));
          },
          (reason) => {
            toast.error(reason);
          }
        );
        if (!done) {
          // Said in the toast already; the switch stays where it was.
          throw new Error("The block was not saved.");
        }
        saving.saved(tool, blocked);
      },
    };
  }
  if (connection === undefined) {
    return shown;
  }
  const account = connection.accountName ?? integration.name;
  if (connection.status !== "active") {
    return {
      ...shown,
      notes: (
        <UnreadNote
          account={account}
          signsInAgain={canReconnect(connection, integration, identity)}
        />
      ),
    };
  }
  const choices = reading === undefined ? undefined : read[reading];
  if (choices === undefined) {
    return shown;
  }
  if (choices.state !== "ready") {
    return {
      ...shown,
      notes: <UnreadNote account={account} failed={choices} />,
    };
  }
  const { id } = connection;
  const tools = chosenToolsOf(
    choices.data.tools,
    integration.id,
    connection.scope === "personal"
  );
  return {
    ...shown,
    tools,
    editable: true,
    notes: (
      <ChoiceNotes
        admin={isAdmin(identity.role)}
        busy={changing}
        closed={openToNobody(connection, audiences)}
        listed={choices.data}
        name={integration.name}
        tools={tools}
        onAllowReads={() => {
          changed(async (session) => {
            await session.connections.allowReadTools(id);
          });
        }}
      />
    ),
    onToolsChange: (changes) => {
      if (changes.length === 0) {
        return;
      }
      changed(async (session) => {
        await session.connections.setToolChoices({
          connectionId: id,
          choices: changes.map((each) => ({
            tool: each.id,
            choice: each.choice,
          })),
        });
      });
    },
  };
};
