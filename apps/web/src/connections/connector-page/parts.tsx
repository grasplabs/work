// The small parts an app's page and connect dialog share: its mark, a connection's state as a dot
// and a word, whether the app is offered, and the Manage menu.
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Switch } from "@grasp-os/ui/components/switch";
import { EllipsisIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

import type { ConnectorDetails, ConnectorState } from "./model.ts";
import type { ConnectorWords } from "./words.ts";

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
  // A mark the host gave, in its own box at the size asked.
  mark: { display: "inline-flex", flexShrink: 0 },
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
export const ConnectorMark = ({
  details,
  size,
}: {
  details: ConnectorDetails;
  size: "sm" | "default" | "lg";
}) =>
  details.mark === undefined ? (
    <BrandIcon decorative name={details.name} size={size} />
  ) : (
    <span aria-hidden="true" {...stylex.props(styles.mark)}>
      {details.mark}
    </span>
  );

/**
 * Which accounts of an app that works need someone, and how each stands, in the words its row in
 * the settings says; undefined where the app's own state already says it.
 */
export const needingLine = (
  details: ConnectorDetails,
  words: ConnectorWords
): string | undefined =>
  details.connection?.state === "needs-you"
    ? (details.connections ?? [])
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
  state: ConnectorState | undefined;
  /** In place of the state's word: which account it is about (`needingLine`). */
  label?: string | undefined;
  words: ConnectorWords;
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
  name,
  offered,
  busy = false,
  membersConnect,
  onChange,
  words,
}: {
  name: string;
  offered: boolean;
  /** A change is being saved: it takes no other. */
  busy?: boolean;
  membersConnect: boolean;
  onChange: (offered: boolean) => void;
  words: ConnectorWords;
}) => {
  const id = useId();
  return (
    <div data-slot="connector-offer" {...stylex.props(styles.offer)}>
      <div {...stylex.props(styles.offerWords)}>
        <p id={`${id}-title`} {...stylex.props(styles.offerTitle)}>
          {words.teamAccess}
        </p>
        <p id={`${id}-line`} {...stylex.props(styles.offerLine)}>
          {words.teamAccessLine(name, membersConnect)}
        </p>
      </div>
      <Switch
        aria-describedby={`${id}-line`}
        aria-labelledby={`${id}-title`}
        checked={offered}
        onCheckedChange={onChange}
        readOnly={busy}
      />
    </div>
  );
};

/** What the host does for the app's actions; each left out is not offered. */
export interface ConnectorActions {
  /** Connect it, or connect it again. */
  onConnect?: () => void;
  /** Sign in again to the account that asks for it. */
  onSignIn?: () => void;
  /** Connect a second account. */
  onConnectAnother?: () => void;
  /** Enter again the client the company registered at the app's vendor, in place of the one kept. */
  onNewClient?: () => void;
  /** Remove the app itself, with every account connected to it (the host asks first). */
  onRemove?: () => void;
  /**
   * The person is a member, who cannot connect apps: where the app waits to be connected, the page
   * says "An admin connects this" in place of Connect. Left out, a missing Connect shows nothing
   * (the host still loading what it needs), never that line.
   * @default false
   */
  member?: boolean;
}

/** Manage: a quiet ⋯ with what can be done to the app, removing it last. */
export const ManageMenu = ({
  actions,
  words,
}: {
  actions: ConnectorActions;
  words: ConnectorWords;
}) => {
  const items: { label: string; run: () => void; danger?: boolean }[] = [];
  if (actions.onSignIn !== undefined) {
    items.push({ label: words.signInAgain, run: actions.onSignIn });
  }
  if (actions.onConnectAnother !== undefined) {
    items.push({ label: words.connectAnother, run: actions.onConnectAnother });
  }
  if (actions.onNewClient !== undefined) {
    items.push({ label: words.newClient, run: actions.onNewClient });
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
        <Button aria-label={words.manage} size="icon-sm" variant="ghost">
          <Icon icon={EllipsisIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {items.map(({ label, run, danger = false }) => (
          <DropdownMenuItem
            key={label}
            variant={danger ? "destructive" : undefined}
            onSelect={run}
          >
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** Connect, or Connect again; nothing where the host offers neither. */
export const ConnectAction = ({
  details,
  actions: { onConnect },
  words,
}: {
  details: ConnectorDetails;
  actions: ConnectorActions;
  words: ConnectorWords;
}) =>
  onConnect === undefined ? null : (
    <Button onClick={onConnect} size="sm">
      {details.connection === undefined ? words.connect : words.connectAgain}
    </Button>
  );

/** Whether the person may connect it: the host gave a Connect (an admin), else it is said why not. */
export const canConnect = (actions: ConnectorActions) =>
  actions.onConnect !== undefined;

/**
 * Whether the app asks to be connected (again) before anything else: none
 * yet; or it stopped, and Connect is offered here, or it is the company's
 * and waits for an admin (`member`). One that stopped which is connected
 * again some other way (disconnected first), and a member's
 * own, which never waits for an admin, keep their Manage menu.
 */
export const asksConnect = (
  details: ConnectorDetails,
  actions: ConnectorActions
) =>
  details.connection === undefined ||
  (details.connection.state === "reconnect" &&
    (canConnect(actions) ||
      (actions.member === true && details.connection.forWhom === "company")));

/**
 * Whether the head of the app's page says "An admin connects this", in
 * place of Connect: for a member, where the app asks to be connected. The
 * page's notice reads it too, so it says it only where the head doesn't
 * (connector-page.tsx).
 */
export const headSaysAdminConnects = (
  details: ConnectorDetails,
  actions: ConnectorActions
) => actions.member === true && asksConnect(details, actions);
