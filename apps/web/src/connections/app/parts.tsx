// The small parts an app's page and connect dialog share: its mark, the words of what Grasp may do
// (Never, Read, Write, each with an icon, so colour is never the only mark), a group's tools
// set to one choice, a connection's state as a dot and a word, whether the app is offered, and the
// Manage menu.
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Switch } from "@grasp-os/ui/components/switch";
import {
  ChevronDownIcon,
  EllipsisIcon,
  EyeIcon,
  Icon,
  LockIcon,
  PencilIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import type { ReactNode } from "react";

import type { App, AppConnection, AppState, AppToolChoice } from "./model.ts";
import { choiceUnder } from "./tools.ts";
import type { ToolGroup } from "./tools.ts";
import type { AppIntegrationWords } from "./words.ts";

const styles = stylex.create({
  // Whether it is offered: its title, the line under it, the switch at the end.
  offer: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["4"],
    minWidth: 0,
  },
  offerWords: { display: "grid", gap: space["1"], minWidth: 0 },
  offerTitle: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  offerLine: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    textWrap: "pretty",
  },
  // A host's action, laid out as if it stood there itself.
  slot: { display: "contents" },
  // A mark the host gave, in its own box at the size asked.
  mark: { display: "inline-flex", flexShrink: 0 },
  word: {
    [iconVars.size]: sizes.iconSm,
    [iconVars.stroke]: sizes.iconStroke,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  // Allowed in some way: the word in ink, so what Grasp may use stands out from the rest.
  wordOn: { color: colors.foreground },
  // A connection's state: a dot and its word.
  state: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    verticalAlign: "top",
  },
  dot: {
    width: "6px",
    height: "6px",
    borderRadius: "999px",
    flexShrink: 0,
    forcedColorAdjust: "none",
  },
  works: {
    backgroundColor: {
      default: colors.success,
      [media.forcedColors]: "CanvasText",
    },
  },
  attention: {
    backgroundColor: {
      default: colors.warning,
      [media.forcedColors]: "CanvasText",
    },
  },
  none: {
    boxShadow: {
      default: `inset 0 0 0 1px ${colors.mutedForeground}`,
      [media.forcedColors]: "inset 0 0 0 1px CanvasText",
    },
  },
});

/** The app's mark at a size: the host's, or its first letter on a tile. */
export const AppMark = ({
  app,
  size,
}: {
  app: App;
  size: "sm" | "default" | "lg";
}) =>
  app.mark === undefined ? (
    <BrandIcon decorative name={app.name} size={size} />
  ) : (
    <span aria-hidden="true" {...stylex.props(styles.mark)}>
      {app.mark}
    </span>
  );

/** A choice's icon: a lock for Never, an eye for Read, a pen for Write. */
const iconOf: Record<AppToolChoice, IconData> = {
  never: LockIcon,
  read: EyeIcon,
  write: PencilIcon,
};

/** A choice's word. */
const wordOf = (choice: AppToolChoice, words: AppIntegrationWords) =>
  ({
    never: words.never,
    read: words.read,
    write: words.write,
  })[choice];

/** The words for a choice, with its icon: what a member sees, and a summary row's end. */
export const ChoiceWord = ({
  choice,
  words,
}: {
  choice: AppToolChoice;
  words: AppIntegrationWords;
}) => (
  <span {...stylex.props(styles.word, choice !== "never" && styles.wordOn)}>
    <Icon icon={iconOf[choice]} />
    {wordOf(choice, words)}
  </span>
);

/** The tools of a group that can be chosen set to one choice: Never, reads only, or reads and asked changes. */
export const underChoice = (group: ToolGroup, choice: AppToolChoice) => {
  const preset = ({ never: "off", read: "read", write: "all" } as const)[
    choice
  ];
  return group.open.map((tool) => ({
    id: tool.id,
    choice: choiceUnder(preset, tool),
  }));
};

/**
 * Which accounts of an app that works need someone, and how each stands, in the words its row in
 * the settings says; undefined where the app's own state already says it.
 */
export const needingLine = (
  app: App,
  words: AppIntegrationWords
): string | undefined =>
  app.connection?.state === "needs-you"
    ? (app.connections ?? [])
        .filter(({ state }) => state !== "works")
        .map(({ state, account }) =>
          state === "sign-in"
            ? words.accountSignedOut(account)
            : words.accountStopped(account)
        )
        .join(" ")
    : undefined;

/** A connection's state as a quiet dot and its word, or `label`; Not connected without one. */
export const StateWord = ({
  state,
  label,
  words,
}: {
  state: AppState | undefined;
  /** In place of the state's word: which account it is about (`needingLine`). */
  label?: string | undefined;
  words: AppIntegrationWords;
}) => {
  const word =
    state === undefined
      ? words.notConnected
      : {
          works: words.works,
          "needs-you": words.needsYou,
          "sign-in": words.signedOut,
          reconnect: words.stopped,
        }[state];
  const looks = {
    works: styles.works,
    "needs-you": styles.attention,
    "sign-in": styles.attention,
    reconnect: styles.attention,
  };
  const look = state === undefined ? styles.none : looks[state];
  return (
    <span {...stylex.props(styles.state)}>
      <span aria-hidden="true" {...stylex.props(styles.dot, look)} />
      {label ?? word}
    </span>
  );
};

/**
 * Whether the app is offered in the organization, as a setting of its own: Team access (which
 * names the switch), one quiet line of what it is for, and the switch at its end. `membersConnect`
 * says whether members connect accounts of their own, else they use the connections an admin
 * shares.
 */
export const OfferSetting = ({
  app,
  offered,
  membersConnect,
  onChange,
  words,
}: {
  app: string;
  offered: boolean;
  membersConnect: boolean;
  onChange: (offered: boolean) => void;
  words: AppIntegrationWords;
}) => {
  const id = useId();
  return (
    <div data-slot="app-offer" {...stylex.props(styles.offer)}>
      <div {...stylex.props(styles.offerWords)}>
        <p id={`${id}-title`} {...stylex.props(styles.offerTitle)}>
          {words.teamAccess}
        </p>
        <p id={`${id}-line`} {...stylex.props(styles.offerLine)}>
          {words.teamAccessLine(app, membersConnect)}
        </p>
      </div>
      <Switch
        aria-describedby={`${id}-line`}
        aria-labelledby={`${id}-title`}
        checked={offered}
        onCheckedChange={onChange}
      />
    </div>
  );
};

/** What the host does for the app's actions; each left out is not offered. */
export interface AppActions {
  /**
   * A Connect of the host's own that opens its connect dialog:
   * in place of a plain Connect button, for an app not connected or to connect again, so the dialog
   * grows from it.
   */
  connect?: ReactNode;
  /** Connect it, or connect it again, where no `connect` is given. */
  onConnect?: (app: App) => void;
  /** Sign in again: to `connection` where the page's row of that account asks. */
  onSignIn?: (app: App, connection?: AppConnection) => void;
  /** Connect a second account. */
  onConnectAnother?: (app: App) => void;
  /** Enter again the client the company registered at the app's vendor, in place of the one kept. */
  onNewClient?: (app: App) => void;
  /** Disconnect it (the host asks first): `connection` where the page's row of that account asks. */
  onDisconnect?: (app: App, connection?: AppConnection) => void;
  /** Suggest the app to Grasp's catalog (the host asks first). */
  onSuggest?: (app: App) => void;
  /** Stop suggesting the app to Grasp's catalog, where it is suggested: the menu shows it working until it ends. */
  onStopSuggesting?: (app: App) => Promise<void>;
  /** Remove the app itself, with every account connected to it (the host asks first). */
  onRemove?: (app: App) => void;
  /**
   * The person is a member, who cannot connect apps: where the app waits to be connected, the page
   * says "An admin connects this" in place of Connect. Left out, a missing Connect shows nothing
   * (the host still loading what it needs), never that line.
   * @default false
   */
  member?: boolean;
}

/**
 * Manage: a menu of what can be done to the connection, then to the app itself (suggesting it to
 * Grasp's catalog), Disconnect and removing it last.
 */
export const ManageMenu = ({
  app,
  actions,
  words,
  size,
  icon = false,
}: {
  app: App;
  actions: AppActions;
  words: AppIntegrationWords;
  size: "xs" | "sm";
  /** The trigger is a quiet ⋯ named Manage, where the line beside it already says the state (the page's head). */
  icon?: boolean;
}) => {
  // An item whose run gives a Promise shows it working, the menu open, until it ends.
  const items: {
    label: string;
    run: (app: App) => unknown;
    danger?: boolean;
  }[] = [];
  if (actions.onSignIn !== undefined) {
    items.push({ label: words.signInAgain, run: actions.onSignIn });
  }
  if (actions.onConnectAnother !== undefined) {
    items.push({ label: words.connectAnother, run: actions.onConnectAnother });
  }
  if (actions.onNewClient !== undefined) {
    items.push({ label: words.newClient, run: actions.onNewClient });
  }
  if (actions.onSuggest !== undefined) {
    items.push({ label: words.suggest, run: actions.onSuggest });
  }
  if (actions.onStopSuggesting !== undefined) {
    items.push({ label: words.stopSuggesting, run: actions.onStopSuggesting });
  }
  if (actions.onDisconnect !== undefined) {
    items.push({
      label: words.disconnect,
      run: actions.onDisconnect,
      danger: true,
    });
  }
  if (actions.onRemove !== undefined) {
    items.push({ label: words.remove, run: actions.onRemove, danger: true });
  }
  if (items.length === 0) {
    return null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {icon ? (
          <Button
            aria-label={words.manage}
            size={size === "xs" ? "icon-xs" : "icon-sm"}
            variant="ghost"
          >
            <Icon icon={EllipsisIcon} />
          </Button>
        ) : (
          <Button size={size} variant="outline">
            {words.manage}
            <Icon icon={ChevronDownIcon} />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {items.map((item) => (
          <DropdownMenuItem
            key={item.label}
            variant={item.danger === true ? "destructive" : undefined}
            onSelect={() => item.run(app)}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** Connect, or Connect again: the host's dialog trigger where given, else a plain button. */
export const ConnectAction = ({
  app,
  actions,
  words,
  size,
}: {
  app: App;
  actions: AppActions;
  words: AppIntegrationWords;
  size: "xs" | "sm";
}) => {
  if (actions.connect !== undefined) {
    return <span {...stylex.props(styles.slot)}>{actions.connect}</span>;
  }
  return actions.onConnect === undefined ? null : (
    <Button
      onClick={() => {
        actions.onConnect?.(app);
      }}
      size={size}
    >
      {app.connection === undefined ? words.connect : words.connectAgain}
    </Button>
  );
};

/** Whether the person may connect it: the host gave a Connect (an admin), else it is said why not. */
export const canConnect = (actions: AppActions) =>
  actions.connect !== undefined || actions.onConnect !== undefined;

/**
 * Whether the app asks to be connected (again) before anything else: none
 * yet; or it stopped, and Connect is offered here, or it is the company's
 * and waits for an admin (`member`). One that stopped which is connected
 * again some other way (disconnected first, from Manage), and a member's
 * own, which never waits for an admin, keep their Manage menu.
 */
export const asksConnect = (app: App, actions: AppActions) =>
  app.connection === undefined ||
  (app.connection.state === "reconnect" &&
    (canConnect(actions) ||
      (actions.member === true && app.connection.forWhom === "company")));

/**
 * Whether the head of the app's page says "An admin connects this", in
 * place of Connect: for a member, where the app asks to be connected. The
 * page's notice reads it too, so it says it only where the head doesn't
 * (app-page.tsx).
 */
export const headSaysAdminConnects = (app: App, actions: AppActions) =>
  actions.member === true && asksConnect(app, actions);
