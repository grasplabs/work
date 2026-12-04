import type { NodeDirection } from "../nodes/node-entry.ts";
import { nodes } from "../nodes/studio.tsx";
import type { WaitKind } from "./build-model.ts";

// Which node of the studio a card on the canvas is, so a press on the card
// opens that node's panel. A start by hand, on a schedule or from a webhook
// has no panel in the studio yet: it keeps the settings beside its card.
const nodeOfOffer: Record<string, string> = {
  ai: "agent",
  sort: "agent",
  extract: "agent",
  summary: "agent",
  "send-mail": "action",
  exact: "action",
  hubspot: "action",
  sendcloud: "action",
  files: "action",
  http: "action",
  approval: "approval",
  if: "condition",
  each: "repeat",
  wait: "wait",
  end: "stop",
  "mail-in": "app-event",
  connection: "app-event",
};

/** The panel a card opens: its node's first direction, the one drawn as its health. */
export const panelOf = (
  offer: string,
  wait: WaitKind | undefined
): NodeDirection["panel"] | undefined => {
  const id =
    offer === "wait" && wait === "event" ? "wait-for" : nodeOfOffer[offer];
  return nodes.find((node) => node.id === id)?.directions[0]?.panel;
};
