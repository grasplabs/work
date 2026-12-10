import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

// The words an app's tile, panel, page and connect dialog show or say, in
// the page's language: the product's own parts, so their words come
// straight from Lingui, as #2503's catalogue gave them to its library
// blocks (`frame/part-words.tsx`, `appIntegration` and `connectApp`).

/** Every word the app's parts show or say. */
export interface AppIntegrationWords {
  connect: string;
  connectAgain: string;
  manage: string;
  /** The panel's way to the app's own page. */
  settings: string;
  signInAgain: string;
  connectAnother: string;
  /** For a built-in that signs in with the company's own client: enter it again. */
  newClient: string;
  disconnect: string;
  close: string;
  /** How many tools an app has, where they aren't read yet. */
  tools: (count: number) => string;
  /** Asks for attention on a connector's row: it has to be connected again. */
  needsConnect: string;
  /** An app that works but has an account that needs someone: its row, its state. */
  needsYou: string;
  account: string;
  connection: string;
  signedInAs: string;
  forWhom: string;
  forYou: string;
  forEveryone: string;
  works: string;
  signedOut: string;
  stopped: string;
  notConnected: string;
  /** Why a member sees no Connect: only an admin may connect the app. */
  adminConnects: string;
  /** What Grasp may do with the app's tools: the page's main card and the panel's section. */
  mayDo: string;
  /** How many tools read and how many change. */
  counts: (reads: number, writes: number) => string;
  /** The bar's key: how many read, how many change. */
  readCount: (count: number) => string;
  changeCount: (count: number) => string;
  allTools: (count: number) => string;
  usedBy: string;
  workflow: string;
  agent: string;
  whoCanUse: string;
  searchTools: string;
  noMatch: string;
  never: string;
  read: string;
  write: string;
  mixed: string;
  /** What each means, in the control's list, for a group of tools. */
  neverNote: string;
  readNote: string;
  writeNote: string;
  mixedNote: string;
  /** What each means for one tool. */
  toolReadNote: string;
  toolWriteNote: string;
  /** A tool's choice it can't take now: a Read kept of a tool that now changes something. */
  staleNote: string;
  /** In place of a tool's control: blocked over every connection, or its kind of access off. */
  blockedWord: string;
  unavailableWord: string;
  /** A tool's switch in the block view, named: on while it is blocked. */
  blockTool: (name: string) => string;
  /** Beside that switch: whether the tool is blocked. */
  blockedState: string;
  notBlockedState: string;
  /** A group's or a tool's control, named. */
  choiceOf: (name: string) => string;
  other: string;
  /**
   * A tool group's name in the page's language, by its key (`groupKeyOf`:
   * "excel", "todo", "contacts"). Where it gives undefined, the name is
   * read from the tools' ids.
   */
  toolGroup: (key: string) => string | undefined;
  /** A tool's kind, as a small badge before its name: it reads, or it asks before it changes something. */
  readBadge: string;
  asksBadge: string;
  /** A description cut at its lines: show it whole, then cut it again. */
  showMore: string;
  showLess: string;
  /**
   * Whether the app is offered in the organization: the setting's title (and its switch's name),
   * its state as a word, and the line that says what that state means. `membersConnect` is
   * whether a member connects an account of their own, else only an admin connects it.
   */
  offerTitle: (app: string, membersConnect: boolean) => string;
  offeredState: string;
  hiddenState: string;
  offeredOn: (app: string, membersConnect: boolean) => string;
  offeredOff: (app: string) => string;
  /** The presets over every tool: their group's name, and each preset with how many tools it allows. */
  presets: string;
  allOff: string;
  readOnly: (count: number) => string;
  readAndAsk: (count: number) => string;
  askOnly: (count: number) => string;
  /** What the tools allowed add up to in a chat, in one sentence. */
  nothingAllowed: (app: string) => string;
  readsOnly: string;
  readsAndAsks: string;
  /** How many tools read, ask first, and are off. */
  tally: (reads: number, asks: number, off: number) => string;
  /** A group's choice, as one of three: off, reads only, or reads and asked changes (asked changes alone where it only changes). */
  groupOff: string;
  groupRead: string;
  groupReadAsk: string;
  groupAsk: string;
  /** A group whose tools are set one by one, matching none of the three. */
  custom: string;
}

/** The app's parts' words, in the page's language. */
export const useAppIntegrationWords = (): AppIntegrationWords => {
  const { t } = useLingui();
  const toolGroups = new Map([
    ["mail", t({ message: "Mail", context: "a group of an app's tools" })],
    [
      "calendar",
      t({ message: "Calendar", context: "a group of an app's tools" }),
    ],
    ["chats", t({ message: "Chats", context: "a group of an app's tools" })],
    ["files", t({ message: "Files", context: "a group of an app's tools" })],
    [
      "meetings",
      t({ message: "Meetings", context: "a group of an app's tools" }),
    ],
    ["lists", t({ message: "Lists", context: "a group of an app's tools" })],
    [
      "sheets",
      t({
        message: "Sheets",
        context: "Google's spreadsheets, a group of tools",
      }),
    ],
    [
      "contacts",
      t({ message: "Contacts", context: "a group of an app's tools" }),
    ],
    [
      "pull requests",
      t({ message: "Pull requests", context: "a group of an app's tools" }),
    ],
    // Product names, the same in every language.
    ["excel", "Excel"],
    ["word", "Word"],
    ["onenote", "OneNote"],
    ["planner", "Planner"],
    ["todo", "To Do"],
    ["sharepoint", "SharePoint"],
    ["onedrive", "OneDrive"],
  ]);
  return {
    connect: t`Connect`,
    connectAgain: t`Connect again`,
    manage: t`Manage`,
    settings: t`Settings`,
    signInAgain: t`Sign in again`,
    connectAnother: t`Connect another account`,
    newClient: t`Enter the client again`,
    disconnect: t`Disconnect`,
    close: t`Close`,
    tools: (toolCount) =>
      t`${plural(toolCount, { one: "# tool", other: "# tools" })}`,
    needsConnect: t`Connect again`,
    needsYou: t({ message: "Needs you", context: "state of one app" }),
    account: t`Account`,
    connection: t`Connection`,
    signedInAs: t`Signed in as`,
    forWhom: t`For`,
    forYou: t`Only you`,
    forEveryone: t`Everyone`,
    works: t({ message: "Connected", context: "state of one app" }),
    signedOut: t({ message: "Signed out", context: "state of one app" }),
    stopped: t({ message: "Stopped working", context: "state of one app" }),
    notConnected: t`Not connected`,
    adminConnects: t`An admin connects this`,
    mayDo: t`What Grasp may do`,
    counts: (reads, writes) =>
      t({
        message: `${reads} read · ${writes} change`,
        comment:
          "How many of an app's tools only read, and how many change something.",
      }),
    readCount: (count) =>
      t({
        message: `${count} read`,
        comment: "How many of an app's tools only read.",
      }),
    changeCount: (count) =>
      t({
        message: `${count} change`,
        comment: "How many of an app's tools change something.",
      }),
    allTools: (count) =>
      t`${plural(count, { one: "The # tool", other: "All # tools" })}`,
    usedBy: t`Used by`,
    workflow: t`Workflow`,
    agent: t`Agent`,
    whoCanUse: t`Who can use it`,
    searchTools: t`Search tools`,
    noMatch: t`No tool matches`,
    never: t({ message: "Never", context: "what a tool may do" }),
    read: t({ message: "Read", context: "what a tool may do" }),
    write: t({ message: "Write", context: "what a tool may do" }),
    mixed: t({ message: "Mixed", context: "what a tool may do" }),
    neverNote: t`Grasp doesn't use these`,
    readNote: t`Reads without asking, except when a chat would visit a web address, and changes nothing`,
    writeNote: t`Reads; the person in the chat confirms each change`,
    mixedNote: t`Set tool by tool`,
    toolReadNote: t`Runs without asking, except when a chat would visit a web address`,
    toolWriteNote: t`The person in the chat confirms each use`,
    staleNote: t`Set to Read, but it now changes something: choose Write or Never.`,
    blockedWord: t`Blocked for your company`,
    unavailableWord: t`Not available yet`,
    blockTool: (name) => t`Block ${name}`,
    blockedState: t`Blocked`,
    notBlockedState: t`Not blocked`,
    choiceOf: (name) => t`What Grasp may do: ${name}`,
    other: t`Other`,
    toolGroup: (key) => toolGroups.get(key),
    readBadge: t({ message: "Read", context: "a tool that only reads" }),
    asksBadge: t({
      message: "Asks first",
      context: "a tool that changes something, and asks before it does",
    }),
    showMore: t`Show more`,
    showLess: t`Show less`,
    offerTitle: (app, membersConnect) =>
      membersConnect
        ? t`Allow team members to connect ${app}`
        : t`Show ${app} to your team`,
    offeredState: t`Visible to team`,
    hiddenState: t`Hidden from team`,
    offeredOn: (app, membersConnect) =>
      membersConnect
        ? t`Everyone at your company can see ${app} in Connectors and sign in with their own account.`
        : t`Everyone at your company can see ${app} in Connectors and use the connections you share.`,
    offeredOff: (app) =>
      t`Hidden from team members, and nobody can connect ${app}. Connections already made keep working.`,
    presets: t`Permission presets`,
    allOff: t`Turn all off`,
    readOnly: (count) =>
      t({
        message: `Read only (${count})`,
        comment:
          "A preset that lets Grasp use every tool that only reads; {count} is how many.",
      }),
    readAndAsk: (count) =>
      t({
        message: `Read + Ask to change (${count})`,
        comment:
          "A preset that lets Grasp read, and change things after asking; {count} is how many tools.",
      }),
    askOnly: (count) =>
      t({
        message: `Ask to change (${count})`,
        comment:
          "A preset that lets Grasp change things after asking; {count} is how many tools.",
      }),
    nothingAllowed: (app) =>
      t`Grasp won't use ${app} in chats until you allow tools below.`,
    readsOnly: t`Read-only: Grasp looks things up automatically and never sends or changes anything.`,
    readsAndAsks: t`Grasp reads automatically and always asks you to confirm before making changes.`,
    tally: (reads, asks, off) =>
      t({
        message: `${reads} read · ${asks} ask · ${off} off`,
        comment:
          "How many of an app's tools Grasp uses to read, uses after asking, and doesn't use.",
      }),
    groupOff: t({
      message: "Off",
      context: "what Grasp may do with a group of tools",
    }),
    groupRead: t({
      message: "Read",
      context: "what Grasp may do with a group of tools",
    }),
    groupReadAsk: t({
      message: "Read & Ask",
      context: "what Grasp may do with a group of tools",
    }),
    groupAsk: t({
      message: "Ask first",
      context: "what Grasp may do with a group of tools",
    }),
    custom: t({
      message: "Custom",
      context: "a group of tools set one by one",
    }),
  };
};
