// What "What Grasp may do" (permissions-posture.tsx) reads and changes: each of an app's tools on or
// off, how some of them or the whole app stand (reads and asked changes, reads only, or off, with
// the tools set apart from that), and every change, one tool's or many's, made the way the surface
// makes it.
//
//   choose    a connection's own choices (`ConnectorLayoutProps.onToolsChange`): a tool is on while its
//             choice isn't Never; turned on, it reads where it only reads and asks where it
//             changes something or costs money
//   block     the admin's company-wide list (`ConnectorLayoutProps.onBlock`): a tool is on while it isn't
//             blocked; every tool a press changes goes to the host in one change
//   preview   nothing is chosen yet (not connected): the tools are what the app can do, no more
//
// A press shows at once: what it changes is laid over the host's tools until the host has it, read
// again, or refused it (it says why), when the tools stand as the host has them. Changes go to the
// host one after another, in the order they were pressed, so the last one pressed is what stays.
import { useRef, useState } from "react";

import type { ConnectorTool, ConnectorToolChoice } from "./model.ts";
import { asksFirst, choiceOn, isAllowed } from "./tools.ts";

/** Which of the three ways the section works in. */
export type Surface = "choose" | "block" | "preview";

/** What a service, or the whole app, allows: its reads and what asks first, its reads alone, or nothing. */
export type Posture = "ask" | "read" | "off";

/** Which way the section works, from what the host gives it. */
export const surfaceOf = (connected: boolean, onBlock: unknown): Surface => {
  if (onBlock !== undefined) {
    return "block";
  }
  return connected ? "choose" : "preview";
};

/** Whether Grasp may use a tool as it stands: unblocked in policy, or allowed by its current kind and choice. */
const isOn = (surface: Surface, tool: ConnectorTool) =>
  surface === "block"
    ? tool.unavailable !== "blocked"
    : surface === "choose" && isAllowed(tool);

/**
 * Whether a tool can be turned on and off here: every tool in the block list; in a connection's
 * choices, one that can be chosen and has a choice other than Never.
 */
export const canSet = (surface: Surface, tool: ConnectorTool) => {
  if (surface === "block") {
    return true;
  }
  return (
    surface === "choose" &&
    tool.unavailable === undefined &&
    choiceOn(tool) !== "never"
  );
};

/** How a list of tools stands: its posture, and the tools it allows that are off all the same. */
export interface Standing {
  posture: Posture;
  /** Tools the posture would allow that are off: the exceptions, by their names. */
  except: ConnectorTool[];
}

/**
 * How tools stand, counting those that can be set: off while none is on; reads and what asks first
 * while any that asks first is on; else reads only. What that posture allows but is off is the exception.
 */
export const standingOf = (
  surface: Surface,
  tools: readonly ConnectorTool[]
): Standing => {
  const settable = tools.filter((tool) => canSet(surface, tool));
  const on = settable.filter((tool) => isOn(surface, tool));
  if (on.length === 0) {
    return { posture: "off", except: [] };
  }
  const asks = on.some(asksFirst);
  return {
    posture: asks ? "ask" : "read",
    except: settable.filter(
      (tool) => !isOn(surface, tool) && (asks || !asksFirst(tool))
    ),
  };
};

/** Whether a posture turns a tool on. */
const wantedUnder = (posture: Posture, tool: ConnectorTool) =>
  posture === "ask" || (posture === "read" && !asksFirst(tool));

/** A change of one tool, as the host takes it: its choice, or whether it is blocked. */
type Change =
  | { id: string; choice: ConnectorToolChoice }
  | { id: string; blocked: boolean };

/** A tool as a change leaves it, until the host has it. */
const changed = (tool: ConnectorTool, change: Change): ConnectorTool => {
  if ("choice" in change) {
    return { ...tool, choice: change.choice };
  }
  if (change.blocked) {
    return { ...tool, unavailable: "blocked" };
  }
  const letThrough = { ...tool };
  delete letThrough.unavailable;
  return letThrough;
};

/**
 * Makes a change through the host, then `ended`, whether the host had it or refused it: a refusal
 * is the host's to say (its toast), and the tools then stand as the host has them. Outside the
 * hook, as the React Compiler can't compile `try`/`finally`.
 */
const settled = async (
  make: () => unknown,
  ended: () => void
): Promise<void> => {
  try {
    await make();
  } catch {
    // Said by the host already.
  } finally {
    ended();
  }
};

/** What the section changes through: the host's two ways, over the tools as they show now. */
export interface Permissions {
  surface: Surface;
  /** Whether the person may change anything here (an admin, and not a preview). */
  editable: boolean;
  /** The host's tools with every change pressed and not yet the host's laid over them. */
  tools: ConnectorTool[];
  isOn: (tool: ConnectorTool) => boolean;
  canSet: (tool: ConnectorTool) => boolean;
  /** Turns one tool on or off. */
  save: (tool: ConnectorTool, on: boolean) => void;
  /** Sets tools to a posture: a service's, or the whole app's. */
  setPosture: (tools: readonly ConnectorTool[], posture: Posture) => void;
}

/** The section's model over the host's tools and its two ways to change them. */
export const usePermissions = ({
  tools,
  surface,
  editable,
  onToolsChange,
  onBlock,
}: {
  tools: readonly ConnectorTool[];
  surface: Surface;
  editable: boolean;
  onToolsChange:
    | ((
        changes: readonly { id: string; choice: ConnectorToolChoice }[]
      ) => unknown)
    | undefined;
  onBlock:
    | ((
        changes: readonly { id: string; blocked: boolean }[]
      ) => Promise<unknown>)
    | undefined;
}): Permissions => {
  // Each change pressed and not yet the host's, by tool, with the press it came from: the latest
  // press of a tool wins, and a press that ends takes away only what is still its own.
  const [pending, setPending] = useState<
    ReadonlyMap<string, { change: Change; press: number }>
  >(new Map());
  const presses = useRef(0);
  // The admin's block changes, one after another.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const may = editable && surface !== "preview";
  const host = new Map(tools.map((tool) => [tool.id, tool]));
  /**
   * Whether a press sends a tool: where it differs from the host's, or from a press still on its
   * way, which may yet be refused. Each change says what the tool is to be, never a toggle, so one
   * sent again changes nothing.
   */
  const sends = (id: string, differs: (was: ConnectorTool) => boolean) => {
    const was = host.get(id);
    return pending.has(id) || (was !== undefined && differs(was));
  };
  const shown = tools.map((tool) => {
    const laid = pending.get(tool.id);
    return laid === undefined ? tool : changed(tool, laid.change);
  });
  /** Shows `changes` at once, then sends them once those pressed before are done. */
  const send = (changes: readonly Change[], make: () => unknown) => {
    if (changes.length === 0) {
      return;
    }
    presses.current += 1;
    const press = presses.current;
    setPending((had) => {
      const next = new Map(had);
      for (const change of changes) {
        next.set(change.id, { change, press });
      }
      return next;
    });
    const ended = () => {
      setPending((had) => {
        const next = new Map(had);
        for (const change of changes) {
          if (next.get(change.id)?.press === press) {
            next.delete(change.id);
          }
        }
        return next;
      });
    };
    // A connection's own queue outlives this panel. Join it immediately so
    // a read on returning to the page waits for every choice already made.
    if (surface === "choose") {
      void settled(make, ended);
      return;
    }
    const before = queue.current;
    queue.current = (async () => {
      await before;
      await settled(make, ended);
    })();
  };
  /** Each of `changing` to on or off, as one change of the host's. */
  const turn = (
    changing: readonly ConnectorTool[],
    on: (tool: ConnectorTool) => boolean
  ) => {
    if (surface === "block") {
      if (onBlock === undefined) {
        return;
      }
      const changes = changing
        .filter((tool) =>
          sends(tool.id, (was) => isOn("block", was) !== on(tool))
        )
        .map((tool) => ({ id: tool.id, blocked: !on(tool) }));
      send(changes, async () => await onBlock(changes));
      return;
    }
    const changes = changing
      .map((tool) => ({
        id: tool.id,
        choice: on(tool) ? choiceOn(tool) : ("never" as const),
      }))
      .filter((change) =>
        sends(change.id, (was) => was.choice !== change.choice)
      );
    send(changes, () => onToolsChange?.(changes));
  };
  return {
    surface,
    editable: may,
    tools: shown,
    isOn: (tool) => isOn(surface, tool),
    canSet: (tool) => canSet(surface, tool),
    save: (tool, on) => {
      if (may && canSet(surface, tool)) {
        turn([tool], () => on);
      }
    },
    setPosture: (changing, posture) => {
      if (may) {
        turn(
          changing.filter((tool) => canSet(surface, tool)),
          (tool) => wantedUnder(posture, tool)
        );
      }
    },
  };
};
