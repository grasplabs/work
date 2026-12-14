// An app's own page, in one centred column (46rem), read from the top, in two views: its overview,
// and its settings on their own (`view`), which Settings in the overview's head opens.
//
// The overview:
//   head      on the page's ground: the app's mark, its name and the host's one quiet line under it
//             (what kind of app it is, and any attention state), and its actions at the line's end:
//             connected, the ⋯ that manages it (when it has items), Settings and the host's main
//             status/action; else Settings and Connect, or for a member who can't, who does
//   hero      the host's: what to ask of the app
//   about     what the app is for, as body copy; the workflows and agents that use it, only when
//             something does; then the host's facts and its notices
//
// The settings, under the host's way back to the overview and a head of the mark, the name and
// "Settings" under it, each part flat on the page's ground, a hairline between them:
//   offer     whether it is offered (an admin): Team access, one quiet line, its switch
//   accounts  a quiet word over a row for each account it is connected with (the account, who
//             connected it and when, its state, who can use it, and signing in again and
//             disconnecting, which wrap under the account on a phone)
//   may do    "What Grasp may do", posture first (permissions-posture.tsx)
//   host      what the host adds (`children`): its notices, a connection's access
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemContent,
  ItemDetail,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import {
  ChevronRightIcon,
  Icon,
  SettingsIcon,
  WandSparklesIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Fragment, useId } from "react";
import type { ReactNode } from "react";

import { useFollow } from "../follow-links.tsx";
import type { App, AppConnection, AppToolChoice } from "./model.ts";
import {
  AppMark,
  asksConnect,
  canConnect,
  ConnectAction,
  headSaysAdminConnects,
  ManageMenu,
  OfferSetting,
  StateWord,
} from "./parts.tsx";
import type { AppActions } from "./parts.tsx";
import { PosturePermissions } from "./permissions-posture.tsx";
import { useAppIntegrationWords } from "./words.ts";
import type { AppIntegrationWords } from "./words.ts";

/** The column's measure: an editorial width, centred. */
const COLUMN = "46rem";

const styles = stylex.create({
  // The column stands centred in the page.
  page: { position: "relative", isolation: "isolate", minWidth: 0 },
  column: {
    display: "grid",
    gap: space["8"],
    width: "100%",
    maxWidth: COLUMN,
    marginInline: "auto",
    minWidth: 0,
  },
  // The head, on the page's ground: the mark, the name and its one quiet line, and the actions at
  // the line's end, which go under the words on a phone.
  head: {
    display: "grid",
    gridTemplateColumns: {
      default: "auto minmax(0, 1fr) auto",
      [media.maxSm]: "auto minmax(0, 1fr)",
    },
    columnGap: space["4"],
    rowGap: space["4"],
    alignItems: "center",
  },
  headWords: { display: "grid", gap: space["1"], minWidth: 0 },
  headActions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: { default: "flex-end", [media.maxSm]: "flex-start" },
    gap: space["2"],
    gridColumn: { default: "auto", [media.maxSm]: "1 / -1" },
  },
  name: {
    margin: 0,
    fontFamily: font.serif,
    fontSize: font.headingMd,
    lineHeight: font.headingMdLine,
    fontWeight: font.weightNormal,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  meta: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  // What the app is for, under the hero: body copy, nothing round it.
  description: {
    margin: 0,
    maxWidth: "100%",
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    color: colors.foreground,
    textWrap: "pretty",
  },
  // A section of the page: its title over a hairline, its count quiet beside it.
  section: { display: "grid", gap: space["4"], minWidth: 0 },
  sectionTitle: {
    display: "flex",
    alignItems: "baseline",
    gap: space["2"],
    margin: 0,
    paddingBlockEnd: space["3"],
    borderBlockEnd: `${sizes.hairline} solid ${colors.border}`,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    outline: "none",
  },
  count: { color: colors.mutedForeground, fontWeight: font.weightNormal },
  // The settings view: its parts with room between them, a hairline over each but the first.
  settings: { display: "grid", gap: space["6"], minWidth: 0 },
  part: {
    display: "grid",
    gap: space["3"],
    minWidth: 0,
    paddingBlockStart: { default: space["6"], ":first-child": 0 },
    borderBlockStartWidth: { default: sizes.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  // In the settings view's head, under the name: the word that says which view it is.
  view: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  // Over the accounts: a quiet word in small capitals.
  kicker: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightSemibold,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    color: colors.mutedForeground,
  },
  help: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  kind: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  chevron: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
    transform: { default: "none", ":dir(rtl)": "scaleX(-1)" },
  },
  // The accounts: one grid for every row, so each row's state stands in one column at the same x and
  // its actions in the column after; the rows are its subgrid. Measured by the card's own width: under
  // 28rem the actions wrap under the words, at their start.
  accountsBox: { containerType: "inline-size" },
  accounts: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) auto auto",
      "@container (width < 28rem)": "minmax(0, 1fr) auto",
    },
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // An account's row, a hairline over every row but the first.
  account: {
    display: "grid",
    paddingBlock: space["3"],
    gridColumn: "1 / -1",
    gridTemplateColumns: "subgrid",
    alignItems: "center",
    columnGap: space["4"],
    rowGap: space["2"],
    borderBlockStartWidth: { default: sizes.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  accountWords: { display: "grid", minWidth: 0 },
  // The account, on one line: a long address ends in an ellipsis, never breaks.
  accountName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  // Its state: the dot and its word on one line, at any width, on the row's middle with its actions.
  accountState: {
    display: "inline-flex",
    alignSelf: "center",
    whiteSpace: "nowrap",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  accountActions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: {
      default: "flex-end",
      "@container (width < 28rem)": "flex-start",
    },
    gap: space["2"],
    gridColumn: { default: "auto", "@container (width < 28rem)": "1 / -1" },
  },
  // Who can use it, wrapped under the account: its word starts on the account's own start.
  who: {
    display: "inline-flex",
    marginInlineStart: {
      default: 0,
      "@container (width < 28rem)": `calc(-1 * ${space["2"]})`,
    },
  },
});

/** Every prop an AppPage takes. */
export interface AppPageProps extends AppActions {
  app: App;
  /** The person may change what Grasp may do and who uses it (an admin). */
  editable?: boolean;
  /**
   * A change of what Grasp may do with some tools: the host keeps it. The page shows it at once,
   * until the promise it gives back ends (the host has it, or refused it and said why); without
   * one, until the host's tools are drawn again.
   */
  onToolsChange?: (
    changes: readonly { id: string; choice: AppToolChoice }[]
  ) => unknown;
  /**
   * At the end of "What Grasp may do"'s title: the host's control that picks which connection's
   * choices it shows, where there is a choice; nothing where the account row above already says.
   */
  toolsHead?: ReactNode;
  /** The host's notices under "What Grasp may do"'s heading, flat on the page: what to do before anything works. */
  toolsNotes?: ReactNode;
  /**
   * Whose tools "What Grasp may do" shows, where the host shows one of several (a connection's, or
   * the block list): a change shown before the host has it stays with them, never another's.
   */
  toolsOf?: string | undefined;
  /**
   * Blocks tools over every connection, or lets them through again: with it, "What Grasp may do" is
   * the admin's company-wide rule, a switch on each tool (off while `AppTool.unavailable` is
   * `blocked`). A switch, a posture or a service's mode sends every tool whose state it changes in
   * one call, and shows them changed at once; a rejection turns them back (the host says why).
   * Calls go one after another, in the order pressed. The host keeps it.
   */
  onBlock?: (
    changes: readonly { id: string; blocked: boolean }[]
  ) => Promise<unknown>;
  /** A change of who may use an account: the host keeps it. Without it, who may use it is shown as words. */
  onForWhomChange?: (
    forWhom: AppConnection["forWhom"],
    connection: AppConnection
  ) => void;
  /**
   * An account row's own actions, in place of Sign in again and Disconnect from `onSignIn` and
   * `onDisconnect`: the host's triggers, so the dialogs they open grow from them.
   */
  accountActions?: (connection: AppConnection) => ReactNode;
  /** A line of the host's under an account's words: a notice of what can be done to it. */
  accountNote?: (connection: AppConnection) => ReactNode;
  /** What the host adds under the settings view's own sections, in the same column: a connection's access. */
  children?: ReactNode;
  /** Whether the app is offered in the organization. With `onOfferedChange`, a setting of its own at the top of the settings (an admin). */
  offered?: boolean;
  /** A change of whether it is offered: the host keeps it. */
  onOfferedChange?: (offered: boolean) => void;
  /**
   * Whether members connect accounts of their own, so the offer's words say they sign in; else they
   * use the connections an admin shares. @default false
   */
  membersConnect?: boolean;
  /**
   * A connection keeps at least one tool allowed (a Composio toolkit's): no Off posture for the
   * whole app, and a word that disconnecting stops it. @default false
   */
  requiresOneTool?: boolean;
  /** Which view the page shows: its overview, or its settings alone. @default "overview" */
  view?: "overview" | "settings";
  /**
   * The host's link to the settings view, drawn as the overview head's Settings button: given the
   * button's words, it returns the one link that holds them.
   */
  settingsLink?: (words: ReactNode) => ReactNode;
  /** Over the settings view's head: the host's way back to the overview. */
  back?: ReactNode;
  /** The host's notices, in either view: why the page can't say all it would. */
  notices?: ReactNode;
  /** The one quiet line under the name: what kind of app it is, and how it stands. */
  meta?: ReactNode;
  /** The host's main status or action for a connected app, last at the head's end. */
  primary?: ReactNode;
  /** Under the head: the host's showcase of what to ask of the app. */
  hero?: ReactNode;
  /** After what uses it: the host's facts about the app. */
  about?: ReactNode;
}

/**
 * The head's actions. Connected: the quiet ⋯ that manages it (when it has items), Settings, and
 * the host's main status or action. Waiting to be connected: Settings where there are any, and
 * Connect (or, for a member who can't, who does).
 */
const HeadActions = ({
  app,
  actions,
  words,
  settings,
  primary,
}: {
  app: App;
  actions: AppActions;
  words: AppIntegrationWords;
  /** The host's link to the settings view, where the page has any. */
  settings: ((words: ReactNode) => ReactNode) | undefined;
  primary: ReactNode;
}) => {
  const toThem =
    settings === undefined ? null : (
      <Button asChild size="sm" variant="outline">
        {settings(
          <>
            <Icon icon={SettingsIcon} />
            {words.settings}
          </>
        )}
      </Button>
    );
  if (!asksConnect(app, actions)) {
    return (
      <>
        <ManageMenu app={app} actions={actions} words={words} size="sm" icon />
        {toThem}
        {primary}
      </>
    );
  }
  let connect: ReactNode = null;
  if (headSaysAdminConnects(app, actions)) {
    connect = <span {...stylex.props(styles.help)}>{words.adminConnects}</span>;
  } else if (canConnect(actions)) {
    connect = (
      <ConnectAction app={app} actions={actions} words={words} size="sm" />
    );
  }
  return (
    <>
      {toThem}
      {connect}
    </>
  );
};

/** Who can use an account, as a quiet Select: where the person may change it and the host keeps it. */
const WhoSelect = ({
  connection,
  words,
  onChange,
}: {
  connection: AppConnection;
  words: AppIntegrationWords;
  onChange: (
    forWhom: AppConnection["forWhom"],
    connection: AppConnection
  ) => void;
}) => (
  <Select
    value={connection.forWhom}
    items={[
      { value: "everyone", label: words.forEveryone },
      { value: "you", label: words.forYou },
    ]}
    onValueChange={(next) => {
      if (next === "everyone" || next === "you") {
        onChange(next, connection);
      }
    }}
  >
    <SelectTrigger aria-label={words.whoCanUse} size="sm" variant="ghost">
      <SelectValue />
    </SelectTrigger>
    <SelectContent />
  </Select>
);

/** What can be done to one account: the host's own, else Sign in again (where it asks) and Disconnect. */
const AccountActions = ({
  app,
  connection,
  actions,
  words,
}: {
  app: App;
  connection: AppConnection;
  actions: AppActions;
  words: AppIntegrationWords;
}) => (
  <>
    {actions.onSignIn === undefined || connection.state !== "sign-in" ? null : (
      <Button
        onClick={() => {
          actions.onSignIn?.(app, connection);
        }}
        size="sm"
        variant="ghost"
      >
        {words.signInAgain}
      </Button>
    )}
    {actions.onDisconnect === undefined ? null : (
      <Button
        onClick={() => {
          actions.onDisconnect?.(app, connection);
        }}
        size="sm"
        variant="ghost"
      >
        {words.disconnect}
      </Button>
    )}
  </>
);

/** One account: who it is, who connected it and when, who can use it, its state, and its actions. */
const AccountRow = ({
  app,
  connection,
  onForWhomChange,
  actions,
  words,
  own,
  note,
}: {
  app: App;
  connection: AppConnection;
  onForWhomChange: AppPageProps["onForWhomChange"];
  actions: AppActions;
  words: AppIntegrationWords;
  own: ReactNode;
  note: ReactNode;
}) => {
  const name = connection.signedInAs ?? connection.account;
  const forWhom =
    connection.forWhom === "everyone" ? words.forEveryone : words.forYou;
  // Who can use it: a Select among its actions where it may be changed, else words after when.
  const who =
    onForWhomChange === undefined ? null : (
      <span {...stylex.props(styles.who)}>
        <WhoSelect
          connection={connection}
          words={words}
          onChange={onForWhomChange}
        />
      </span>
    );
  const when =
    who === null
      ? `${connection.by}, ${connection.on} · ${forWhom}`
      : `${connection.by}, ${connection.on}`;
  const acts = own ?? (
    <AccountActions
      app={app}
      connection={connection}
      actions={actions}
      words={words}
    />
  );
  return (
    <li
      data-slot="app-account"
      data-state={connection.state}
      {...stylex.props(styles.account)}
    >
      <span {...stylex.props(styles.accountWords)}>
        <span {...stylex.props(styles.accountName)} title={name}>
          {name}
        </span>
        <span {...stylex.props(styles.help)}>{when}</span>
        {note === undefined || note === null ? null : (
          <span {...stylex.props(styles.help)}>{note}</span>
        )}
      </span>
      {/* Said only when it asks for something: the head's menu already says it is connected. */}
      <span {...stylex.props(styles.accountState)}>
        {connection.state === "works" ? null : (
          <StateWord state={connection.state} words={words} />
        )}
      </span>
      <span {...stylex.props(styles.accountActions)}>
        {who}
        {acts}
      </span>
    </li>
  );
};

/** The accounts, flat on the page: a quiet word over a row for each. */
const Accounts = ({
  app,
  accounts,
  onForWhomChange,
  actions,
  words,
  own,
  note,
}: {
  app: App;
  accounts: readonly AppConnection[];
  /** Changed only where the host can keep the change. */
  onForWhomChange: AppPageProps["onForWhomChange"];
  actions: AppActions;
  words: AppIntegrationWords;
  own: AppPageProps["accountActions"];
  note: AppPageProps["accountNote"];
}) => {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      {...stylex.props(styles.part, styles.accountsBox)}
    >
      <p id={id} {...stylex.props(styles.kicker)}>
        {words.connectedAccounts(accounts.length)}
      </p>
      <ul aria-label={words.connection} {...stylex.props(styles.accounts)}>
        {accounts.map((each) => (
          <AccountRow
            key={each.id ?? each.signedInAs ?? each.account}
            app={app}
            connection={each}
            onForWhomChange={onForWhomChange}
            actions={actions}
            words={words}
            own={own?.(each)}
            note={note?.(each)}
          />
        ))}
      </ul>
    </section>
  );
};

/** Used by: the workflows and agents that use it; nothing at all while nothing does. */
const UsedByRows = ({
  app,
  words,
}: {
  app: App;
  words: AppIntegrationWords;
}) => {
  const follow = useFollow();
  return (
    <ItemGroup aria-label={words.usedBy}>
      {(app.workflows ?? []).map(({ href, ...user }, index) => (
        <Fragment key={href ?? user.name}>
          {index > 0 && <ItemSeparator />}
          <Item
            onClick={
              href === undefined
                ? undefined
                : (event) => {
                    follow(href, event);
                  }
            }
            size="xs"
          >
            <ItemMedia>
              <Icon
                icon={user.kind === "agent" ? WandSparklesIcon : WorkflowIcon}
              />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {user.name}
                <ItemDetail>
                  <span {...stylex.props(styles.kind)}>
                    {user.kind === "agent" ? words.agent : words.workflow}
                    {href === undefined ? null : (
                      <span
                        aria-hidden="true"
                        {...stylex.props(styles.chevron)}
                      >
                        <Icon icon={ChevronRightIcon} />
                      </span>
                    )}
                  </span>
                </ItemDetail>
              </ItemTitle>
            </ItemContent>
          </Item>
        </Fragment>
      ))}
    </ItemGroup>
  );
};

/** A section of the page: its title over a hairline, with its count where it has one. */
const PageSection = ({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} {...stylex.props(styles.section)}>
      <h2 id={id} {...stylex.props(styles.sectionTitle)}>
        {title}
        {count === undefined ? null : (
          <span {...stylex.props(styles.count)}>{count}</span>
        )}
      </h2>
      {children}
    </section>
  );
};

/**
 * An app's own page. Its overview: its head, the host's hero, what it is for, what uses it, the
 * host's facts. Its settings, on their own: whether it is offered, its accounts, what Grasp may do,
 * and the host's own.
 */
export const AppPage = ({
  app,
  editable = false,
  onToolsChange,
  toolsHead,
  toolsNotes,
  toolsOf,
  onBlock,
  onForWhomChange,
  accountActions,
  accountNote,
  offered,
  onOfferedChange,
  membersConnect,
  requiresOneTool,
  view = "overview",
  settingsLink,
  back,
  notices,
  meta,
  primary,
  hero,
  about,
  children,
  ...actions
}: AppPageProps) => {
  const words = useAppIntegrationWords();
  const accounts =
    app.connections ?? (app.connection === undefined ? [] : [app.connection]);
  const workflows = app.workflows ?? [];
  // Each a part of the settings view, a hairline over it.
  const tools =
    (app.tools ?? []).length === 0 && toolsNotes === undefined ? null : (
      <div {...stylex.props(styles.part)}>
        <PosturePermissions
          key={toolsOf}
          app={app}
          editable={editable}
          words={words}
          onToolsChange={onToolsChange}
          head={toolsHead}
          notes={toolsNotes}
          onBlock={onBlock}
          requiresOneTool={requiresOneTool === true}
        />
      </div>
    );
  const offer =
    offered === undefined || onOfferedChange === undefined ? null : (
      <div {...stylex.props(styles.part)}>
        <OfferSetting
          app={app.name}
          membersConnect={membersConnect === true}
          offered={offered}
          onChange={onOfferedChange}
          words={words}
        />
      </div>
    );
  const hasSettings = offer !== null || accounts.length > 0 || tools !== null;
  if (view === "settings") {
    return (
      <div data-slot="app-page" {...stylex.props(styles.page)}>
        <div {...stylex.props(styles.column)}>
          {back}
          <header {...stylex.props(styles.head)}>
            <AppMark app={app} size="lg" />
            <div {...stylex.props(styles.headWords)}>
              <h1 {...stylex.props(styles.name)}>{app.name}</h1>
              <p {...stylex.props(styles.view)}>{words.settings}</p>
            </div>
          </header>
          <div {...stylex.props(styles.settings)}>
            {offer}
            {accounts.length === 0 ? null : (
              <Accounts
                app={app}
                accounts={accounts}
                onForWhomChange={editable ? onForWhomChange : undefined}
                actions={actions}
                words={words}
                own={accountActions}
                note={accountNote}
              />
            )}
            {tools}
            {notices}
            {children}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div data-slot="app-page" {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.column)}>
        <header {...stylex.props(styles.head)}>
          <AppMark app={app} size="lg" />
          <div {...stylex.props(styles.headWords)}>
            <h1 {...stylex.props(styles.name)}>{app.name}</h1>
            {meta === undefined ? null : (
              <p {...stylex.props(styles.meta)}>{meta}</p>
            )}
          </div>
          <div {...stylex.props(styles.headActions)}>
            <HeadActions
              actions={actions}
              app={app}
              primary={primary}
              settings={hasSettings ? settingsLink : undefined}
              words={words}
            />
          </div>
        </header>
        {hero}
        {app.description === "" ? null : (
          <p {...stylex.props(styles.description)}>{app.description}</p>
        )}
        {workflows.length > 0 ? (
          <PageSection count={workflows.length} title={words.usedBy}>
            <UsedByRows app={app} words={words} />
          </PageSection>
        ) : null}
        {about}
        {notices}
      </div>
    </div>
  );
};
