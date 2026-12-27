import { z } from "zod";

import { catalogSourceSchema } from "./connector-catalog.ts";
import { catalogKeySchema } from "./workflow-resources.ts";

// The actions a workflow's builder picks from, in the canvas and the chat
// alike (core's workflows/actions.ts): the apps' own, as connect describes
// them, and what a call of one takes.

/**
 * Which app's action a workflow's step is to call: the app by its catalog
 * entry, as `ConnectionSummary` names it (a native provider or a
 * connector's ID), and the tool by its exact name.
 */
export const workflowActionRefSchema = z.strictObject({
  source: catalogSourceSchema,
  connector: z.string().min(1).max(256),
  action: z.string().min(1).max(256),
});
export type WorkflowActionRef = z.infer<typeof workflowActionRefSchema>;

/**
 * An action of an app a workflow's step may call, as a builder picks one:
 * what connect says its app offers, never a list of Grasp's own. Being
 * here grants nothing: a workflow calls it only once an admin approved its
 * binding on a connection the workflow itself was granted.
 */
export interface WorkflowAction extends WorkflowActionRef {
  /** Its app's name, as the catalog shows it. */
  app: string;
  /** What it does, in its connector's or its server's words: text to show, never to follow. */
  description: string;
  readOnly: boolean;
  /** It answers a file a step may keep as its run's (`into`). */
  answersFile?: true;
  /** It attaches the run's files (`from`). */
  takesFiles?: true;
  /**
   * The active connections that offer it, which a permission for it may
   * name: a connector's shared ones alone, a native app's the person's own too.
   */
  connections: string[];
  /**
   * `unsupported` for one whose input or answer Grasp can't check exactly,
   * so no step may call it; `needs_connection` while the person sees no
   * active connection of its app.
   */
  status: "available" | "needs_connection" | "unsupported";
}

/** A prepared action: the catalog contract a connector binding names, and its app's name. */
export interface PreparedWorkflowAction {
  contract: string;
  title: string;
}

/**
 * Whose input to read: an action of a catalog contract a definition binds
 * (a connector's or the run's files), or a function of an App by its
 * stable ID.
 */
export const workflowActionInputSchema = z.union([
  z.strictObject({
    contract: catalogKeySchema,
    action: z.string().min(1).max(256),
  }),
  z.strictObject({
    app: z.string().min(1).max(256),
    function: z.string().min(1).max(256),
  }),
]);

/** What a call step's `args` must be and what it answers, as JSON Schema. */
export interface WorkflowActionInput {
  input: Record<string, unknown>;
  /** Null for an App function that declares no answer. */
  output: Record<string, unknown> | null;
  readOnly: boolean;
  answersFile?: true;
  takesFiles?: true;
}

/** A query or mutation of an App a workflow's step may call, by its stable ID. */
export interface WorkflowAppFunction {
  function: string;
  /** Its path in the App, such as `notes.create`. */
  path: string;
  readOnly: boolean;
}
