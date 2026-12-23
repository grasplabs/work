import type {
  ConnectionToolChoices,
  ConnectorTools,
  ConnectorToolView,
  ListedConnection,
  ToolListState,
} from "@grasp-os/shared/connect";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@grasp-os/ui/components/alert";
import type { AlertVariant } from "@grasp-os/ui/components/alert";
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
import { Link } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { Session } from "../core.ts";
import { notLoadedText } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import type { AppTool, AppToolChoice } from "./app/model.ts";
import { canSet } from "./app/permissions-model.ts";
import { isAllowed } from "./app/tools.ts";
import { useAppIntegrationWords } from "./app/words.ts";
import { canReconnect } from "./connect-dialog.tsx";
import type { PageAudiences } from "./connection-audience.tsx";
import { isTurnedOff } from "./integration-facts.ts";
import type { Integration } from "./integrations.ts";
import { loadBlocks, useChoicesOf } from "./tool-choice-reads.ts";
import type { PageChoices } from "./tool-choice-reads.ts";
import { changeInTurn, useChanging } from "./tool-choice-turns.ts";
import { blockToolsOf, choosesTools, chosenToolsOf } from "./tool-choices.ts";
import { useChange } from "./use-change.ts";

// What "What Grasp may do" (app/page.tsx) shows of a connector's or a
// suite's tools (GRA-2383): their choices on one connection, as core has
// them now, Never, Read or Write, set by posture, by service and tool by
// tool (app/permissions-posture.tsx). The section is the connector's, the choice each connection's: a person
// who chooses for several of its connections (their own, and as an
// admin the shared ones) picks which at its heading's end, and an admin
// has one more entry there, set apart, for blocking a tool over every
// connection. A member sees counts alone for a shared connection: connect
// answers its choices to its admin only. Under its heading, flat on the
// page, what to do before anything works: sign in again, allow the reads
// in one press, open a shared connection to someone, or the kind of
// access a tool needs that isn't on. Core and connect decide who may and check each choice;
// every change goes to core and the choices are read again, each
// connection's in turn for the whole tab (tool-choice-turns.ts).

const styles = stylex.create({
  // The picker at the heading's end: its chevron ends on the column's
  // edge, past a ghost trigger's end padding. The pull takes that much off
  // the room its wrapper gives it, so it may be as much wider than its
  // wrapper: a ghost trigger is otherwise no wider than 100%, and its last
  // word ("Only you", "Block tools") would wrap where there is room.
  pull: {
    marginInlineEnd: `calc(-1 * ${space["2"]})`,
    maxWidth: `calc(100% + ${space["2"]})`,
  },
});

/** The picker's entry for the block view: never a connection's ID. */
const BLOCKS = ":blocks";

/** What "What Grasp may do" draws for a connector's or a suite's page. */
export interface ConnectionTools {
  /** The tools in place of the catalog's, with their choices; none where they aren't read. */
  tools: AppTool[] | undefined;
  /**
   * The tools of the app's only connection with their choices, and how its
   * list stands, whichever the section shows, for what its overview says of
   * the app: none while they are read, and null where they aren't the app's to give (more than
   * one connection, or one this person doesn't choose for, signed out or
   * not read).
   */
  overview: ChosenTools | null | undefined;
  /** Whether their choices may be changed here. */
  editable: boolean;
  head: ReactNode;
  notes: ReactNode;
  /** Whose tools these are: the connection shown, or the block view. */
  of: string | undefined;
  /** Whether nothing here is this person's to choose, as the account is the company's and they are no admin. */
  companyDecides: boolean;
  /** Saves some choices: it ends once they are made and read again, or refused (said in a toast). */
  onToolsChange:
    | ((
        changes: readonly { id: string; choice: AppToolChoice }[]
      ) => Promise<void>)
    | undefined;
  /** Saves some blocks in one change: it ends once they worked, and fails when they didn't. */
  onBlock:
    | ((
        changes: readonly { id: string; blocked: boolean }[]
      ) => Promise<unknown>)
    | undefined;
}

/** How the section names a connection: whose account, and for whom. */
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
 * The section's head: which connection it shows, picked from those its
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
 * A notice under "What Grasp may do"'s heading: flat on the page, no box of its own, with what to
 * do about it where there is something.
 */
const ToolsNote = ({
  variant = "default",
  action,
  children,
}: {
  variant?: AlertVariant;
  /** One Button of size `xs`. */
  action?: ReactNode;
  children: ReactNode;
}) => (
  <Alert appearance="subtle" variant={variant}>
    <AlertDescription>{children}</AlertDescription>
    {action === undefined ? null : <AlertAction>{action}</AlertAction>}
  </Alert>
);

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
    <ToolsNote>
      {count}{" "}
      {t`Grasp never runs a tool that deletes, shares or forwards anything, changes rules, permissions or settings, or deals with payments.`}
    </ToolsNote>
  );
};

/** Loading a list again: whether one is on its way, and the press that starts one. */
interface Reload {
  loading: boolean;
  onTryAgain: () => void;
}

/**
 * What the lists say where the card's tools come from, as connect holds
 * it (`lists`), never by timing: while nothing is shown, that nobody
 * connected it, that no list was loaded yet (the page has it loaded), or
 * that loading one failed, to be tried again; once one was read, how many
 * of its tools Grasp never runs (`NeverNote`), or that it offers none.
 */
const ListNote = ({
  name,
  lists,
  shown,
  never,
  reload: { loading, onTryAgain },
}: {
  name: string;
  lists: ConnectorTools["lists"];
  reload: Reload;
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
    return <ToolsNote>{t`${name} offers no tools.`}</ToolsNote>;
  }
  if (lists === "failed") {
    return (
      <ToolsNote
        action={
          <Button
            onClick={onTryAgain}
            size="xs"
            status={loading ? "loading" : "idle"}
            variant="outline"
          >
            {t`Try again`}
          </Button>
        }
        variant="warning"
      >
        {t`Grasp hasn't been able to load the tools from ${name} yet. Check that ${name} is working, then try again.`}
      </ToolsNote>
    );
  }
  return lists === "unconnected" ? (
    <ToolsNote>{t`Its tools show here once someone connects it.`}</ToolsNote>
  ) : (
    <ToolsNote>{t`Its tools show here once Grasp has loaded them.`}</ToolsNote>
  );
};

/**
 * In the block view, why it may be empty (`ListNote`), of the tools its
 * server still offers: a name blocked that it no longer offers (no class)
 * is shown, but isn't one of them. What a block does is said under its
 * heading.
 */
const BlockNotes = ({
  name,
  listed,
  reload,
}: {
  name: string;
  listed: ConnectorTools;
  reload: Reload;
}) => {
  const never = listed.tools.filter((tool) => tool.class === "never").length;
  const offered = listed.tools.filter((tool) => tool.class !== null).length;
  return (
    <ListNote
      lists={listed.lists}
      name={name}
      never={never}
      reload={reload}
      shown={offered - never}
    />
  );
};

/** While the app is turned off: that its choices stay, for once it is on again. */
const KeptNote = ({ integration }: { integration: Integration }) => {
  const { t } = useLingui();
  return isTurnedOff(integration) ? (
    <ToolsNote>
      {t`The choices here are kept. They apply again once Team access is turned on.`}
    </ToolsNote>
  ) : null;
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
    <ToolsNote>
      {signsInAgain
        ? t`Sign in to ${account} again to choose what Grasp may do with it.`
        : t`Once ${account} is connected again, choose what Grasp may do with it.`}
    </ToolsNote>
  ) : (
    <ToolsNote variant="destructive">
      {notLoadedText(failed, i18n) ?? ""}
    </ToolsNote>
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
  reload,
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
  reload: Reload;
  onAllowReads: () => void;
}) => {
  const { t } = useLingui();
  const allowed = tools.filter(isAllowed).length;
  // Only those "Allow" can allow: unchosen, unblocked, their kind on, and
  // not paid, which ask first.
  const reads = listed.tools.filter(
    ({ readOnly, blocked, classOff, paid, choice }) =>
      readOnly &&
      !blocked &&
      classOff === undefined &&
      paid !== true &&
      choice === null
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
  // Only where one can be allowed: of tools all blocked, or of a kind
  // turned off, their services and the note below say why.
  if (allowed === 0 && tools.some((tool) => canSet("choose", tool))) {
    allowing = (
      <ToolsNote action={allowReads} variant="warning">
        {t`Nothing here can be used in chats yet: every tool is Off until you allow it.`}
      </ToolsNote>
    );
  } else if (allowReads !== undefined) {
    allowing = (
      <ToolsNote action={allowReads}>
        {t`Some tools that only read aren't allowed yet.`}
      </ToolsNote>
    );
  }
  const off = tools.some(({ unavailable }) => unavailable === "class-off");
  return (
    <>
      <ListNote
        lists={listed.list}
        name={name}
        never={listed.never}
        reload={reload}
        shown={tools.length}
      />
      {allowing}
      {closed && allowed > 0 ? (
        <ToolsNote>
          {t`No one can use this connection in chats yet: it's open to nobody. Choose who may use it below, under Who may use this connection.`}
        </ToolsNote>
      ) : null}
      {off ? (
        <ToolsNote
          action={
            admin ? (
              <Button asChild size="xs" variant="outline">
                <Link to="/settings/stephen">{t`Turn on access`}</Link>
              </Button>
            ) : undefined
          }
        >
          {t`Some tools aren't available yet: your company hasn't turned on the kind of access they need.`}
        </ToolsNote>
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
 * change (`blockable` is none until then): the section stays on it, its
 * services open as they were, rather than drop out and back. None for
 * anyone but an admin, or where it didn't load.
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
 * The block list with one of the connector's lists loaded where none was
 * read yet, once the block view is shown (`shown`): `blocks` until then,
 * and again once the page read it anew. Loaded by itself once for each
 * `blocks`, however often the view is picked, and once more where it
 * didn't come and the page has since seen a list read (`listRead`). A load
 * that fails never takes the place of tools that came.
 */
const useLoadedBlocks = ({
  blocks,
  shown,
  listRead,
  connector,
  loads,
}: {
  blocks: ConnectorTools | undefined;
  shown: boolean;
  listRead: boolean;
  connector: string;
  loads: string;
}) => {
  const core = useCore();
  const [loaded, setLoaded] = useState<{
    of: ConnectorTools;
    tools: ConnectorTools;
  }>();
  // The last load asked: of which block list, whether a list was seen read
  // then, and whether it is still on its way.
  const asked = useRef<{
    of: ConnectorTools;
    listRead: boolean;
    going: boolean;
  }>(undefined);
  const unread =
    blocks?.lists === "unread" || blocks?.lists === "failed"
      ? blocks
      : undefined;
  const loadFor = async (
    of: ConnectorTools,
    seen: boolean
  ): Promise<ConnectorTools> => {
    const ask = { of, listRead: seen, going: true };
    asked.current = ask;
    const tools = await loadBlocks(core, loads, connector, of);
    ask.going = false;
    if (asked.current === ask) {
      setLoaded((last) =>
        last?.of === of && last.tools.lists === "read" ? last : { of, tools }
      );
    }
    return tools;
  };
  // Whether the last load for the list shown read one.
  const came =
    loaded !== undefined &&
    loaded.of === unread &&
    loaded.tools.lists === "read";
  const loadShown = useEffectEvent(
    (of: ConnectorTools, seen: boolean, read: boolean) => {
      const last = asked.current;
      const again =
        last?.of === of && !last.going && !read && seen && !last.listRead;
      if (last?.of !== of || again) {
        void loadFor(of, seen);
      }
    }
  );
  useEffect(() => {
    if (shown && unread !== undefined) {
      loadShown(unread, listRead, came);
    }
  }, [shown, unread, listRead, came]);
  return {
    blocks:
      loaded !== undefined && loaded.of === blocks ? loaded.tools : blocks,
    /** Loads it again: whether its tools are in now. */
    load: async (): Promise<boolean> => {
      if (unread === undefined) {
        return true;
      }
      const tools = await loadFor(unread, listRead);
      return tools.lists === "read";
    },
  };
};

/**
 * The block list as read last, each block saved since shown on it until
 * the list is read again: a block that worked may land before the list
 * read after it is in. A list read again starts afresh, so what core has
 * wins, and a block that failed never shows.
 */
const useSavedBlocks = (
  blocks: ConnectorToolView[] | undefined
): {
  shown: ConnectorToolView[] | undefined;
  saved: (changes: readonly { id: string; blocked: boolean }[]) => void;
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
    saved: (changes) => {
      setSaves((last) => {
        const blocked = new Map(last.blocked);
        for (const { id, blocked: is } of changes) {
          blocked.set(id, is);
        }
        return { on: last.on, blocked };
      });
    },
  };
};

/**
 * What the section shows: what was picked while it can still be shown, else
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

/** A connection's tools with their choices, and how the list holding them stands. */
export interface ChosenTools {
  list: ToolListState;
  tools: AppTool[];
}

/**
 * `connection`'s tools with their choices, as read: none while they are,
 * and null for no connection, or where the read failed.
 */
const chosenOf = (
  integration: Integration,
  connection: ListedConnection | undefined,
  choices: Loaded<ConnectionToolChoices> | undefined
): ChosenTools | null | undefined => {
  if (connection === undefined) {
    return null;
  }
  if (choices === undefined) {
    return undefined;
  }
  return choices.state === "ready"
    ? {
        list: choices.data.list,
        tools: chosenToolsOf(
          choices.data.tools,
          integration.id,
          connection.scope === "personal"
        ),
      }
    : null;
};

/**
 * The app's only connection, where it works and this person chooses for
 * it: its choices are the app's, whatever the section shows.
 */
const onlyOf = (
  integration: Integration,
  choosable: readonly ListedConnection[]
): ListedConnection | undefined =>
  integration.connections.length === 1 && choosable[0]?.status === "active"
    ? choosable[0]
    : undefined;

/**
 * The section's connection and block view for `integration`, a connector's
 * or a suite's.
 */
export const useConnectionTools = ({
  integration,
  identity,
  blockable,
  audiences,
  pageChoices,
}: {
  integration: Integration;
  identity: Identity;
  /** Its tools as its admin blocks them; none for anyone else. */
  blockable: Loaded<ConnectorTools> | undefined;
  audiences: PageAudiences;
  pageChoices: PageChoices;
}): ConnectionTools => {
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
  const held = useHeldBlocks(blockable, integration.key);
  const blocksRead = isAdmin(identity.role) ? held : undefined;
  const current = shownOf(picked, choosable, blocksRead !== undefined);
  // Whether a list is loading for this page.
  const { loads } = pageChoices;
  const loading = useChanging(core, loads);
  const { blocks, load: loadBlocksAgain } = useLoadedBlocks({
    blocks: blocksRead,
    shown: current === BLOCKS,
    listRead: Object.values(pageChoices.read).some(
      (each) => each.state === "ready" && each.data.list === "read"
    ),
    connector: integration.id,
    loads,
  });
  const saving = useSavedBlocks(blocks?.tools);
  const connection = choosable.find(({ id }) => id === current);
  // Only a connection that works is read: one signed out says so instead.
  const reading = connection?.status === "active" ? connection.id : undefined;
  const only = onlyOf(integration, choosable);
  // The connection shown, or the only one while the block view is: one
  // read for both, the section's and the overview's, whichever is picked.
  const choices = useChoicesOf(pageChoices, reading ?? only?.id);
  // Whether the connection read has a change on its way, in this tab.
  const changing = useChanging(core, reading);
  // A change, then what core has now, never a copy of it. One made while
  // another is on its way waits for it and the read after it, then goes:
  // the choices stay open meanwhile, and none is lost. Each is a choice
  // in full (Write, not "one more"), so the last one made is what stays.
  // It ends once the choices are read again after it, made or refused.
  const changed = async (
    make: (session: Session) => Promise<unknown>
  ): Promise<void> => {
    if (reading === undefined) {
      return;
    }
    await changeInTurn(core, reading, async () => {
      await change(make, (reason) => {
        toast.error(reason);
      });
      await pageChoices.readNow(reading);
    });
  };
  // Says so when a try changed nothing: connect waits between two, so one
  // pressed too soon isn't made.
  const tryAgain = async (load: () => Promise<boolean>): Promise<void> => {
    if (!(await load())) {
      const { name } = integration;
      toast.error(
        t`Grasp still couldn't load the tools from ${name}. It asks ${name} for them once every few minutes at most, so try again later.`
      );
    }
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
    overview: chosenOf(integration, only, choices),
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
    of: current,
    // With none of these to choose for, a shared connection not
    // disconnected is another's to choose for (`choosesTools`).
    companyDecides:
      current === undefined &&
      integration.connections.some(
        ({ scope, status }) => scope === "shared" && status !== "disconnected"
      ),
    onToolsChange: undefined,
    onBlock: undefined,
  };
  if (
    current === BLOCKS &&
    blocks !== undefined &&
    saving.shown !== undefined
  ) {
    return {
      ...shown,
      tools: blockToolsOf(saving.shown, integration.id, t`No longer offered`),
      editable: true,
      notes: (
        <>
          <KeptNote integration={integration} />
          <BlockNotes
            listed={blocks}
            name={integration.name}
            reload={{
              loading,
              onTryAgain: () => {
                void tryAgain(loadBlocksAgain);
              },
            }}
          />
        </>
      ),
      // Every tool a press changes, in one change: core blocks and lets
      // them through at once, and records it once.
      onBlock: async (changes) => {
        const asked = changes.map(({ id, blocked }) => ({
          tool: id,
          blocked,
        }));
        const done = await change(
          async (session) => {
            await (integration.suite === true
              ? session.connections.blockSuiteTools({
                  provider: integration.id,
                  changes: asked,
                })
              : session.connections.blockConnectorTools({
                  connector: integration.id,
                  changes: asked,
                }));
          },
          (reason) => {
            toast.error(reason);
          }
        );
        if (!done) {
          // Said in the toast already; the section goes back to what core has.
          throw new Error("The blocks were not saved.");
        }
        saving.saved(changes);
        // What the connections allow changed with them: those the page shows
        // something of are read again, for its overview and who may use them.
        await pageChoices.readHeld();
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
        <>
          <KeptNote integration={integration} />
          <UnreadNote
            account={account}
            signsInAgain={canReconnect(connection, integration, identity)}
          />
        </>
      ),
    };
  }
  if (choices === undefined) {
    return shown;
  }
  if (choices.state !== "ready") {
    return {
      ...shown,
      notes: (
        <>
          <KeptNote integration={integration} />
          <UnreadNote account={account} failed={choices} />
        </>
      ),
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
      <>
        <KeptNote integration={integration} />
        <ChoiceNotes
          admin={isAdmin(identity.role)}
          busy={changing}
          closed={openToNobody(connection, audiences)}
          listed={choices.data}
          name={integration.name}
          reload={{
            loading,
            onTryAgain: () => {
              void tryAgain(async () => await pageChoices.load(id));
            },
          }}
          tools={tools}
          onAllowReads={() => {
            void changed(async (session) => {
              await session.connections.allowReadTools(id);
            });
          }}
        />
      </>
    ),
    onToolsChange: async (changes) => {
      if (changes.length === 0) {
        return;
      }
      await changed(async (session) => {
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
