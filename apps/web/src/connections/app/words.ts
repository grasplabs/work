import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

// The words an app's row, page and connect dialog show or say, in
// the page's language: the product's own parts, so their words come
// straight from Lingui, as #2503's catalogue gave them to its library
// blocks (`frame/part-words.tsx`, `appIntegration` and `connectApp`).

/** Every word the app's parts show or say. */
export interface AppIntegrationWords {
  connect: string;
  connectAgain: string;
  manage: string;
  /** The app's settings view. */
  settings: string;
  signInAgain: string;
  connectAnother: string;
  /** For a built-in that signs in with the company's own client: enter it again. */
  newClient: string;
  disconnect: string;
  remove: string;
  close: string;
  /** Asks for attention on a connector's row: it has to be connected again. */
  needsConnect: string;
  /** An app that works but has an account that needs someone: its row, its state. */
  needsYou: string;
  /**
   * Which account of an app needs someone, and how it stands, in its state's own word on its row
   * ("Signed out", "Stopped working"): its sign-in ran out, or it has to be connected anew.
   */
  accountSignedOut: (account: string) => string;
  accountStopped: (account: string) => string;
  forYou: string;
  /**
   * A company connection, beside "Only you": whose it is, never who may
   * use it, which is its audience.
   */
  forCompany: string;
  works: string;
  signedOut: string;
  stopped: string;
  notConnected: string;
  /** In place of how its accounts stand: an admin turned Team access off, so no one can use it. */
  turnedOff: string;
  /** Why a member sees no Connect: only an admin may connect the app. */
  adminConnects: string;
  /** What Grasp may do with the app's tools: the page's main card. */
  mayDo: string;
  usedBy: string;
  workflow: string;
  agent: string;
  /** A tool's choice it can't take now: a Read kept of a tool that now changes something. */
  staleNote: string;
  /** The same of a Read kept of a tool that costs money now. */
  stalePaidNote: string;
  /** The same of a Write kept of a tool that only reads, where a read runs on its own or not at all. */
  staleReadNote: string;
  /** In place of a tool's control: blocked over every connection, or its kind of access off. */
  blockedWord: string;
  unavailableWord: string;
  /** A tool's switch in the block view, named: on while it is allowed, off while it is blocked. */
  allowTool: (name: string) => string;
  /** A group's or a tool's control, named. */
  choiceOf: (name: string) => string;
  other: string;
  /**
   * A tool group's name in the page's language, by its key (`groupKeyOf`:
   * "excel", "todo", "contacts"). Where it gives undefined, the name is
   * read from the tools' ids.
   */
  toolGroup: (key: string) => string | undefined;
  /** How many tools a service has: what a reader hears of the number beside its name. */
  toolCount: (count: number) => string;
  /**
   * The parts of an open service: its tools that only read, those that change something, and those
   * that cost money each time, which ask first as changes do.
   */
  reads: string;
  changes: string;
  paid: string;
  /**
   * Whether the app is offered in the organization: the setting's title (and its switch's name),
   * and the line under it, which says that off stops every use of it. `membersConnect` is
   * whether a member connects an account of their own, else only an admin connects it.
   */
  teamAccess: string;
  teamAccessLine: (app: string, membersConnect: boolean) => string;
  /** Over the accounts on the settings view: one, or several. */
  connectedAccounts: (count: number) => string;
  /**
   * The quiet line under "What Grasp may do": a connection's choices as they stand (reads and
   * asked changes, or either alone), the company's rule over every connection, or the app before
   * it is connected.
   */
  mayDoChoose: string;
  /** Where changes are allowed and no read is. */
  mayDoChanges: string;
  mayDoChooseRead: string;
  /** Where its tools only read, and they are allowed: no change to speak of. */
  mayDoReads: string;
  /** In place of how a connection's tools stand, where this person isn't shown its choices. */
  eachConnection: string;
  mayDoBlock: (app: string) => string;
  mayDoPreview: string;
  mayDoCompany: string;
  /** The same lines where the app has tools that cost money each time, which ask first too. */
  mayDoChoosePaid: string;
  mayDoChangesPaid: string;
  mayDoChooseReadPaid: string;
  /** The postures, over the whole app and one service, and what the app's two mean. */
  postureAsk: string;
  postureRead: string;
  off: string;
  postureAskNote: string;
  postureReadNote: string;
  /** What they mean where the app has tools that cost money each time. */
  postureAskNotePaid: string;
  postureReadNotePaid: string;
  recommended: string;
  /** A service's posture, with how many of the tools it allows are off all the same. */
  postureAskOff: (count: number) => string;
  postureReadOff: (count: number) => string;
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
    [
      "people",
      t({
        message: "People",
        context: "Microsoft 365's contacts and directory, a group of tools",
      }),
    ],
    // Product names, the same in every language.
    ["outlook mail", "Outlook Mail"],
    ["teams", "Teams"],
    ["gmail", "Gmail"],
    ["drive", "Drive"],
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
    remove: t`Remove connector`,
    close: t`Close`,
    needsConnect: t`Connect again`,
    needsYou: t({ message: "Needs you", context: "state of one app" }),
    accountSignedOut: (account) =>
      t({
        message: `${account} is signed out.`,
        comment:
          "{account} is one account of an app (an email address) whose sign-in ran out. “Signed out” is the word its row in the app's settings shows.",
      }),
    accountStopped: (account) =>
      t({
        message: `${account} stopped working.`,
        comment:
          "{account} is one account of an app (an email address) that has to be connected anew. “Stopped working” is the word its row in the app's settings shows.",
      }),
    forYou: t`Only you`,
    forCompany: t`For the company`,
    works: t({ message: "Connected", context: "state of one app" }),
    signedOut: t({ message: "Signed out", context: "state of one app" }),
    stopped: t({ message: "Stopped working", context: "state of one app" }),
    notConnected: t`Not connected`,
    turnedOff: t({ message: "Turned off", context: "state of one app" }),
    adminConnects: t`An admin connects this`,
    mayDo: t`What Grasp may do`,
    usedBy: t`Used by`,
    workflow: t`Workflow`,
    agent: t`Agent`,
    staleNote: t`This tool now makes changes. Turn it on to allow changes after confirmation.`,
    stalePaidNote: t`Each use of this tool now costs money. Turn it on to be asked each time.`,
    staleReadNote: t`This tool no longer needs to ask first. Turn it on to let it run on its own.`,
    blockedWord: t`Blocked for your company`,
    unavailableWord: t`Not available yet`,
    allowTool: (name) => t`Allow ${name}`,
    choiceOf: (name) => t`What Grasp may do: ${name}`,
    other: t`Other`,
    toolGroup: (key) => toolGroups.get(key),
    toolCount: (count) =>
      t`${plural(count, { one: "# tool", other: "# tools" })}`,
    reads: t({ message: "Reads", context: "a service's tools that only read" }),
    changes: t({
      message: "Changes",
      context: "a service's tools that change something",
    }),
    paid: t({
      message: "Costs money",
      context: "a service's tools whose every use costs the company money",
    }),
    teamAccess: t`Team access`,
    teamAccessLine: (app, membersConnect) =>
      membersConnect
        ? t`Let your team use ${app} with their own accounts. When this is off, no one can use it in chats, Apps or workflows.`
        : t`Let your team use ${app}. When this is off, no one can use it in chats, Apps or workflows.`,
    connectedAccounts: (count) =>
      t`${plural(count, { one: "Connected account", other: "Connected accounts" })}`,
    mayDoChoose: t`Reads run on their own; changes always ask in chat first.`,
    mayDoChanges: t`Changes always ask in chat first.`,
    mayDoChooseRead: t`Reads run on their own; changes are off.`,
    mayDoReads: t`Reads run on their own.`,
    eachConnection: t({
      message: "Chosen for each connection",
      comment:
        "What Grasp may do with an app's tools is chosen on each of its connections, and isn't shown here.",
    }),
    mayDoBlock: (app) =>
      t`One rule for ${app}, applied across every connection in your company.`,
    mayDoPreview: t`Connect an account to choose what Grasp may do.`,
    mayDoCompany: t`Your company decides what Grasp may do with its account.`,
    mayDoChoosePaid: t`Reads run on their own; changes and anything that costs money always ask in chat first.`,
    mayDoChangesPaid: t`Changes and anything that costs money always ask in chat first.`,
    mayDoChooseReadPaid: t`Reads run on their own; changes and anything that costs money are off.`,
    postureAsk: t({ message: "Read & ask", context: "what Grasp may do" }),
    postureRead: t({ message: "Read only", context: "what Grasp may do" }),
    off: t({ message: "Off", context: "what Grasp may do" }),
    postureAskNote: t`Grasp reads on its own and asks in chat before sending or editing.`,
    postureReadNote: t`Grasp can search and read, never send, create, or edit anything.`,
    postureAskNotePaid: t`Grasp reads on its own and asks in chat before sending, editing, or spending money.`,
    postureReadNotePaid: t`Grasp can search and read, never send, create, or edit anything, or spend money.`,
    recommended: t`Recommended`,
    postureAskOff: (count) =>
      t({
        message: `Read & ask · ${count} off`,
        comment:
          "A service whose reads and changes are allowed, but for {count} of its tools turned off.",
      }),
    postureReadOff: (count) =>
      t({
        message: `Read only · ${count} off`,
        comment:
          "A service whose reads alone are allowed, but for {count} of them turned off.",
      }),
  };
};
