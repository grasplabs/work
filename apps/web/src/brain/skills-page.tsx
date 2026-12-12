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
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Text } from "@grasp-os/ui/components/text";
import {
  EyeIcon,
  CheckIcon,
  FilePenIcon,
  Icon,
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
import { useEffect, useRef, useState } from "react";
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
import { SkillArtifact } from "./skill-artifact.tsx";
import type {
  Composer,
  LibrarySkill,
  Read,
  SkillActions,
  SkillView,
  TeamEntry,
} from "./skill-artifact.tsx";
import {
  miniatureOf,
  parseSkillDoc,
  serializeSkillDoc,
  skillTitleOf,
} from "./skill-card/parse-skill-doc.ts";
import { SkillCard, SkillCardGrid } from "./skill-card/skill-card.tsx";
import type { SkillCardAction } from "./skill-card/skill-card.tsx";

// Skills (GRA-1754, GRA-1844), as a library of documents, built for dozens:
// tabs by where a skill belongs (the company's, their teams', their own,
// and the proposals and shares that wait), each a grid of cards up to four
// to a row, every skill a miniature sheet of its own instructions
// (skill-card/), what waits for the person first; a draft stands on the
// warm draft ground with its state as a pill, a skill in use on an
// Evergreen one; a search over their names and what they are for, beside
// New skill in the header. A card opens its skill as the whole page, in
// the Artifact workspace (skill-artifact.tsx), to read as a document, with
// what the person may do with it: their own to edit, share with the
// company or a team, or delete; a proposal to add or dismiss; a share to
// approve or decline; the company's or a team's to retire, for admins. New
// skill and Edit write it as fields, never YAML. The address says what is
// open (`opened`), so a link opens it and Back closes it onto the library
// as it was left, its tab and search kept. From an opportunity an admin
// drafts as a skill (GRA-1751), the editor opens with a skill for it.
// Core holds every rule (skill-shares.ts): the page only asks.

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
  // The scopes on their own row, a step above the cards.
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
  on: SkillActions;
  /** Opens it; the person's own opens written in place. */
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
  if (entry.kind === "proposal") {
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
): ((text: string) => void) | undefined => {
  const own = useAskInChat();
  return given ?? own;
};

/**
 * Trying a skill in the chat: its name in the box, the person's words to
 * follow, and the chat open beside the skill; none where the chat isn't
 * on the page.
 */
const tryInChat = (
  askInChat: ((text: string) => void) | undefined,
  i18n: I18n
): ((name: string) => void) | undefined =>
  askInChat === undefined
    ? undefined
    : (name) => {
        const title = skillTitleOf(name);
        askInChat(i18n._(msg`Use the ${title} skill: `));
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

/** The library: its tabs, and the cards of the tab shown that the search finds. */
const Library = ({
  data,
  shelves,
  texts,
  admin,
  query,
  cardOf,
  newSkill,
}: {
  data: SkillsOverview;
  shelves: Shelves;
  texts: Readonly<Record<string, Read<string>>>;
  admin: boolean;
  /** What the header's search holds. */
  query: string;
  cardOf: (entry: LibrarySkill) => ReactNode;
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
  const listed = shown === "all" ? found(every) : found(shelves[shown]);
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
      <SkillCardGrid empty={empty}>{listed.map(cardOf)}</SkillCardGrid>
    </ScopeTabs>
  );
};

/** What is open over the library: a skill of it by its key, or a new skill being written. */
export type SkillOpen = { kind: "skill"; key: string } | { kind: "new" };

/** What is open, as its tab among the files open in the workspace. */
const tabIdOf = (opened: SkillOpen): string =>
  opened.kind === "new" ? "skill:new" : `skill:${opened.key}`;

/** The editor's fields for the person's own `skill`: from its text once read; held while it is read. */
const composerFromText = (
  skill: ListedSkill,
  text: Read<string> | undefined
): Composer =>
  text?.state === "ready"
    ? composerOf(text.data, skill.name)
    : {
        ...emptyComposer,
        editing: skill.name,
        reading: true,
        name: skill.name,
        description: skill.description ?? "",
      };

/**
 * What the workspace shows for `opened`: a new skill with what was
 * `typed`, or a skill of the library (`every`) with its text and, for the
 * person's own, its editor; nothing while nothing is open.
 */
const viewOf = ({
  opened,
  data,
  every,
  texts,
  typed,
}: {
  opened: SkillOpen | undefined;
  data: SkillsOverview | undefined;
  every: readonly LibrarySkill[];
  texts: Readonly<Record<string, Read<string>>>;
  typed: Composer | undefined;
}): SkillView | undefined => {
  if (opened?.kind === "new") {
    return { kind: "new", composer: typed ?? emptyComposer };
  }
  if (opened === undefined) {
    return undefined;
  }
  if (data === undefined) {
    return { kind: "loading" };
  }
  const entry = every.find((each) => each.key === opened.key);
  if (entry === undefined) {
    return { kind: "missing" };
  }
  const text = textOf(entry, texts);
  return {
    kind: "skill",
    entry,
    text,
    composer:
      entry.kind === "own"
        ? (typed ?? composerFromText(entry.skill, text))
        : undefined,
  };
};

/**
 * The skills page: the library of every skill the person may read, and
 * the skill `opened` over it in the Artifact workspace, which `onOpen`
 * opens, switches or closes (undefined) by changing the address.
 */
export const SkillsPage = ({
  opened,
  onOpen,
  opportunity,
  onTryInChat,
}: {
  opened: SkillOpen | undefined;
  onOpen: (next?: SkillOpen) => void;
  /** The opportunity whose skill the editor starts with, once read. */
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
  /**
   * What the person typed in the editor, and for which skill: the key of
   * their own skill, or `new`. Until they type, the editor shows the skill
   * as it is saved.
   */
  const [draft, setDraft] = useState<{ for: string; composer: Composer }>();

  // The opportunity's skill, once read, is the new skill the editor starts with.
  useStartFrom(opportunity, (read) => {
    setDraft({ for: "new", composer: composerOf(skillOf(read, i18n), null) });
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

  /** Opens `next` over the library, or closes it, with nothing said yet of a failure. */
  const show = (next?: SkillOpen) => {
    setFailed(undefined);
    onOpen(next);
  };

  /** Closes the skill onto the library: what was typed goes. */
  const close = () => {
    setDraft(undefined);
    show();
  };

  const data = overview.state === "ready" ? overview.data : undefined;
  const admin = data?.requests !== null && data?.requests !== undefined;

  /** Whose the editor's words are: the own skill's key, or `new`. */
  const editing = opened?.kind === "skill" ? opened.key : "new";

  const on: SkillActions = {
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
          close();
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
          onOpen({ kind: "skill", key: `own:${added.name}` });
        }
      );
    },
    onDismiss: (proposal) => {
      act(
        async (skills) => {
          await skills.dismissProposal(proposal.key);
        },
        () => {
          close();
        }
      );
    },
    onApprove: (request) => {
      act(
        async (skills) => await skills.approve(request.id),
        () => {
          close();
        }
      );
    },
    onDecline: (request) => {
      act(
        async (skills) => await skills.decline(request.id),
        () => {
          close();
        }
      );
    },
    onCompose: (composer) => {
      setDraft({ for: editing, composer });
    },
    onSave: (composer) => {
      const text = serializeSkillDoc(composer, composer.base);
      act(
        async (skills) => await skills.save(text),
        (saved: ListedSkill) => {
          // Saved: the skill opens as it now is.
          setDraft(undefined);
          onOpen({ kind: "skill", key: `own:${saved.name}` });
        }
      );
    },
    onCancel: () => {
      // The person's own skill stays open, as it is saved; a new one closes.
      setDraft(undefined);
      setFailed(undefined);
      if (opened?.kind !== "skill") {
        onOpen();
      }
    },
    onTryInChat: tryInChat(askInChat, i18n),
  };

  if (overview.state === "refused") {
    return <Unread busy={busy} onRetry={readAgain} reason={overview.message} />;
  }

  const shelves = shelvesOf(data, proposals);
  const every = [
    ...shelves.proposed,
    ...shelves.approvals,
    ...shelves.company,
    ...shelves.teams,
    ...shelves.mine,
  ];
  const view = viewOf({
    opened,
    data,
    every,
    texts,
    typed: draft?.for === editing ? draft.composer : undefined,
  });

  const cardOf = (shownEntry: LibrarySkill) => (
    <LibraryCard
      busy={busy}
      entry={shownEntry}
      key={shownEntry.key}
      on={on}
      onOpen={() => {
        show({ kind: "skill", key: shownEntry.key });
      }}
      texts={texts}
    />
  );

  const newSkill = (
    <Button
      onClick={() => {
        setDraft(undefined);
        show({ kind: "new" });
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
    <>
      {/* A skill open takes the whole page, in the Artifact workspace; Back,
          its × and Escape close it onto the library as it was left, its tab
          and search kept. */}
      {opened === undefined || view === undefined ? null : (
        <SkillArtifact
          admin={admin}
          busy={busy}
          failed={failed}
          newMenu={[
            {
              label: t`New skill`,
              icon: FilePenIcon,
              onSelect: () => {
                setDraft(undefined);
                show({ kind: "new" });
              },
            },
          ]}
          on={on}
          onClose={close}
          shares={data?.shares ?? []}
          tab={{ id: tabIdOf(opened), kind: "skill" }}
          teams={data?.teams ?? []}
          view={view}
        />
      )}
      {/* A page of the brain, full width inside the Brain body (matching /apps). */}
      <div hidden={view !== undefined}>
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
          {failed === undefined || view !== undefined ? null : (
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
              shelves={shelves}
              texts={texts}
            />
          )}
        </div>
      </div>
    </>
  );
};
