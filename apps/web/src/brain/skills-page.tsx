import type { Opportunity } from "@grasp-os/shared/opportunities";
import type {
  ListedSkill,
  SkillProposal,
  SkillsOverview,
} from "@grasp-os/shared/skills";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  EyeIcon,
  Icon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n as lingui } from "@lingui/core";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { EmptyOrb } from "../agents/orb/empty-orb.tsx";
import { useAskInChat } from "../chat/global-chat.tsx";
import type { CoreConnection } from "../core-connection.ts";
import { ErrorText } from "../error-text.tsx";
import { codeText } from "../error-words.ts";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { loadFromCore, notLoadedText } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { callSkills, composedText, emptyComposer } from "./compose-skill.ts";
import type { Skills } from "./compose-skill.ts";
import { skillOf, useStartFrom } from "./opportunity-drafts.ts";
import { SkillsHead } from "./shelf-head.tsx";
import {
  miniatureOf,
  parseSkillDoc,
  skillTitleOf,
} from "./skill-card/parse-skill-doc.ts";
import { SkillCard, SkillCardGrid } from "./skill-card/skill-card.tsx";
import type { SkillCardAction } from "./skill-card/skill-card.tsx";
import {
  SkillDocDialog,
  SharesOf,
  InUseLine,
  teamName,
} from "./skill-doc-dialog.tsx";
import type {
  Composer,
  LibrarySkill,
  Read,
  SkillDocActions,
  SkillDocView,
  TeamEntry,
} from "./skill-doc-dialog.tsx";
import { SkillUpdateTest } from "./skill-update-test.tsx";

// Skills (GRA-1754, GRA-1844), as a library of documents, built for dozens:
// tabs by where a skill belongs (the company's, their teams', their own,
// and the proposals and shares that wait), each a grid of cards up to four
// to a row, every skill a miniature sheet of its own instructions
// (skill-card/), what waits for the person first; a draft stands on the
// warm draft ground with its state as a pill, a skill in use on an
// Evergreen one; a search over their names and what they are for at the
// pills' end (under them on a phone), with New skill in the header. A card opens its skill in a dialog over the page
// to read as a document (skill-doc-dialog.tsx), with what the person may do
// with it: their own to edit, share with the company or a team, or delete;
// a proposal to add or dismiss; a share to approve or decline; the
// company's or a team's to retire, for admins. New skill and Edit open a
// composer with fields and an option to edit SKILL.md directly. From an opportunity an admin drafts as a
// skill (`opportunity`, GRA-1751), the composer opens with a skill for it.
// Core holds every rule (skill-shares.ts): the page only asks.

/**
 * What `read` answers on the person's session, or why not, as every read
 * from core is (`loadFromCore`): within its deadline, and out of reach or
 * not found said in the person's language, with the reference to quote.
 */
const readSkills = async <T,>(
  core: CoreConnection,
  read: (skills: Skills) => Promise<T>
): Promise<Read<T>> => {
  const loaded = await loadFromCore(
    core,
    async (session) => await read(session.skills)
  );
  return loaded.state === "ready"
    ? loaded
    : { state: "refused", message: notLoadedText(loaded, lingui) ?? "" };
};

// Matches PillTabs' own breakpoint so the search spans the column whenever the bar stacks.
const BAR_NARROW = "@container (width < 40rem)";

const styles = stylex.create({
  // A page of the brain, full width inside the Brain body. It scrolls with the card's content, as the
  // Apps page does, so its cards pass by the chat's bar at either side; its top is the Brain's room
  // above a page (brainStyles.body), and its foot clears the chat's bar.
  page: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    paddingBlockEnd: space["24"],
  },
  // The search at the pills' end; the whole row under them when the bar stacks on a phone.
  search: {
    width: { default: "16rem", [BAR_NARROW]: "100%" },
    flexShrink: 0,
  },
  history: { marginBlockStart: space["6"] },
  // The scopes and search on one row (stacked on a phone), a step above the cards.
  tabs: { marginBlockEnd: space["4"] },
  unread: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
  },
});

/** The composer's fields from the `SKILL.md` `text`, for the own skill `editing` or a new one. */
const composerOf = (text: string, editing: string | null): Composer => {
  const doc = parseSkillDoc(text);
  return {
    editing,
    base: text,
    reading: false,
    name: editing ?? doc.name,
    description: doc.description,
    body: doc.body,
  };
};

/** A team's skill's key: its team and its name. */
const keyOf = (team: { id: string }, name: string) => `${team.id} ${name}`;

/**
 * The person's teams' skills and, for an admin, every team's skill in
 * use, once each: an admin in a team sees its skill once, with what its
 * members' list says of it and where core's decisions have it.
 */
const teamEntriesOf = (data: SkillsOverview): TeamEntry[] => {
  const listed = new Map(
    data.team.map((skill) => [keyOf(skill.team, skill.name), skill])
  );
  const decided = new Map(
    (data.teamSkills ?? []).map((skill) => [
      keyOf(skill.team, skill.name),
      skill,
    ])
  );
  const keys = [...new Set([...listed.keys(), ...decided.keys()])];
  return keys.flatMap((key): TeamEntry[] => {
    const member = listed.get(key);
    const admin = decided.get(key);
    const skill = member ?? admin;
    if (skill === undefined) {
      return [];
    }
    return [
      {
        team: member?.team ?? admin?.team ?? skill.team,
        name: skill.name,
        description: member?.description ?? null,
        version:
          admin === undefined ? (member?.version ?? null) : admin.version,
        onItsWay: admin?.onItsWay ?? null,
        decided: admin !== undefined,
      },
    ];
  });
};

/** Every skill the library shows, by its shelf. */
interface Shelves {
  proposed: LibrarySkill[];
  approvals: LibrarySkill[];
  company: LibrarySkill[];
  teams: LibrarySkill[];
  mine: LibrarySkill[];
}

const shelvesOf = (
  data: SkillsOverview | undefined,
  proposals: readonly SkillProposal[]
): Shelves => ({
  proposed: proposals.map((proposal) => ({
    kind: "proposal",
    key: `proposal:${proposal.key}`,
    proposal,
    taken: (data?.own ?? []).some(({ name }) => name === proposal.name),
  })),
  approvals: (data?.requests ?? []).map((request) => ({
    kind: "request",
    key: `request:${request.id}`,
    request,
  })),
  company: (data?.company ?? []).map((skill) => ({
    kind: "company",
    key: `company:${skill.name}`,
    skill,
  })),
  teams: (data === undefined ? [] : teamEntriesOf(data)).map((skill) => ({
    kind: "team",
    key: `team:${skill.team.id}:${skill.name}`,
    skill,
  })),
  mine: (data?.own ?? []).map((skill) => ({
    kind: "own",
    key: `own:${skill.name}`,
    skill,
  })),
});

/** A skill's name, whatever it is. */
const nameOf = (entry: LibrarySkill): string => {
  if (entry.kind === "proposal") {
    return entry.proposal.name;
  }
  return entry.kind === "request" ? entry.request.name : entry.skill.name;
};

/** Where the text of an own or a company skill is kept once read: by its version, so a new one is read again. */
const textKey = (scope: "own" | "company", name: string, version: number) =>
  `${scope}:${name}@${version}`;

/** A skill's `SKILL.md` as the page has it: read, being read, or not to be read here (a team's). */
const textOf = (
  entry: LibrarySkill,
  texts: Readonly<Record<string, Read<string>>>
): Read<string> | undefined => {
  if (entry.kind === "proposal") {
    return { state: "ready", data: entry.proposal.text };
  }
  if (entry.kind === "request") {
    return { state: "ready", data: entry.request.text };
  }
  if (entry.kind === "own") {
    return (
      texts[textKey("own", entry.skill.name, entry.skill.version)] ?? {
        state: "loading",
      }
    );
  }
  if (entry.kind === "company") {
    return entry.skill.version === null
      ? undefined
      : (texts[textKey("company", entry.skill.name, entry.skill.version)] ?? {
          state: "loading",
        });
  }
  return undefined;
};

/** What the dialog is opened on: a skill by its key, the composer, or a proposal's test. */
type Opened =
  | { kind: "read"; key: string }
  | { kind: "compose"; composer: Composer }
  | { kind: "test"; proposal: SkillProposal };

/** What the dialog shows for `opened`: the skill `entry` it names, the composer, or `test` of its proposal. */
const viewOf = (
  opened: Opened | undefined,
  entry: LibrarySkill | undefined,
  texts: Readonly<Record<string, Read<string>>>,
  test: (proposal: SkillProposal) => ReactNode
): SkillDocView => {
  if (opened?.kind === "compose") {
    return { mode: "compose", composer: opened.composer };
  }
  if (opened?.kind === "test") {
    return { mode: "test", test: test(opened.proposal) };
  }
  return entry === undefined
    ? null
    : { mode: "read", entry, text: textOf(entry, texts) };
};

/** When to use a skill, as the library lists it or, for a share, as its text says. */
const descriptionOf = (entry: LibrarySkill, text: string | undefined) => {
  if (entry.kind === "proposal") {
    return entry.proposal.description;
  }
  if (entry.kind === "request") {
    return text === undefined ? null : parseSkillDoc(text).description;
  }
  return entry.skill.description;
};

/** The version a skill's card counts its earlier sheets by; none for a draft. */
const versionOf = (entry: LibrarySkill): number | null =>
  entry.kind === "proposal" || entry.kind === "request"
    ? null
    : entry.skill.version;

/** Whether `entry` is called or described with `needle`. */
const matches = (
  entry: LibrarySkill,
  needle: string,
  texts: Readonly<Record<string, Read<string>>>
): boolean => {
  if (needle === "") {
    return true;
  }
  const text = textOf(entry, texts);
  const description =
    descriptionOf(entry, text?.state === "ready" ? text.data : undefined) ?? "";
  const name = nameOf(entry);
  return `${name}\n${skillTitleOf(name)}\n${description}`
    .toLocaleLowerCase()
    .includes(needle);
};

/** The library's tabs, in order. */
type Tab = "all" | "company" | "teams" | "mine" | "proposed" | "approvals";

/**
 * Why the page couldn't be read, with a way to read it again: in place of
 * the page when it never loaded, or above what it showed last.
 */
const Unread = ({
  reason,
  busy,
  onRetry,
}: {
  /** Undefined while the page reads as it should: nothing is shown. */
  reason: string | undefined;
  busy: boolean;
  onRetry: () => void;
}) => {
  const { t } = useLingui();
  return reason === undefined ? null : (
    <div {...stylex.props(styles.unread)}>
      <ErrorText>{reason}</ErrorText>
      <Button
        disabled={busy}
        onClick={onRetry}
        size="sm"
        type="button"
        variant="outline"
      >
        {t`Try again`}
      </Button>
    </div>
  );
};

/** A skill's state as a small pill. */
const pill = (text: string, variant: "warning" | "secondary") => (
  <Badge size="sm" variant={variant}>
    {text}
  </Badge>
);

/**
 * Where a skill stands, as its card shows it: a draft (proposed, a share
 * waiting for the admin, or decided but not added yet) on the warm ground
 * with its state as a warning pill; a skill retiring with a quiet one; a
 * skill in use with none, its sheet's version saying it is live.
 */
const standingOf = (
  entry: LibrarySkill,
  i18n: I18n
): { draft: boolean; status: ReactNode } => {
  if (entry.kind === "proposal") {
    return {
      draft: true,
      status: pill(
        i18n._(msg({ message: "Proposed", context: "a skill" })),
        "warning"
      ),
    };
  }
  if (entry.kind === "request") {
    return {
      draft: true,
      status: pill(
        i18n._(msg({ message: "Pending", context: "a skill's share" })),
        "warning"
      ),
    };
  }
  if (entry.kind !== "own" && entry.skill.version === null) {
    return { draft: true, status: pill(i18n._(msg`Not added yet`), "warning") };
  }
  if (entry.kind !== "own" && entry.skill.onItsWay === "retirement") {
    return { draft: false, status: pill(i18n._(msg`Retiring`), "secondary") };
  }
  return { draft: false, status: undefined };
};

/** A skill's card in the library: its miniature once its text is read, and its "…" actions. */
const LibraryCard = ({
  entry,
  texts,
  busy,
  on,
  onOpen,
}: {
  entry: LibrarySkill;
  texts: Readonly<Record<string, Read<string>>>;
  busy: boolean;
  on: SkillDocActions;
  onOpen: () => void;
}) => {
  const { i18n, t } = useLingui();
  const text = textOf(entry, texts);
  const ready = text?.state === "ready" ? text.data : undefined;
  const name = nameOf(entry);
  const { draft, status } = standingOf(entry, i18n);
  const opens: SkillCardAction = {
    label: t({ message: "Open", context: "a skill" }),
    icon: EyeIcon,
    onSelect: onOpen,
  };
  let actions: SkillCardAction[] = [opens];
  if (entry.kind === "own") {
    actions = [
      opens,
      {
        label: t`Edit`,
        icon: PencilIcon,
        disabled: busy,
        onSelect: () => {
          on.onEdit(name);
        },
      },
    ];
  }
  return (
    <SkillCard
      actions={actions}
      detail={
        entry.kind === "team" ? (
          <InUseLine team={teamName(entry.skill.team)} inUse={entry.skill} />
        ) : undefined
      }
      description={descriptionOf(entry, ready)}
      draft={draft}
      miniature={
        ready === undefined ? undefined : miniatureOf(parseSkillDoc(ready).body)
      }
      onOpen={onOpen}
      seed={entry.key}
      status={status}
      title={skillTitleOf(name)}
      version={versionOf(entry)}
    />
  );
};

/** The chat a skill is tried in: the one `given`, or else Grasp's own where it is on the page. */
const useChatFor = (
  given: ((text: string) => void) | undefined
): ((text: string, label: string) => void) | undefined => {
  const own = useAskInChat();
  return given ?? own;
};

/**
 * Trying a skill in the chat: its name in the box, the person's words to
 * follow, and the chat open over the page, the dialog closed; none where
 * the chat isn't on the page.
 */
const tryInChat = (
  askInChat: ((text: string, label: string) => void) | undefined,
  i18n: I18n,
  close: () => void
): ((name: string) => void) | undefined =>
  askInChat === undefined
    ? undefined
    : (name) => {
        const title = skillTitleOf(name);
        askInChat(i18n._(msg`Use the ${title} skill: `), title);
        close();
      };

/** The library's tabs, with the shelves each shows: All's tabs that have none are left out. */
const tabsOf = (
  shelves: Shelves,
  admin: boolean,
  i18n: I18n
): { value: Tab; label: string; count: number }[] => [
  {
    value: "all",
    label: i18n._(msg({ message: "All", context: "skills" })),
    count: 0,
  },
  {
    value: "company",
    label: i18n._(msg({ message: "Company", context: "skills" })),
    count: 0,
  },
  {
    value: "teams",
    label: i18n._(msg({ message: "Teams", context: "skills" })),
    count: 0,
  },
  {
    value: "mine",
    label: i18n._(msg({ message: "Mine", context: "skills" })),
    count: 0,
  },
  ...(shelves.proposed.length === 0
    ? []
    : [
        {
          value: "proposed" as const,
          label: i18n._(msg({ message: "Proposed", context: "skills" })),
          count: shelves.proposed.length,
        },
      ]),
  ...(admin
    ? [
        {
          value: "approvals" as const,
          label: i18n._(msg({ message: "Approvals", context: "skills" })),
          count: shelves.approvals.length,
        },
      ]
    : []),
];

/** The library: its tabs, and the cards of the tab shown that the search finds. */
const Library = ({
  data,
  shelves,
  texts,
  admin,
  query,
  search,
  cardOf,
  newSkill,
}: {
  data: SkillsOverview;
  shelves: Shelves;
  texts: Readonly<Record<string, Read<string>>>;
  admin: boolean;
  /** What the search at the pills' end holds. */
  query: string;
  /** The search field at the end of the pills' row. */
  search: ReactNode;
  cardOf: (entry: LibrarySkill) => ReactNode;
  newSkill: ReactNode;
}) => {
  const { i18n, t } = useLingui();
  const [tab, setTab] = useState<Tab>("all");
  const searched = query.trim();
  const needle = searched.toLocaleLowerCase();
  const found = (entries: LibrarySkill[]) =>
    entries.filter((entry) => matches(entry, needle, texts));
  const tabs = tabsOf(shelves, admin, i18n);
  // A tab that went (its last proposal added) gives way to All.
  const shown = tabs.some(({ value }) => value === tab) ? tab : "all";
  const every = [
    ...shelves.approvals,
    ...shelves.proposed,
    ...shelves.company,
    ...shelves.teams,
    ...shelves.mine,
  ];
  if (every.length === 0 && data.shares.length === 0) {
    return (
      <Empty size="lg">
        <EmptyHeader>
          <EmptyOrb mood="nothing" />
          <EmptyTitle>{t`No skills yet`}</EmptyTitle>
          <EmptyDescription>
            <Trans>
              Write down how something is done here, and Grasp follows it.
            </Trans>
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>{newSkill}</EmptyContent>
      </Empty>
    );
  }
  const listed = shown === "all" ? found(every) : found(shelves[shown]);
  const noMemberSkills =
    data.teams.length === 0
      ? t`You aren't in a team yet.`
      : t`Your teams have no skills of their own yet.`;
  const none: Record<Exclude<Tab, "all">, string> = {
    company: t`The company has no skills of its own yet.`,
    teams: admin ? t`No team has a skill of its own yet.` : noMemberSkills,
    mine: t`You have no skills of your own yet.`,
    proposed: t`Nothing is proposed to you right now.`,
    approvals: t`Nobody is waiting for you to decide a share.`,
  };
  let empty: ReactElement = (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{t`No skills yet`}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
  if (searched !== "") {
    empty = (
      <Empty>
        <EmptyHeader>
          <EmptyOrb mood="search" />
          <EmptyDescription>
            <Trans>No skill is called or described as “{searched}”.</Trans>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else if (shown !== "all") {
    empty = (
      <Empty>
        <EmptyHeader>
          <EmptyOrb mood="nothing" />
          <EmptyDescription>{none[shown]}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <PillTabs
      label={t`Skills`}
      onChange={setTab}
      style={styles.tabs}
      tabs={tabs.map(({ value, label, count }) => ({
        value,
        label,
        ...(count > 0 ? { count } : {}),
      }))}
      trailing={search}
      value={shown}
    >
      <SkillCardGrid empty={empty}>{listed.map(cardOf)}</SkillCardGrid>
      {shown === "mine" ? (
        <SharesOf shares={data.shares} style={styles.history} />
      ) : null}
    </PillTabs>
  );
};

/**
 * Opening a skill reads only its version. A failed read can be requested
 * again. Core reads the skill as it is now: a text of another version
 * than the page lists is kept as that version's, never shown or shared
 * as the listed one's, which says it changed, and `onStale` reads the
 * page again.
 */
const useInstructions = (
  entry: LibrarySkill | undefined,
  onStale: () => void
) => {
  const core = useCore();
  /** Each own and company skill's `SKILL.md` read so far, by `textKey`. */
  const [texts, setTexts] = useState<Record<string, Read<string>>>({});
  const scope =
    entry?.kind === "own" || entry?.kind === "company" ? entry.kind : undefined;
  const name = entry && nameOf(entry);
  const version = entry && versionOf(entry);
  const key =
    scope !== undefined &&
    name !== undefined &&
    version !== null &&
    version !== undefined
      ? textKey(scope, name, version)
      : undefined;
  const state = key === undefined ? undefined : texts[key]?.state;
  const stale = useEffectEvent(onStale);
  useEffect(() => {
    let left = false;
    const read = async () => {
      if (
        key === undefined ||
        name === undefined ||
        scope === undefined ||
        typeof version !== "number" ||
        state === "ready" ||
        state === "refused"
      ) {
        return;
      }

      const answer = await readSkills(
        core,
        async (skills) => await skills.read(scope, name)
      );
      if (left) {
        return;
      }
      if (answer.state !== "ready") {
        setTexts((current) => ({ ...current, [key]: answer }));
        return;
      }
      const answered = answer.data.version;
      setTexts((current) => ({
        ...current,
        ...(answered === version
          ? {}
          : {
              [key]: {
                state: "refused",
                message: codeText("skills.changed", ""),
              },
            }),
        [textKey(scope, name, answered)]: {
          state: "ready",
          data: answer.data.text,
        },
      }));
      if (answered !== version) {
        stale();
      }
    };
    void read();
    return () => {
      left = true;
    };
  }, [core, key, name, scope, state, version]);
  const retry = (skill: LibrarySkill) => {
    if (
      (skill.kind === "own" || skill.kind === "company") &&
      skill.skill.version !== null
    ) {
      const id = textKey(skill.kind, skill.skill.name, skill.skill.version);
      if (texts[id]?.state === "refused") {
        setTexts((current) => ({ ...current, [id]: { state: "loading" } }));
      }
    }
  };
  return { texts, retry };
};

/** The skills page: the library of every skill the person may read, and the dialog a skill opens in. */
export const SkillsPage = ({
  opportunity,
  onTryInChat,
}: {
  /** The opportunity whose skill the composer starts with, once read. */
  opportunity?: Promise<Loaded<Opportunity | undefined>> | undefined;
  /**
   * Starts a question in the chat with `text`, in place of Grasp's chat
   * (useAskInChat): for a page outside the chat's provider, as a test's.
   */
  onTryInChat?: ((text: string) => void) | undefined;
}) => {
  const core = useCore();
  const { i18n, t } = useLingui();
  const askInChat = useChatFor(onTryInChat);
  /** What the search at the pills' end holds. */
  const [query, setQuery] = useState("");
  const [overview, setOverview] = useState<Read<SkillsOverview>>({
    state: "loading",
  });
  const [proposals, setProposals] = useState<SkillProposal[]>([]);
  /** Why the page couldn't be read again, while it shows what it read before. */
  const [unread, setUnread] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const searchField = useRef<HTMLInputElement>(null);
  const deleting = useRef(false);
  /** What the dialog shows: a skill by its key, the composer, or a proposal's test. Kept while it closes. */
  const [opened, setOpened] = useState<Opened>();
  const [open, setOpen] = useState(false);
  /** The own skill read into the composer last: only its reply fills it. */
  const lastRead = useRef<symbol | null>(null);
  /** The page's read asked for last: only its reply is shown (`readPage`). */
  const lastPage = useRef<symbol | null>(null);

  /** Opens the dialog on `shown`, with nothing said yet of a failure. */
  const show = (
    shown:
      | { kind: "read"; key: string }
      | { kind: "compose"; composer: Composer }
  ) => {
    deleting.current = false;
    setOpened(shown);
    setFailed(undefined);
    setOpen(true);
  };

  // The opportunity's skill, once read, opens in the composer.
  useStartFrom(opportunity, (read) => {
    show({ kind: "compose", composer: composerOf(skillOf(read, i18n), null) });
  });

  useEffect(() => {
    let left = false;
    const read = async (): Promise<void> => {
      const [answer, proposed] = await Promise.all([
        readSkills(core, async (skills) => await skills.overview()),
        readSkills(core, async (skills) => await skills.proposals()),
      ]);
      if (!left) {
        // Unless an action read the page meanwhile, which is newer.
        setOverview((current) =>
          current.state === "loading" ? answer : current
        );
        // The proposals are the person's alone: the rest of the page doesn't depend on them.
        if (proposed.state === "ready") {
          setProposals(proposed.data);
        }
      }
    };
    void read();
    return () => {
      left = true;
    };
  }, [core]);

  const data = overview.state === "ready" ? overview.data : undefined;
  const shelves = shelvesOf(data, proposals);
  const reading = opened?.kind === "read" ? opened.key : undefined;
  const entry = [
    ...shelves.proposed,
    ...shelves.approvals,
    ...shelves.company,
    ...shelves.teams,
    ...shelves.mine,
  ].find((each) => each.key === reading);

  /**
   * Shows `page`, or, when it couldn't be read, keeps what the page showed
   * and says why, with Try again.
   */
  const showPage = (page: Read<SkillsOverview>) => {
    setOverview((current) =>
      page.state === "refused" && current.state === "ready" ? current : page
    );
    setUnread(page.state === "refused" ? page.message : undefined);
  };

  /**
   * Reads the page and the proposals again. Only the read asked for last
   * is shown: one that answers after a newer one (an apply's, then a
   * restore's) is older than what the page shows.
   */
  const readPage = async () => {
    const asked = Symbol("page");
    lastPage.current = asked;
    const [page, proposed] = await Promise.all([
      readSkills(core, async (skills) => await skills.overview()),
      readSkills(core, async (skills) => await skills.proposals()),
    ]);
    if (lastPage.current !== asked) {
      return;
    }
    if (proposed.state === "ready") {
      setProposals(proposed.data);
    }
    showPage(page);
  };

  const { texts, retry } = useInstructions(open ? entry : undefined, () => {
    void readPage();
  });

  /**
   * Busy while `work` runs, closed dialog or not: every action of the
   * page and its dialog waits for it, so none starts from what it is
   * about to change, and none is asked twice.
   */
  const hold = (work: () => Promise<void>) => {
    setBusy(true);
    void (async () => {
      await work();
      setBusy(false);
    })();
  };

  /**
   * Runs `call`, then reads the page again, refused or not: a refusal may
   * follow a change (an approval decided, its add failed), and the page
   * shows where things stand with why. Busy until the page is read again,
   * so no later action's page is overwritten by this one's.
   */
  const act = <T,>(
    call: (skills: Skills) => Promise<T>,
    after?: (data: T) => void
  ) => {
    setFailed(undefined);
    hold(async () => {
      const answer = await callSkills(core, call);
      if (answer.state === "refused") {
        setFailed(answer.message);
      } else if (answer.state === "ready") {
        after?.(answer.data);
      }
      await readPage();
    });
  };

  /**
   * A skill of theirs as a write answered it, kept on the page even if
   * reading it again fails: never an older version for Edit or Share.
   */
  const keepOwn = (written: ListedSkill) => {
    setOverview((current) => {
      if (current.state !== "ready") {
        return current;
      }
      const own = [
        written,
        ...current.data.own.filter((each) => each.name !== written.name),
      ];
      return { state: "ready", data: { ...current.data, own } };
    });
  };

  /** Reads the page again, after a read that failed. */
  const readAgain = () => {
    hold(readPage);
  };

  const admin = Array.isArray(data?.requests);

  const on: SkillDocActions = {
    onRetry: () => {
      if (entry !== undefined) {
        retry(entry);
      }
    },
    onEdit: (name) => {
      const skill = data?.own.find((each) => each.name === name);
      // Always read as it is now, never from a text kept: the page may list
      // an older version (another tab saved, or a write's answer was lost),
      // and a save from it would write over the newer one.
      const pending = Symbol(name);
      lastRead.current = pending;
      show({
        kind: "compose",
        composer: {
          ...emptyComposer,
          editing: name,
          reading: true,
          name,
          description: skill?.description ?? "",
        },
      });
      void (async () => {
        const answer = await readSkills(
          core,
          async (skills) => await skills.read("own", name)
        );
        // Only the read asked for last fills the composer, and only while it waits for it.
        if (lastRead.current !== pending) {
          return;
        }
        lastRead.current = null;
        if (answer.state === "ready") {
          setOpened((current) =>
            current?.kind === "compose" &&
            current.composer.editing === name &&
            current.composer.reading
              ? {
                  kind: "compose",
                  composer: composerOf(answer.data.text, name),
                }
              : current
          );
          // It changed since the page was read: list it as it is.
          if (answer.data.version !== skill?.version) {
            void readPage();
          }
        } else if (answer.state === "refused") {
          setFailed(answer.message);
        }
      })();
    },
    onShare: (skill, audience) => {
      act(
        async (skills) =>
          await skills.share(skill.name, skill.version, audience)
      );
    },
    onRemove: (name) => {
      act(
        async (skills) => {
          await skills.remove(name);
        },
        () => {
          deleting.current = true;
          setOpen(false);
        }
      );
    },
    onRetire: (name, audience) => {
      act(async (skills) => {
        await skills.retire(name, audience);
      });
    },
    onAccept: (proposal) => {
      act(
        async (skills) => await skills.acceptProposal(proposal.key),
        (added: ListedSkill) => {
          setOpened({ kind: "read", key: `own:${added.name}` });
        }
      );
    },
    onDismiss: (proposal) => {
      act(
        async (skills) => {
          await skills.dismissProposal(proposal.key);
        },
        () => {
          setOpen(false);
        }
      );
    },
    onTestUpdate: (proposal) => {
      setFailed(undefined);
      setOpened({ kind: "test", proposal });
    },
    onRestore: (skill) => {
      act(
        async (skills) =>
          await skills.restore(skill.name, skill.version - 1, skill.version),
        keepOwn
      );
    },
    onApprove: (request) => {
      act(async (skills) => await skills.approve(request.id));
    },
    onDecline: (request) => {
      act(async (skills) => await skills.decline(request.id));
    },
    onCompose: (composer) => {
      setOpened({ kind: "compose", composer });
    },
    onSave: (composer) => {
      const text = composedText(composer);
      act(
        async (skills) => await skills.save(text),
        (saved: ListedSkill) => {
          // The save result keeps the reader open even if the overview refresh fails.
          keepOwn(saved);
          setOpened({ kind: "read", key: `own:${saved.name}` });
        }
      );
    },
    onClose: () => {
      lastRead.current = null;
      setOpen(false);
    },
    onTryInChat: tryInChat(askInChat, i18n, () => {
      setOpen(false);
    }),
  };

  if (overview.state === "refused") {
    return <Unread busy={busy} onRetry={readAgain} reason={overview.message} />;
  }

  const view = viewOf(opened, entry, texts, (proposal) => (
    <SkillUpdateTest
      busy={busy}
      key={proposal.key}
      onBack={() => {
        setOpened({ kind: "read", key: `proposal:${proposal.key}` });
      }}
      onChanged={async (written) => {
        // An applied update settled the proposal; a restore follows one.
        if (written !== undefined) {
          keepOwn(written);
          setProposals((current) =>
            current.filter(({ key }) => key !== proposal.key)
          );
        }
        await readPage();
      }}
      onPending={hold}
      own={data?.own ?? []}
      proposal={proposal}
    />
  ));

  const cardOf = (shownEntry: LibrarySkill) => (
    <LibraryCard
      busy={busy}
      entry={shownEntry}
      key={shownEntry.key}
      on={on}
      onOpen={() => {
        retry(shownEntry);
        show({ kind: "read", key: shownEntry.key });
      }}
      texts={texts}
    />
  );

  const newSkill = (
    <Button
      onClick={() => {
        show({ kind: "compose", composer: emptyComposer });
      }}
      type="button"
      variant="default"
    >
      <Icon icon={PlusIcon} />
      {t`New skill`}
    </Button>
  );

  const search = (
    <InputGroup style={styles.search}>
      <InputGroupAddon>
        <Icon icon={SearchIcon} />
      </InputGroupAddon>
      <InputGroupInput
        ref={searchField}
        aria-label={t`Search skills`}
        onValueChange={(value: string) => {
          setQuery(value);
        }}
        placeholder={t`Search skills`}
        type="search"
        value={query}
      />
    </InputGroup>
  );

  return (
    // A page of the brain, full width inside the Brain body.
    <>
      <div {...stylex.props(styles.page)}>
        <SkillsHead actions={newSkill} />
        {failed === undefined || (open && view !== null) ? null : (
          <ErrorText>{failed}</ErrorText>
        )}
        <Unread busy={busy} onRetry={readAgain} reason={unread} />
        {data === undefined ? null : (
          <Library
            admin={admin}
            cardOf={cardOf}
            data={data}
            newSkill={newSkill}
            query={query}
            search={search}
            shelves={shelves}
            texts={texts}
          />
        )}
      </div>

      <SkillDocDialog
        finalFocus={() => (deleting.current ? searchField.current : undefined)}
        admin={admin}
        busy={busy}
        failed={failed}
        on={on}
        open={open}
        shares={data?.shares ?? []}
        teams={data?.teams ?? []}
        view={view}
      />
    </>
  );
};
