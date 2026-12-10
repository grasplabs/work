import type { Opportunity } from "@grasp-os/shared/opportunities";
import type {
  ListedSkill,
  SkillProposal,
  SkillsOverview,
} from "@grasp-os/shared/skills";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Container } from "@grasp-os/ui/components/container";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Section, SectionHeader } from "@grasp-os/ui/components/section-header";
import { Text } from "@grasp-os/ui/components/text";
import {
  EyeIcon,
  CheckIcon,
  Icon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n as lingui } from "@lingui/core";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { useAskInChat } from "../chat/global-chat.tsx";
import type { CoreConnection } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import { ErrorText } from "../error-text.tsx";
import { loadFromCore, notLoadedText } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { skillOf, useStartFrom } from "./opportunity-drafts.ts";
import { ScopeTabs } from "./scope-tabs.tsx";
import {
  miniatureOf,
  parseSkillDoc,
  serializeSkillDoc,
  skillTitleOf,
} from "./skill-card/parse-skill-doc.ts";
import { SkillCard, SkillCardGrid } from "./skill-card/skill-card.tsx";
import type { SkillCardAction } from "./skill-card/skill-card.tsx";
import { SkillDocDialog } from "./skill-doc-dialog.tsx";
import type {
  Composer,
  LibrarySkill,
  Read,
  SkillDocActions,
  SkillDocView,
  TeamEntry,
} from "./skill-doc-dialog.tsx";
import { SkillRow, SkillRows } from "./skill-row.tsx";
import type { SkillRowEnd } from "./skill-row.tsx";

// Skills (GRA-1754, GRA-1844), as a library of documents, built for
// hundreds: over All, a spotlight of a few cards, each a miniature sheet of
// its skill's own instructions, for what waits for the person first (the
// shares an admin decides, what Grasp proposes from their own runs), filled
// to three with the company's and their own; under it the tabs by where a
// skill belongs (the company's, their teams', their own, and those
// proposals and shares), each a list of calm rows two to a line
// (skill-row.tsx), the first six and then a line that shows the rest; a
// search over their names and what they are for, beside New skill in the
// header. A card or a row opens its skill in a dialog over the page to read
// as a document
// (skill-doc-dialog.tsx), with what the person may do with it: their own
// to edit, share with the company or a team, or delete; a proposal to add or dismiss; a share to approve or
// decline; the company's or a team's to retire, for admins. New skill and
// Edit open a composer of fields, never YAML. From an opportunity an admin
// drafts as a skill (`opportunity`, GRA-1751), the composer opens with a
// skill for it. Core holds every rule (skill-shares.ts): the page only
// asks.

type Skills = Session["skills"];

/**
 * What `call` answers on the person's session, or why not. Outside the
 * components, as the React Compiler can't compile `try`.
 */
const callCore = async <T,>(
  core: CoreConnection,
  call: (skills: Skills) => Promise<T>
): Promise<Read<T>> => {
  try {
    const data = await core.withSession(
      async (session) => await call(session.skills)
    );
    return { state: "ready", data };
  } catch (error) {
    return { state: "refused", message: changeFailureText(error) };
  }
};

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

const styles = stylex.create({
  // A page of the brain, in the library's page column. It scrolls with the card's content, as the
  // Apps page does, so its cards pass by the chat's bar at either side; its top is the Brain's room
  // above a page (brainStyles.body), and its foot clears the chat's bar.
  page: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    paddingBlockEnd: space["24"],
  },
  // The title with its actions on its line, and the line under it close below.
  head: { display: "grid", rowGap: space["1"] },
  // The search, beside New skill at the title's end; the whole row on a phone.
  search: { width: { default: "16rem", [media.maxSm]: "100%" } },
  // The scopes on their own row, a step above the rows.
  tabs: { marginBlockEnd: space["4"] },
  unread: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
  },
});

/** A skill a composer starts with nothing of. */
const emptyComposer: Composer = {
  editing: null,
  base: undefined,
  reading: false,
  name: "",
  description: "",
  body: "",
};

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

/** A quiet count beside a tab's name, while it has any. */
const Count = ({ count }: { count: number }) =>
  count === 0 ? null : (
    <Badge size="sm" variant="secondary">
      {count}
    </Badge>
  );

/** A skill's card in the spotlight: its miniature once its text is read, and its "…" actions. */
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
  const { t } = useLingui();
  const text = textOf(entry, texts);
  const ready = text?.state === "ready" ? text.data : undefined;
  const name = nameOf(entry);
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
  } else if (entry.kind === "proposal") {
    actions = [
      opens,
      {
        label: t`Add skill`,
        icon: PlusIcon,
        disabled: busy,
        onSelect: () => {
          on.onAccept(entry.proposal);
        },
      },
      {
        label: t({ message: "Dismiss", context: "a skill proposed to you" }),
        icon: XIcon,
        disabled: busy,
        onSelect: () => {
          on.onDismiss(entry.proposal);
        },
      },
    ];
  } else if (entry.kind === "request") {
    actions = [
      opens,
      {
        label: t`Approve`,
        icon: CheckIcon,
        disabled: busy,
        onSelect: () => {
          on.onApprove(entry.request);
        },
      },
      {
        label: t`Decline`,
        icon: XIcon,
        disabled: busy,
        onSelect: () => {
          on.onDecline(entry.request);
        },
      },
    ];
  }
  return (
    <SkillCard
      actions={actions}
      description={descriptionOf(entry, ready)}
      miniature={
        ready === undefined ? undefined : miniatureOf(parseSkillDoc(ready).body)
      }
      onOpen={onOpen}
      proposed={entry.kind === "proposal" || entry.kind === "request"}
      title={skillTitleOf(name)}
      version={versionOf(entry)}
    />
  );
};

/** What a row says at its end: a tick for a skill in use, or a word for one that waits or isn't added. */
const rowEndOf = (entry: LibrarySkill, i18n: I18n): SkillRowEnd => {
  if (entry.kind === "proposal") {
    return {
      kind: "note",
      text: i18n._(msg({ message: "Proposed", context: "a skill" })),
    };
  }
  if (entry.kind === "request") {
    return { kind: "note", text: i18n._(msg`Waiting for you`) };
  }
  if (entry.kind !== "own" && entry.skill.version === null) {
    return { kind: "note", text: i18n._(msg`Not added yet`) };
  }
  if (entry.kind !== "own" && entry.skill.onItsWay === "retirement") {
    return { kind: "note", text: i18n._(msg`Retiring`) };
  }
  return { kind: "active" };
};

/** A skill's row in the library: its mark from what it requires, once its text is read. */
const LibraryRow = ({
  entry,
  texts,
  onOpen,
}: {
  entry: LibrarySkill;
  texts: Readonly<Record<string, Read<string>>>;
  onOpen: () => void;
}) => {
  const { i18n } = useLingui();
  const text = textOf(entry, texts);
  const ready = text?.state === "ready" ? text.data : undefined;
  const name = nameOf(entry);
  return (
    <SkillRow
      connections={
        ready === undefined
          ? undefined
          : parseSkillDoc(ready).requires.connections
      }
      description={descriptionOf(entry, ready)}
      end={rowEndOf(entry, i18n)}
      name={name}
      onOpen={onOpen}
      title={skillTitleOf(name)}
    />
  );
};

/** The chat a skill is tried in: the one `given`, or else Grasp's own where it is on the page. */
const useChatFor = (
  given: ((text: string) => void) | undefined
): ((text: string) => void) | undefined => {
  const own = useAskInChat();
  return given ?? own;
};

/**
 * Trying a skill in the chat: its name in the box, the person's words to
 * follow, and the chat open over the page, the dialog closed; none where
 * the chat isn't on the page.
 */
const tryInChat = (
  askInChat: ((text: string) => void) | undefined,
  i18n: I18n,
  close: () => void
): ((name: string) => void) | undefined =>
  askInChat === undefined
    ? undefined
    : (name) => {
        const title = skillTitleOf(name);
        askInChat(i18n._(msg`Use the ${title} skill: `));
        close();
      };

/** The library's tabs, with the shelves each shows: All's tabs that have none are left out. */
const tabsOf = (
  shelves: Shelves,
  admin: boolean,
  t: ReturnType<typeof useLingui>["t"]
): { value: Tab; label: string; count: number }[] => [
  { value: "all", label: t({ message: "All", context: "skills" }), count: 0 },
  {
    value: "company",
    label: t({ message: "Company", context: "skills" }),
    count: 0,
  },
  {
    value: "teams",
    label: t({ message: "Teams", context: "skills" }),
    count: 0,
  },
  { value: "mine", label: t({ message: "Mine", context: "skills" }), count: 0 },
  ...(shelves.proposed.length === 0
    ? []
    : [
        {
          value: "proposed" as const,
          label: t({ message: "Proposed", context: "skills" }),
          count: shelves.proposed.length,
        },
      ]),
  ...(admin
    ? [
        {
          value: "approvals" as const,
          label: t({ message: "Approvals", context: "skills" }),
          count: shelves.approvals.length,
        },
      ]
    : []),
];

/** How many cards the spotlight holds at most, and how many it fills to with skills in use. */
const spotlightMost = 4;
const spotlightFill = 3;

/**
 * The spotlight over the tabs: what waits for the person first (an admin's shares to decide,
 * then what Grasp proposes to them), then, while it holds fewer than three, the company's and
 * their own skills to fill it to three.
 */
const spotlightOf = (
  shelves: Shelves
): {
  entries: LibrarySkill[];
  waiting: boolean;
  featured: boolean;
} => {
  const waiting = [...shelves.approvals, ...shelves.proposed].slice(
    0,
    spotlightMost
  );
  const featured = [...shelves.company, ...shelves.mine].slice(
    0,
    Math.max(spotlightFill - waiting.length, 0)
  );
  return {
    entries: [...waiting, ...featured],
    waiting: waiting.length > 0,
    featured: featured.length > 0,
  };
};

/** The spotlight's cards, under a title that says what they are. */
const Spotlight = ({
  entries,
  waiting,
  featured,
  cardOf,
}: {
  entries: LibrarySkill[];
  waiting: boolean;
  featured: boolean;
  cardOf: (entry: LibrarySkill) => ReactNode;
}) => {
  const heading = useId();
  let title: ReactNode = <Trans>Featured</Trans>;
  if (waiting) {
    title = featured ? (
      <Trans>Needs your review, and featured</Trans>
    ) : (
      <Trans>Needs your review</Trans>
    );
  }
  return (
    <Section aria-labelledby={heading}>
      <SectionHeader headingLevel={2} id={heading} size="sm" title={title} />
      <SkillCardGrid>{entries.map(cardOf)}</SkillCardGrid>
    </Section>
  );
};

/** The library: the spotlight, its tabs, and the rows of the tab shown that the search finds. */
const Library = ({
  data,
  shelves,
  texts,
  admin,
  query,
  cardOf,
  rowOf,
  newSkill,
}: {
  data: SkillsOverview;
  shelves: Shelves;
  texts: Readonly<Record<string, Read<string>>>;
  admin: boolean;
  /** What the header's search holds. */
  query: string;
  cardOf: (entry: LibrarySkill) => ReactNode;
  rowOf: (entry: LibrarySkill) => ReactNode;
  newSkill: ReactNode;
}) => {
  const { t } = useLingui();
  const [tab, setTab] = useState<Tab>("all");
  const searched = query.trim();
  const needle = searched.toLocaleLowerCase();
  const found = (entries: LibrarySkill[]) =>
    entries.filter((entry) => matches(entry, needle, texts));
  const tabs = tabsOf(shelves, admin, t);
  // A tab that went (its last proposal added) gives way to All.
  const shown = tabs.some(({ value }) => value === tab) ? tab : "all";
  const every = [
    ...shelves.approvals,
    ...shelves.proposed,
    ...shelves.company,
    ...shelves.teams,
    ...shelves.mine,
  ];
  if (every.length === 0) {
    return (
      <Empty size="lg">
        <EmptyHeader>
          <EmptyMedia illustration="nothing" />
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
  // The spotlight stands over All while nothing is searched; its skills aren't rows too.
  const spotlight =
    shown === "all" && searched === "" ? spotlightOf(shelves) : undefined;
  const spotlit = new Set(spotlight?.entries.map(({ key }) => key));
  const listed = (
    shown === "all" ? found(every) : found(shelves[shown])
  ).filter(({ key }) => !spotlit.has(key));
  const none: Record<Exclude<Tab, "all">, string> = {
    company: t`The company has no skills of its own yet.`,
    teams:
      data.teams.length === 0 && !admin
        ? t`You aren't in a team yet.`
        : t`Your teams have no skills of their own yet.`,
    mine: t`You have no skills of your own yet.`,
    proposed: t`Nothing is proposed to you right now.`,
    approvals: t`Nobody is waiting for you to decide a share.`,
  };
  let empty: ReactElement | null = null;
  if (searched !== "") {
    empty = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia illustration="search" />
          <EmptyDescription>
            <Trans>No skill is called or described as “{searched}”</Trans>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else if (shown !== "all") {
    empty = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia illustration="nothing" />
          <EmptyDescription>{none[shown]}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <>
      {spotlight === undefined || spotlight.entries.length === 0 ? null : (
        <Spotlight
          cardOf={cardOf}
          entries={spotlight.entries}
          featured={spotlight.featured}
          waiting={spotlight.waiting}
        />
      )}
      <ScopeTabs
        label={t`Skills`}
        onChange={setTab}
        style={styles.tabs}
        tabs={tabs.map(({ value, label, count }) => ({
          value,
          label,
          extra: <Count count={count} />,
        }))}
        value={shown}
      >
        <SkillRows
          empty={empty}
          // A new tab or search starts with its first rows again.
          key={`${shown} ${searched === "" ? "" : "found"}`}
          rows={listed.map((entry) => ({
            key: entry.key,
            title: skillTitleOf(nameOf(entry)),
            row: rowOf(entry),
          }))}
          whole={searched !== ""}
        />
      </ScopeTabs>
    </>
  );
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
  /** What the search in the header holds. */
  const [query, setQuery] = useState("");
  const [overview, setOverview] = useState<Read<SkillsOverview>>({
    state: "loading",
  });
  const [proposals, setProposals] = useState<SkillProposal[]>([]);
  /** Why the page couldn't be read again, while it shows what it read before. */
  const [unread, setUnread] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  /** Each own and company skill's `SKILL.md` read so far, by `textKey`. */
  const [texts, setTexts] = useState<Record<string, Read<string>>>({});
  /** The texts asked for, so each is read once. */
  const asked = useRef(new Set<string>());
  /** What the dialog shows: a skill by its key, or the composer. Kept while it closes. */
  const [opened, setOpened] = useState<
    { kind: "read"; key: string } | { kind: "compose"; composer: Composer }
  >();
  const [open, setOpen] = useState(false);
  /** The own skill read into the composer last: only its reply fills it. */
  const lastRead = useRef<string | null>(null);

  /** Opens the dialog on `shown`, with nothing said yet of a failure. */
  const show = (
    shown:
      | { kind: "read"; key: string }
      | { kind: "compose"; composer: Composer }
  ) => {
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

  // Each own and company skill's text, read once it is listed, so its card shows its instructions.
  useEffect(() => {
    if (overview.state !== "ready") {
      return;
    }
    const wanted = [
      ...overview.data.own.map(({ name, version }) => ({
        scope: "own" as const,
        name,
        version,
      })),
      ...overview.data.company.flatMap(({ name, version }) =>
        version === null ? [] : [{ scope: "company" as const, name, version }]
      ),
    ].filter(
      ({ scope, name, version }) =>
        !asked.current.has(textKey(scope, name, version))
    );
    for (const { scope, name, version } of wanted) {
      const key = textKey(scope, name, version);
      asked.current.add(key);
      void (async () => {
        const answer = await readSkills(
          core,
          async (skills) => await skills.read(scope, name)
        );
        setTexts((current) => ({
          ...current,
          [key]:
            answer.state === "ready"
              ? { state: "ready", data: answer.data.text }
              : answer,
        }));
      })();
    }
  }, [core, overview]);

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
   * Runs `call`, then reads the page again, refused or not: a refusal may
   * follow a change (an approval decided, its add failed), and the page
   * shows where things stand with why. Busy until the page is read again,
   * so no later action's page is overwritten by this one's.
   */
  const act = <T,>(
    call: (skills: Skills) => Promise<T>,
    after?: (data: T) => void
  ) => {
    setBusy(true);
    setFailed(undefined);
    void (async () => {
      const answer = await callCore(core, call);
      if (answer.state === "refused") {
        setFailed(answer.message);
      } else if (answer.state === "ready") {
        after?.(answer.data);
      }
      const [page, proposed] = await Promise.all([
        readSkills(core, async (skills) => await skills.overview()),
        readSkills(core, async (skills) => await skills.proposals()),
      ]);
      if (proposed.state === "ready") {
        setProposals(proposed.data);
      }
      showPage(page);
      setBusy(false);
    })();
  };

  /** Reads the page again, after a read that failed. */
  const readAgain = () => {
    setBusy(true);
    void (async () => {
      showPage(
        await readSkills(core, async (skills) => await skills.overview())
      );
      setBusy(false);
    })();
  };

  const data = overview.state === "ready" ? overview.data : undefined;
  const admin = data?.requests !== null && data?.requests !== undefined;

  const on: SkillDocActions = {
    onEdit: (name) => {
      const skill = data?.own.find((each) => each.name === name);
      const read =
        skill === undefined
          ? undefined
          : texts[textKey("own", name, skill.version)];
      if (read?.state === "ready") {
        show({ kind: "compose", composer: composerOf(read.data, name) });
        return;
      }
      lastRead.current = name;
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
        if (lastRead.current !== name) {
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
      const text = serializeSkillDoc(composer, composer.base);
      act(
        async (skills) => await skills.save(text),
        (saved: ListedSkill) => {
          // Saved: the skill opens to read, as it now is.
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
    return (
      <Container size="lg">
        <Unread busy={busy} onRetry={readAgain} reason={overview.message} />
      </Container>
    );
  }

  const shelves = shelvesOf(data, proposals);
  const every = [
    ...shelves.proposed,
    ...shelves.approvals,
    ...shelves.company,
    ...shelves.teams,
    ...shelves.mine,
  ];
  const reading = opened?.kind === "read" ? opened.key : undefined;
  const entry = every.find((each) => each.key === reading);
  let view: SkillDocView = null;
  if (opened?.kind === "compose") {
    view = { mode: "compose", composer: opened.composer };
  } else if (entry !== undefined) {
    view = { mode: "read", entry, text: textOf(entry, texts) };
  }

  const cardOf = (shownEntry: LibrarySkill) => (
    <LibraryCard
      busy={busy}
      entry={shownEntry}
      key={shownEntry.key}
      on={on}
      onOpen={() => {
        show({ kind: "read", key: shownEntry.key });
      }}
      texts={texts}
    />
  );

  const rowOf = (shownEntry: LibrarySkill) => (
    <LibraryRow
      entry={shownEntry}
      key={shownEntry.key}
      onOpen={() => {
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
      <Trans>New skill</Trans>
    </Button>
  );

  const search = (
    <InputGroup style={styles.search}>
      <InputGroupAddon>
        <Icon icon={SearchIcon} />
      </InputGroupAddon>
      <InputGroupInput
        aria-label={t`Search skills`}
        onValueChange={(value: string) => {
          setQuery(value);
        }}
        placeholder={t`Search skills`}
        value={query}
      />
    </InputGroup>
  );

  return (
    // A page of the brain, in the library's page column.
    <>
      <Container size="lg">
        <div {...stylex.props(styles.page)}>
          <div {...stylex.props(styles.head)}>
            {/* The actions on the title's line, the line under the title below them both. */}
            <PageHeader
              actions={
                data === undefined ? (
                  newSkill
                ) : (
                  <>
                    {search}
                    {newSkill}
                  </>
                )
              }
              title={<Trans context="the Brain's skills page">Skills</Trans>}
            />
            <Text color="muted">
              <Trans>
                Extend Grasp with company playbooks and tool-specific skills
              </Trans>
            </Text>
          </div>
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
              rowOf={rowOf}
              shelves={shelves}
              texts={texts}
            />
          )}
        </div>
      </Container>
      <SkillDocDialog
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
