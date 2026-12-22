// The data an app's panel and page draw (panel.tsx, page.tsx): the app, its tools and what
// Grasp may do with each, and its connection when it has one. The host keeps it all and hands it in;
// a change of what a tool may do comes back through `onToolsChange`.
import type { ReactNode } from "react";

/** What a tool does: it only reads, or it changes something. */
export type AppToolKind = "read" | "write";

/**
 * What Grasp may do with a tool: `never`, it is not used; `read`, it runs without asking (only for a
 * tool that changes nothing); `write`, the person in the chat confirms each use.
 */
export type AppToolChoice = "never" | "read" | "write";

/** One tool of an app. */
export interface AppTool {
  /** A short, lasting id ("HUBSPOT_LIST_CONTACTS"). */
  id: string;
  /** Its name in words, verb first ("List contacts"). */
  name: string;
  /** One sentence about it, from the app's catalogue. */
  description?: string;
  /** Whether it only reads or changes something. */
  kind: AppToolKind;
  /** What Grasp may do with it now. */
  choice: AppToolChoice;
  /**
   * Each use of it costs the company money at the app, as the app's connector says: even one that
   * only reads asks first (tools.ts `asksFirst`).
   */
  paid?: true;
  /**
   * Its group's name, in the page's language: what it acts on, in the plural ("Contacts"), or the
   * part of a suite it belongs to, as the host names it ("Excel", "To Do"). Without it the group is
   * read from the id's part before its first dot ("users.messages.list"), else from the name
   * (tools.ts).
   */
  group?: string;
  /**
   * The choices it may take here, where the host's rules narrow them (a read on a person's own
   * connection is Read or Never). Without them, `choicesFor` (tools.ts). A choice it has that isn't
   * one of them (a Read kept of a tool that now changes something) shows, never chosen again.
   */
  choices?: readonly AppToolChoice[];
  /**
   * Why it can't be chosen at all, where it can't: blocked over every connection, or its kind of
   * access isn't turned on. It stays on Never, and a group's choice leaves it out.
   */
  unavailable?: "blocked" | "class-off";
}

/**
 * How a connection stands: it works, its sign-in ran out, or it must be connected anew. For an app
 * with several accounts, `needs-you`: it works, but one of its accounts needs someone (an expired
 * account beside one that works). `rollUp` (state.ts) reads an app's state from its accounts'.
 */
export type AppState = "works" | "needs-you" | "sign-in" | "reconnect";

/** The account an app is connected with. */
export interface AppConnection {
  /** The host's lasting id for it, where it has several: what tells the rows apart. */
  id?: string;
  /** The account, as the app calls it ("Acme HubSpot"). */
  account: string;
  /** Who it is signed in as, as the app shows it ("sales@acme.com"). Without it, the account. */
  signedInAs?: string;
  /**
   * Whose it is: the person's own, or the company's. Who in the company
   * may use the company's is its audience, which this doesn't say.
   */
  forWhom: "you" | "company";
  /** Who connected it, in words ("You", "Sanne de Wit"). */
  by: string;
  /** When, in words, written by the host in the page's language ("Nov 14"). */
  on: string;
  /** How it stands. */
  state: AppState;
}

/** A workflow or an agent that uses the app. */
export interface AppWorkflow {
  /** Its name ("Weekly pipeline report"). */
  name: string;
  /** What it is: a workflow, or an agent. @default "workflow" */
  kind?: "workflow" | "agent";
  /** Where it opens. */
  href?: string;
  /** One quiet line about it ("Runs every Monday"). */
  description?: string;
}

/** One app: its mark, name, what it is for, and its tools. */
export interface App {
  /** A short, lasting id ("hubspot"). */
  id: string;
  /** Its name ("HubSpot"). */
  name: string;
  /** Its mark: a BrandIcon, or the host's own image. Without one, its first letter on a tile. */
  mark?: ReactNode;
  /** What it is for: at most two sentences, with one line break between them, shown whole. */
  description: string;
  /**
   * Its own colour, for the dither behind its head, where the host knows it. Without it, the colour
   * is read from `markSrc`, else the mint stays.
   */
  tint?: string;
  /** Its mark as an image the page may read (same origin, or CORS), for its colour (`useMarkTint`). */
  markSrc?: string;
  /** Its tools. Leave them out where the host has not loaded them yet; then `toolCount` says how many. */
  tools?: readonly AppTool[];
  /**
   * Whether its tools' choices are known and shown. Where the host doesn't know them (a connection
   * whose choices it hasn't read, or isn't given), its tools show as counts alone.
   * @default whether it has a connection
   */
  chosen?: boolean;
  /**
   * Whether it is connected with the company's account and its choices aren't this person's to
   * make: the host's to say, as it knows who they are.
   * @default false
   */
  companyDecides?: boolean;
  /** How many tools it has, where `tools` is not loaded. */
  toolCount?: number;
  /** Its connection, when it has one: the one its tile, panel and head speak of. */
  connection?: AppConnection;
  /**
   * Every account it is connected with, `connection` among them, where there may be more than one:
   * the page lists each as a row of its connection card. Without it, `connection` alone.
   */
  connections?: readonly AppConnection[];
  /** The workflows that use it. */
  workflows?: readonly AppWorkflow[];
}
