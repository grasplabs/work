import type { CatalogEntry } from "@grasp-os/shared/connect";
import type {
  CompanySkill,
  ListedSkill,
  OwnSkillShare,
  SkillAudienceAsked,
  SkillInUse,
  SkillProposal,
  SkillShare,
  SkillShareAudience,
  SkillShareRequest,
  SkillTeam,
} from "@grasp-os/shared/skills";
import { unquoted } from "@grasp-os/shared/skills";
import { cleanTeammateText } from "@grasp-os/shared/teammates";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Heading } from "@grasp-os/ui/components/heading";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import { Input } from "@grasp-os/ui/components/input";
import { Markdown } from "@grasp-os/ui/components/markdown";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  Icon,
  MessageSquareIcon,
  PencilIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import type { I18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { brands, isBrand } from "../connections/brands.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { logoOf } from "../connections/saved-logos.ts";
import { ErrorText } from "../error-text.tsx";
import { formatDate, formatList } from "../format.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import {
  serializeSkillDoc,
  parseSkillDoc,
  skillTitleOf,
} from "./skill-card/parse-skill-doc.ts";
import { isSkillName, typedSkillName } from "./skill-card/skill-name.ts";

// A skill opened from the skills library (skills-page.tsx), in a dialog
// over it: to read, as a document. One bar at its top holds its mark (the
// declared connection), and at its end the "…" of an own
// skill's quieter actions (Edit, Share) and the close button; under it the
// title as people read it with "Skill" on its baseline, and when Grasp uses
// it; then its instructions drawn as Markdown on one framed page, with exact source
// instead for proposals and share requests. Its audience, version and needs sit on one quiet
// line under the page. The foot holds two actions at most: at its start the
// one that ends something (Delete, Retire, Dismiss, Decline), at its end the
// one the skill is for (Try in chat, Add skill, Approve). Or to write, in a
// composer of fields (its name, when Grasp uses it, its instructions) that
// the page turns into a `SKILL.md`, in the same dialog. Core holds every
// rule (skill-shares.ts): the dialog only asks, through the page.

/** A team's skill as the library shows it: to its members, and to admins whether in the team or not. */
export interface TeamEntry {
  /** Its team; the name null once the team is gone. */
  team: { id: string; name: string | null };
  name: string;
  /** When to use it; null where only an admin's list has it, which says none. */
  description: string | null;
  /** The version its team's agents use; null while none is. */
  version: number | null;
  onItsWay: SkillInUse["onItsWay"];
  /** On an admin's list of every team's skill: they may retire it. */
  decided: boolean;
}

/** A skill in the library, by where it comes from, and its key there. */
export type LibrarySkill =
  | { kind: "own"; key: string; skill: ListedSkill }
  | { kind: "company"; key: string; skill: CompanySkill }
  | { kind: "team"; key: string; skill: TeamEntry }
  | { kind: "proposal"; key: string; proposal: SkillProposal }
  | { kind: "request"; key: string; request: SkillShareRequest };

/** What a call to core came to. */
export type Read<T> =
  | { state: "loading" }
  | { state: "refused"; message: string }
  | { state: "ready"; data: T };

/** The composer's fields, and whose they are. */
export interface Composer {
  /** The own skill being edited, by its name; null for a new one. */
  editing: string | null;
  /** The complete source when editing as SKILL.md. */
  raw?: string;
  /** The `SKILL.md` it started from, whose other fields it keeps. */
  base: string | undefined;
  /** Its skill is still being read: nothing can be typed meanwhile. */
  reading: boolean;
  name: string;
  description: string;
  body: string;
}

/** A share of a skill that waits: of its current text, or of an older one a new ask replaces. */
export type Waiting = "current" | "replaceable";

/** The key of a skill's shares for an audience: its name, and whom for. */
export const waitingKey = (
  name: string,
  audience: SkillShareAudience
): string =>
  audience.kind === "company"
    ? `company ${name}`
    : `team:${audience.team.id} ${name}`;

/** Of each of the person's skills and audiences with a share that waits: which kind. */
export const waitingOf = (shares: OwnSkillShare[] = []): Map<string, Waiting> =>
  new Map(
    shares
      .filter(({ status }) => status === "pending")
      .map(({ name, audience, outdated }): [string, Waiting] => [
        waitingKey(name, audience),
        outdated ? "replaceable" : "current",
      ])
  );

/** A team's name, or its ID once the team is gone. */
export const teamName = (team: { id: string; name: string | null }): string =>
  team.name ?? team.id;

const styles = stylex.create({
  start: { justifySelf: "start" },
  plain: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 },
  // A document's width: room for a page of instructions, never closer than the gutter to the
  // window's edges; on a phone, the dialog's own sheet along the bottom.
  panel: {
    width: {
      default: `min(40rem, 100% - 2 * ${size.dialogGutter})`,
      [media.maxSm]: "100%",
    },
  },
  // The bar at the top: the mark at its start, the "…" and the close button at its end, on one
  // line at the dialog's inset.
  top: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    paddingBlockStart: space["5"],
    paddingInline: space["6"],
  },
  // The close button's cross on the content's edge, as Damsko's own.
  controls: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    marginInlineStart: "auto",
    marginInlineEnd: `calc(-1 * ${space["2"]})`,
  },
  // The title close under the bar, no edge between them.
  header: { marginBlockStart: `calc(${space["4"]} - ${space["6"]})` },
  heading: { display: "flex", flexDirection: "column", gap: space["2"] },
  // The title, a size up, and "Skill" quietly after it on its baseline.
  title: {
    fontSize: font.headingMd,
    lineHeight: font.headingMdLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  kind: {
    fontSize: font.headingMd,
    lineHeight: font.headingMdLine,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
  },
  // The instructions on their own framed page.
  page: {
    minWidth: 0,
    padding: space["5"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
  },
  stack: { display: "flex", flexDirection: "column", gap: space["2"] },
  share: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  // The one that ends something at the foot's start, away from the one the skill is for.
  aside: { marginInlineEnd: "auto", minWidth: 0 },
});

/**
 * Where the person's share stands: added (a later decision may replace it
 * since), or added and since taken out of use when its audience has no
 * such skill now; otherwise waiting; declined; approved and on its way to
 * its audience's skills; or approved but overtaken by a later decision
 * before it was added.
 */
const ShareStatus = ({
  share,
  live,
}: {
  share: SkillShare;
  /** Whether its audience has a skill of its name now. */
  live: boolean;
}) => {
  const forTeam = share.audience.kind === "team";
  if (share.version !== null) {
    if (live) {
      return (
        <Badge size="sm" variant="success">
          {forTeam ? (
            <Trans>Added to the team&apos;s skills.</Trans>
          ) : (
            <Trans>Added to the company&apos;s skills.</Trans>
          )}
        </Badge>
      );
    }
    return (
      <Badge size="sm">
        {forTeam ? (
          <Trans>
            Added to the team&apos;s skills, and since taken out of use.
          </Trans>
        ) : (
          <Trans>
            Added to the company&apos;s skills, and since taken out of use.
          </Trans>
        )}
      </Badge>
    );
  }
  if (share.status === "pending") {
    return (
      <Badge size="sm" variant="warning">
        <Trans>Waiting for an admin</Trans>
      </Badge>
    );
  }
  if (share.status === "declined") {
    return (
      <Badge size="sm">
        <Trans>Declined</Trans>
      </Badge>
    );
  }
  if (share.superseded) {
    return (
      <Badge size="sm">
        <Trans>
          Approved, but a later decision on this skill came before it was added.
        </Trans>
      </Badge>
    );
  }
  return (
    <Badge size="sm" variant="warning">
      {forTeam ? (
        <Trans>Approved, but not added to the team&apos;s skills yet.</Trans>
      ) : (
        <Trans>Approved, but not added to the company&apos;s skills yet.</Trans>
      )}
    </Badge>
  );
};

/** Whom a share is for, in a whole sentence. */
const ShareAudience = ({ audience }: { audience: SkillShareAudience }) => {
  if (audience.kind === "company") {
    return <Trans>For everyone in the company</Trans>;
  }
  const team = teamName(audience.team);
  return <Trans>For the team {team}</Trans>;
};

/**
 * Where a shared skill stands, in a whole sentence: the version in use,
 * and a new version or its retirement on its way; a team's by its name.
 */
export const InUseLine = ({
  team,
  inUse,
}: {
  /** The team's name, or null for the company's. */
  team: string | null;
  inUse: SkillInUse;
}) => {
  const { version, onItsWay } = inUse;
  if (version === null) {
    return team === null ? (
      <Trans>Not added yet</Trans>
    ) : (
      <Trans>{team}, not added yet</Trans>
    );
  }
  if (onItsWay === "version") {
    return team === null ? (
      <Trans>Version {version}; a new version is on its way</Trans>
    ) : (
      <Trans>
        {team}, version {version}; a new version is on its way
      </Trans>
    );
  }
  if (onItsWay === "retirement") {
    return team === null ? (
      <Trans>Version {version}; being taken out of use</Trans>
    ) : (
      <Trans>
        {team}, version {version}; being taken out of use
      </Trans>
    );
  }
  return team === null ? (
    <Trans>Version {version}</Trans>
  ) : (
    <Trans>
      {team}, version {version}
    </Trans>
  );
};

/** What approving a share replaces for its audience, in a whole sentence; nothing when nothing. */
const Replaces = ({ request }: { request: SkillShareRequest }) => {
  const { name, audience, replaces } = request;
  if (replaces === null) {
    return null;
  }
  if (audience.kind === "company") {
    return replaces === "grasp" ? (
      <Trans>
        Approving it replaces Grasp&apos;s own skill {name} for everyone.
      </Trans>
    ) : (
      <Trans>
        Approving it replaces the company&apos;s own skill {name} for everyone.
      </Trans>
    );
  }
  const team = teamName(audience.team);
  if (replaces === "team") {
    return (
      <Trans>
        Approving it replaces the team {team}&apos;s own skill {name} for its
        members.
      </Trans>
    );
  }
  return replaces === "grasp" ? (
    <Trans>
      Approving it replaces Grasp&apos;s own skill {name} for the members of{" "}
      {team}.
    </Trans>
  ) : (
    <Trans>
      Approving it replaces the company&apos;s own skill {name} for the members
      of {team}.
    </Trans>
  );
};

/** Asks before something that can't be undone. */
const Confirmed = ({
  label,
  title,
  description,
  confirm,
  disabled,
  onConfirm,
}: {
  label: string;
  title: string;
  description: string;
  confirm: string;
  disabled: boolean;
  onConfirm: () => void;
}) => (
  <AlertDialog>
    <AlertDialogTrigger asChild>
      <Button
        disabled={disabled}
        size="sm"
        style={styles.aside}
        variant="destructive"
      >
        {label}
      </Button>
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel />
        <AlertDialogAction
          onClick={() => {
            onConfirm();
          }}
          variant="destructive"
        >
          {confirm}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);

/** What the person can do with a skill from its dialog, each asked of core by the page. */
export interface SkillDocActions {
  onRetry: () => void;
  onEdit: (name: string) => void;
  onShare: (skill: ListedSkill, audience: SkillAudienceAsked) => void;
  onRemove: (name: string) => void;
  onRetire: (name: string, audience: SkillAudienceAsked) => void;
  onAccept: (proposal: SkillProposal) => void;
  onDismiss: (proposal: SkillProposal) => void;
  onApprove: (request: SkillShareRequest) => void;
  onDecline: (request: SkillShareRequest) => void;
  onCompose: (composer: Composer) => void;
  onSave: (composer: Composer) => void;
  onClose: () => void;
  /** Starts a question in Grasp's chat with the skill `name`; none where the chat isn't on the page. */
  onTryInChat?: ((name: string) => void) | undefined;
}

/** The key of a share: its skill, and whom for. */
const shareKey = (share: OwnSkillShare) =>
  waitingKey(share.name, share.audience);

/** All requests on Mine, or the latest request per audience in a skill's dialog. */
export const SharesOf = ({
  name,
  shares,
  style,
}: {
  style?: LayoutStyle;
  name?: string;
  shares: readonly OwnSkillShare[];
}) => {
  const { t } = useLingui();
  // Newest first: the first of each audience is its newest.
  const shown =
    name === undefined
      ? shares
      : shares
          .filter((share) => share.name === name)
          .filter(
            (share, index, all) =>
              all.findIndex((each) => shareKey(each) === shareKey(share)) ===
              index
          );
  if (shown.length === 0) {
    return null;
  }
  return (
    <section aria-label={t`Shares`} {...stylex.props(styles.stack, style)}>
      {name === undefined ? (
        <Heading level={2} size="2xs">
          <Trans>What you asked to share</Trans>
        </Heading>
      ) : null}
      {shown.map((share) => (
        <div key={share.id} {...stylex.props(styles.share)}>
          <Text as="span" size="sm" color="muted">
            {name === undefined ? <strong>{share.name} · </strong> : null}
            <ShareAudience audience={share.audience} />
            {" · "}
            {formatDate(share.requestedAt)}
          </Text>
          <ShareStatus live={share.inUse} share={share} />
        </div>
      ))}
    </section>
  );
};

/** Read catalog marks only for declared connections. */
const useCatalog = (needed: boolean) => {
  const core = useCore();
  const [entries, setEntries] = useState<readonly CatalogEntry[]>([]);
  const requested = useRef(false);
  useEffect(() => {
    const read = async () => {
      if (!needed || requested.current) {
        return;
      }
      requested.current = true;
      const result = await loadFromCore(
        core,
        async (session) => await session.connections.catalog()
      );
      if (result.state === "ready") {
        setEntries(result.data.entries);
      }
    };
    void read();
  }, [core, needed]);
  return entries;
};

/** What a proposed skill rests on, in a whole sentence. */
const Basis = ({ proposal }: { proposal: SkillProposal }) => {
  const { t } = useLingui();
  if (proposal.basis.kind === "chats") {
    return t`You requested this procedure in three private chats.`;
  }
  if (proposal.basis.kind === "edits") {
    const { version } = proposal.basis;
    return t`You edited this skill multiple times. Applying this draft replaces version ${version}.`;
  }
  const workflow = proposal.basis.workflow.name;
  const { version } = proposal.basis;
  const count = proposal.basis.runs.length;
  const [latest] = proposal.basis.runs;
  const ended = latest === undefined ? "" : formatDate(latest.endedAt);
  return t`${plural(count, {
    one: `You completed a run of ${workflow}, version ${version}, on ${ended}.`,
    other: `You completed # runs of ${workflow}, version ${version}. The last of these finished on ${ended}.`,
  })}`;
};

/** A `SKILL.md`'s instructions, drawn as Markdown on their page; while they are read, or when they couldn't be, says so. */
export const SkillInstructions = ({
  text,
  retry,
}: {
  text: Read<string> | undefined;
  retry: () => void;
}) => {
  if (text === undefined || text.state === "loading") {
    return (
      <Text size="sm" color="muted">
        <Trans>Reading the instructions…</Trans>
      </Text>
    );
  }
  if (text.state === "refused") {
    return (
      <>
        <ErrorText>{text.message}</ErrorText>
        <Button
          type="button"
          onClick={retry}
          variant="outline"
          size="sm"
          style={styles.start}
        >
          <Trans>Try again</Trans>
        </Button>
      </>
    );
  }
  const { body } = parseSkillDoc(text.data);
  return (
    <div {...stylex.props(styles.page)}>
      {body === "" ? (
        <Text size="sm" color="muted">
          <Trans>This skill has no instructions yet.</Trans>
        </Text>
      ) : (
        <Markdown headingLevel={3} size="sm">
          {body}
        </Markdown>
      )}
    </div>
  );
};

/** What an entry of the library instructs: its Markdown, or the exact source of one still to decide on. */
const Instructions = ({
  entry,
  text,
  retry,
}: {
  text: Read<string> | undefined;
  retry: () => void;
  entry: LibrarySkill;
}) => {
  if (entry.kind === "team") {
    return (
      <Text size="sm" color="muted">
        <Trans>
          The instructions of a team&apos;s skill can&apos;t be opened here yet.
          Its members&apos; agents use them.
        </Trans>
      </Text>
    );
  }
  if (entry.kind === "proposal" && entry.proposal.basis.kind === "edits") {
    return (
      <>
        <Text size="sm">
          <Trans>Current instructions</Trans>
        </Text>
        <pre {...stylex.props(styles.page, styles.plain)}>
          {entry.proposal.basis.current}
        </pre>
        <Text size="sm">
          <Trans>Proposed instructions</Trans>
        </Text>
        <pre {...stylex.props(styles.page, styles.plain)}>
          {entry.proposal.text}
        </pre>
      </>
    );
  }
  if (entry.kind === "request" || entry.kind === "proposal") {
    return (
      <pre {...stylex.props(styles.page, styles.plain)}>
        {entry.kind === "request" ? entry.request.text : entry.proposal.text}
      </pre>
    );
  }
  return <SkillInstructions text={text} retry={retry} />;
};

/** Who asked to share, and when, in a whole sentence. */
const AskedBy = ({ request }: { request: SkillShareRequest }) => {
  const asker = request.requestedBy.name ?? request.requestedBy.userId;
  const asked = formatDate(request.requestedAt);
  return (
    <Trans>
      Asked by {asker} on {asked}
    </Trans>
  );
};

/** Where a skill belongs and the version in use, in a few quiet words. */
const Belongs = ({ entry }: { entry: LibrarySkill }) => {
  const { t } = useLingui();
  if (entry.kind === "own") {
    const { version } = entry.skill;
    return (
      <>
        {t`Yours`}
        {" · "}
        <Trans>Version {version}</Trans>
      </>
    );
  }
  if (entry.kind === "company") {
    return (
      <>
        {t({ message: "Company", context: "a skill's audience" })}
        {" · "}
        <InUseLine inUse={entry.skill} team={null} />
      </>
    );
  }
  if (entry.kind === "team") {
    return <InUseLine inUse={entry.skill} team={teamName(entry.skill.team)} />;
  }
  if (entry.kind === "proposal") {
    return <Basis proposal={entry.proposal} />;
  }
  return <AskedBy request={entry.request} />;
};

/** Whether the foot's start has an action of its own for `entry`, so where it belongs stays under its page. */
const endsSomething = (entry: LibrarySkill, admin: boolean): boolean => {
  if (entry.kind === "company") {
    return admin && entry.skill.onItsWay !== "retirement";
  }
  if (entry.kind === "team") {
    return entry.skill.decided && entry.skill.onItsWay !== "retirement";
  }
  return true;
};

/**
 * The quiet line under the page: where the skill belongs and its version (unless the foot says it,
 * having no action at its start), what it needs and what it uses, apart by a dot.
 */
const Facts = ({
  entry,
  belongs,
  requires,
}: {
  entry: LibrarySkill;
  belongs: boolean;
  requires: { connections: string[]; tools: string[] };
}) => {
  const connections = formatList(requires.connections);
  const tools = formatList(requires.tools);
  const parts: { key: string; part: ReactNode }[] = [
    ...(belongs ? [{ key: "belongs", part: <Belongs entry={entry} /> }] : []),
    ...(requires.connections.length === 0
      ? []
      : [{ key: "needs", part: <Trans>Needs {connections}</Trans> }]),
    ...(requires.tools.length === 0
      ? []
      : [{ key: "uses", part: <Trans>Uses {tools}</Trans> }]),
  ];
  if (parts.length === 0) {
    return null;
  }
  return (
    <Text size="sm" color="muted">
      {parts.map(({ key, part }, index) => (
        <span key={key}>
          {index === 0 ? null : " · "}
          {part}
        </span>
      ))}
    </Text>
  );
};

/** The "…" of the person's own skill: Edit, and sharing it with the company or one of their teams. */
const ownActions = ({
  skill,
  waiting,
  teams,
  busy,
  on,
  i18n,
}: {
  skill: ListedSkill;
  waiting: Map<string, Waiting>;
  teams: readonly SkillTeam[];
  busy: boolean;
  on: SkillDocActions;
  i18n: I18n;
}): DropdownMenuMoreItem[] => {
  const company = waiting.get(waitingKey(skill.name, { kind: "company" }));
  return [
    {
      label: i18n._(msg`Edit`),
      icon: PencilIcon,
      disabled: busy,
      onSelect: () => {
        on.onEdit(skill.name);
      },
    },
    {
      label: {
        current: i18n._(msg`Waiting for an admin`),
        replaceable: i18n._(msg`Share this version instead`),
        none: i18n._(msg`Share with the company`),
      }[company ?? "none"],
      disabled: busy || company === "current",
      onSelect: () => {
        on.onShare(skill, "company");
      },
    },
    ...teams.map(({ id, name: team }) => {
      const teamWaits =
        waiting.get(
          waitingKey(skill.name, {
            kind: "team",
            team: { id, name: null },
          })
        ) === "current";

      return {
        label: teamWaits
          ? i18n._(msg`Waiting for an admin to share it with ${team}`)
          : i18n._(msg`Share with ${team}`),
        disabled: busy || teamWaits,
        onSelect: () => {
          on.onShare(skill, { team: id });
        },
      };
    }),
  ];
};

/** At the foot's start, what ends something: Delete, Retire, Dismiss or Decline; where it belongs when there is none. */
const FootStart = ({
  entry,
  admin,
  busy,
  on,
}: {
  entry: LibrarySkill;
  admin: boolean;
  busy: boolean;
  on: SkillDocActions;
}) => {
  const { t } = useLingui();
  if (!endsSomething(entry, admin)) {
    return (
      <Text as="span" size="sm" color="muted" style={styles.aside}>
        <Belongs entry={entry} />
      </Text>
    );
  }
  if (entry.kind === "own") {
    const { name } = entry.skill;
    const title = skillTitleOf(name);
    return (
      <Confirmed
        confirm={t`Delete for good`}
        description={t`${title} and every version of it are deleted for good, with a share of it that waits. You can't use its name again.`}
        disabled={busy}
        label={t`Delete`}
        onConfirm={() => {
          on.onRemove(name);
        }}
        title={t`Delete ${title}?`}
      />
    );
  }
  if (entry.kind === "company") {
    const { name } = entry.skill;
    const title = skillTitleOf(name);
    return (
      <Confirmed
        confirm={t`Retire`}
        description={t`Nobody's agents use ${title} from then on. Its versions stay as history, and a new approved share of its name brings it back.`}
        disabled={busy}
        label={t`Retire`}
        onConfirm={() => {
          on.onRetire(name, "company");
        }}
        title={t`Retire ${title}?`}
      />
    );
  }
  if (entry.kind === "team") {
    const { name } = entry.skill;
    const title = skillTitleOf(name);
    const team = teamName(entry.skill.team);
    return (
      <Confirmed
        confirm={t`Retire`}
        description={t`The agents of ${team}'s members no longer use ${title}. Its versions stay as history, and a new approved share of its name with the team brings it back.`}
        disabled={busy}
        label={t`Retire`}
        onConfirm={() => {
          on.onRetire(name, { team: entry.skill.team.id });
        }}
        title={t`Retire ${title} for ${team}?`}
      />
    );
  }
  if (entry.kind === "proposal") {
    return (
      <Button
        disabled={busy}
        onClick={() => {
          on.onDismiss(entry.proposal);
        }}
        size="sm"
        style={styles.aside}
        type="button"
        variant="ghost"
      >
        {t({ message: "Dismiss", context: "a skill proposed to you" })}
      </Button>
    );
  }
  return (
    <Button
      disabled={busy}
      onClick={() => {
        on.onDecline(entry.request);
      }}
      size="sm"
      style={styles.aside}
      type="button"
      variant="ghost"
    >
      {t`Decline`}
    </Button>
  );
};

/** At the foot's end, the one action the skill is for: Try in chat, Add skill or Approve. */
const FootEnd = ({
  entry,
  busy,
  on,
}: {
  entry: LibrarySkill;
  busy: boolean;
  on: SkillDocActions;
}) => {
  const { t } = useLingui();
  if (entry.kind === "proposal") {
    return (
      <Button
        disabled={busy}
        onClick={() => {
          on.onAccept(entry.proposal);
        }}
        size="sm"
        type="button"
        variant="default"
      >
        {entry.proposal.basis.kind === "edits"
          ? t`Apply changes`
          : t`Add skill`}
      </Button>
    );
  }
  if (entry.kind === "request") {
    return (
      <Button
        disabled={busy}
        onClick={() => {
          on.onApprove(entry.request);
        }}
        size="sm"
        type="button"
        variant="default"
      >
        {t`Approve`}
      </Button>
    );
  }
  const { onTryInChat } = on;
  if (onTryInChat === undefined) {
    return null;
  }
  return (
    <Button
      onClick={() => {
        onTryInChat(entry.skill.name);
      }}
      size="sm"
      type="button"
      variant="default"
    >
      <Icon icon={MessageSquareIcon} />
      {t`Try in chat`}
    </Button>
  );
};

/** The bar at the dialog's top: the mark at its start; the "…", when there is one, and the close button at its end. */
export const TopBar = ({
  mark,
  more,
  title,
}: {
  mark: ReactNode;
  more: readonly DropdownMenuMoreItem[];
  /** What the "…" is of, for its name. */
  title: string;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.top)}>
      {mark}
      <div {...stylex.props(styles.controls)}>
        {more.length === 0 ? null : (
          <DropdownMenuMore aria-label={t`More, ${title}`} items={more} />
        )}
        <DialogClose asChild>
          <Button aria-label={t`Close`} size="icon-sm" variant="ghost">
            <Icon icon={XIcon} />
          </Button>
        </DialogClose>
      </div>
    </div>
  );
};

/**
 * The head of the dialog, as a document's: the title, with "Skill" beside it on its baseline when
 * it is one, and when Grasp uses it under them. No edge under it.
 */
export const DocHeader = ({
  title,
  skill,
  description,
}: {
  title: ReactNode;
  /** Whether "Skill" follows the title. */
  skill: boolean;
  description: ReactNode;
}) => {
  const heading = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (skill) {
      heading.current?.focus();
    }
  }, [skill]);
  return (
    <DialogHeader style={styles.header}>
      <div {...stylex.props(styles.heading)}>
        <DialogTitle>
          <span ref={heading} tabIndex={-1} {...stylex.props(styles.title)}>
            {title}
          </span>
          {skill ? (
            <>
              {" "}
              <span {...stylex.props(styles.kind)}>
                <Trans context="what a document in the skills library is">
                  Skill
                </Trans>
              </span>
            </>
          ) : null}
        </DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </div>
    </DialogHeader>
  );
};

/** A skill's name, whatever it is. */
const nameOf = (entry: LibrarySkill): string => {
  if (entry.kind === "proposal") {
    return entry.proposal.name;
  }
  return entry.kind === "request" ? entry.request.name : entry.skill.name;
};

/** When to use a skill, as the library lists it; none for a share, whose text says it. */
const listedOf = (entry: LibrarySkill): string | null => {
  if (entry.kind === "proposal") {
    return entry.proposal.description;
  }
  return entry.kind === "request" ? null : entry.skill.description;
};

/** A skill, read as a document: when Grasp uses it, its instructions on their page, and what it needs. */
const Reader = ({
  catalog,
  doc,
  entry,
  text,
  admin,
  teams,
  shares,
  busy,
  failed,
  on,
}: {
  catalog: readonly CatalogEntry[];
  doc: ReturnType<typeof parseSkillDoc> | undefined;
  entry: LibrarySkill;
  /** Its `SKILL.md`; undefined for a team's, which can't be read here. */
  text: Read<string> | undefined;
  admin: boolean;
  teams: readonly SkillTeam[];
  shares: readonly OwnSkillShare[];
  busy: boolean;
  failed: string | undefined;
  on: SkillDocActions;
}) => {
  const { i18n } = useLingui();
  const name = nameOf(entry);
  const title = skillTitleOf(name);
  const listed = listedOf(entry);
  const description =
    doc !== undefined && doc.description !== "" ? doc.description : listed;
  // As a Soul reads it (core's teammate-skill.ts).
  const said = cleanTeammateText(doc?.body ?? "");
  const quotes = unquoted(said) !== said;
  const requires = doc?.requires ?? { connections: [], tools: [] };
  const providers = requires.connections.map((id) => {
    const listedProvider = catalog.find((each) => each.id === id);
    return {
      id,
      name: listedProvider?.name ?? (isBrand(id) ? brands[id].name : id),
      logo: logoOf(id, listedProvider?.logo ?? null),
    };
  });
  const marked = providers.find(
    (each) => each.logo !== null || isBrand(each.id)
  );
  const more =
    entry.kind === "own"
      ? ownActions({
          skill: entry.skill,
          waiting: waitingOf([...shares]),
          teams,
          busy,
          on,
          i18n,
        })
      : [];
  return (
    <>
      <TopBar
        mark={marked ? <ProviderMark {...marked} size="default" /> : null}
        more={more}
        title={title}
      />
      <DocHeader
        description={
          description === null || description === "" ? (
            <Trans>How things are done here. It never grants access.</Trans>
          ) : (
            description
          )
        }
        skill
        title={title}
      />
      <DialogBody>
        {entry.kind === "proposal" && entry.proposal.basis.kind === "chats" ? (
          <Text size="sm">
            <Trans>
              Adding this skill keeps the instructions private, even if you
              delete the chats.
            </Trans>
          </Text>
        ) : null}
        {entry.kind === "proposal" &&
        entry.proposal.basis.kind === "workflow" ? (
          <Text size="sm">
            <Trans>
              This draft uses the available results. Adding it saves these
              instructions as a private skill, even if you lose access to the
              runs or they are deleted.
            </Trans>
          </Text>
        ) : null}
        <Instructions entry={entry} text={text} retry={on.onRetry} />
        <Facts
          belongs={endsSomething(entry, admin)}
          entry={entry}
          requires={{
            ...requires,
            connections: providers.map((each) => each.name),
          }}
        />
        {quotes ? (
          <Text size="sm">
            <Trans>
              Once the whole company has this skill, a Soul may tell a customer
              the lines that start with &gt; word for word. The rest it says in
              its own words.
            </Trans>
          </Text>
        ) : null}
        {entry.kind === "request" ? (
          <div {...stylex.props(styles.stack)}>
            <Text size="sm">
              <ShareAudience audience={entry.request.audience} />
            </Text>
            <Text size="sm" color="muted">
              <Replaces request={entry.request} />
            </Text>
          </div>
        ) : null}
        {entry.kind === "own" ? (
          <SharesOf name={entry.skill.name} shares={shares} />
        ) : null}
        {failed === undefined ? null : <ErrorText>{failed}</ErrorText>}
      </DialogBody>
      <DialogFooter>
        <FootStart admin={admin} busy={busy} entry={entry} on={on} />
        <FootEnd busy={busy} entry={entry} on={on} />
      </DialogFooter>
    </>
  );
};

/** Writing a skill as fields: its name, when Grasp uses it, and its instructions. */
export const ComposerView = ({
  composer,
  busy,
  failed,
  onCompose,
  onSave,
  onEdit,
}: {
  composer: Composer;
  busy: boolean;
  failed: string | undefined;
  onCompose: SkillDocActions["onCompose"];
  onSave: SkillDocActions["onSave"];
  /** Reads an own skill into the composer again; a new one has none to read. */
  onEdit?: SkillDocActions["onEdit"];
}) => {
  const { t } = useLingui();
  const held = busy || composer.reading;
  const { name, description, body } = composer;
  // A hyphen typed last waits for the next word; saved, it goes.
  const finalName = name.replace(/-+$/u, "");
  const ready =
    !held &&
    (composer.raw === undefined
      ? isSkillName(finalName) && description.trim() !== ""
      : composer.raw.trim() !== "");
  const change = (fields: Partial<Composer>) => {
    onCompose({ ...composer, ...fields });
  };
  const save = () => {
    if (ready) {
      onSave({ ...composer, name: finalName });
    }
  };
  const { editing } = composer;
  const title = editing === null ? t`New skill` : t`Edit skill`;
  return (
    <>
      <TopBar
        mark={<IconTile icon={PencilIcon} variant="tinted" />}
        more={[]}
        title={title}
      />
      <DocHeader
        description={
          <Trans>
            How a task is done here, in your words. Saving a skill of a name you
            have already makes its next version.
          </Trans>
        }
        skill={false}
        title={title}
      />
      <DialogBody>
        {composer.reading && failed !== undefined && editing !== null ? (
          <>
            <ErrorText>{failed}</ErrorText>
            <Button
              type="button"
              size="sm"
              variant="outline"
              style={styles.start}
              disabled={busy}
              onClick={() => {
                onEdit?.(editing);
              }}
            >
              <Trans>Try again</Trans>
            </Button>
          </>
        ) : null}
        {composer.raw === undefined ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={held}
              style={styles.start}
              onClick={() => {
                const original =
                  composer.base === undefined
                    ? undefined
                    : parseSkillDoc(composer.base);
                change({
                  raw:
                    original &&
                    original.name === name &&
                    original.description === description &&
                    original.body === body
                      ? (composer.base ?? "")
                      : serializeSkillDoc(composer, composer.base),
                });
              }}
            >
              <Trans>Edit as SKILL.md</Trans>
            </Button>
            <Field disabled={held}>
              <FieldLabel>
                <Trans>Name</Trans>
              </FieldLabel>
              <Input
                onBlur={() => {
                  change({ name: finalName });
                }}
                onValueChange={(value: string) => {
                  change({ name: typedSkillName(value) });
                }}
                placeholder={t`quote-a-tender`}
                readOnly={editing !== null}
                value={name}
              />
              <FieldDescription>
                <Trans>Lowercase letters, digits and hyphens.</Trans>
              </FieldDescription>
            </Field>
            <Field disabled={held}>
              <FieldLabel>
                <Trans>What the skill does</Trans>
              </FieldLabel>
              <Input
                onValueChange={(value: string) => {
                  change({ description: value });
                }}
                placeholder={t`Draft a quote for a tender.`}
                value={description}
              />
              <FieldDescription>
                <Trans>
                  Describe what it does in one sentence of 5–7 words.
                </Trans>
              </FieldDescription>
            </Field>
            <Field disabled={held}>
              <FieldLabel>
                <Trans>Instructions</Trans>
              </FieldLabel>
              <Textarea
                onValueChange={(value: string) => {
                  change({ body: value });
                }}
                placeholder={t`In Markdown, explain when to use the skill and list the steps.`}
                rows={12}
                value={body}
              />
            </Field>
          </>
        ) : (
          <Field disabled={held}>
            <FieldLabel>SKILL.md</FieldLabel>
            <Textarea
              mono
              rows={18}
              value={composer.raw}
              onValueChange={(raw: string) => {
                change({ raw });
              }}
            />
          </Field>
        )}
        {failed === undefined || composer.reading ? null : (
          <ErrorText>{failed}</ErrorText>
        )}
      </DialogBody>
      <DialogFooter>
        <DialogClose>{t`Cancel`}</DialogClose>
        <Button
          disabled={!ready}
          onClick={save}
          size="sm"
          type="button"
          variant="default"
        >
          {t`Save`}
        </Button>
      </DialogFooter>
    </>
  );
};

/** What the dialog shows: a skill to read, or the composer; nothing while it is closed. */
export type SkillDocView =
  | { mode: "read"; entry: LibrarySkill; text: Read<string> | undefined }
  | { mode: "compose"; composer: Composer }
  | null;

/** The dialog a skill is read or written in: a document's width, its own close button on its bar (TopBar). */
export const SkillDocFrame = ({
  open,
  onClose,
  finalFocus,
  children,
}: {
  open: boolean;
  onClose: () => void;
  finalFocus: () => HTMLElement | null | undefined;
  children: ReactNode;
}) => (
  <Dialog
    onOpenChange={(next) => {
      if (!next) {
        onClose();
      }
    }}
    open={open}
  >
    <DialogContent
      finalFocus={finalFocus}
      showCloseButton={false}
      style={styles.panel}
    >
      {children}
    </DialogContent>
  </Dialog>
);

/** The skill's dialog: a skill read as a document, or written in the composer, over the library. */
export const SkillDocDialog = ({
  finalFocus,
  open,
  view,
  admin,
  teams,
  shares,
  busy,
  failed,
  on,
}: {
  finalFocus: () => HTMLElement | null | undefined;
  /** Whether it is open: the last view stays drawn while it goes. */
  open: boolean;
  view: SkillDocView;
  admin: boolean;
  teams: readonly SkillTeam[];
  shares: readonly OwnSkillShare[];
  busy: boolean;
  failed: string | undefined;
  on: SkillDocActions;
}) => {
  const text = view?.mode === "read" ? view.text : undefined;
  const doc = text?.state === "ready" ? parseSkillDoc(text.data) : undefined;
  const catalog = useCatalog((doc?.requires.connections.length ?? 0) > 0);
  return (
    <SkillDocFrame
      finalFocus={finalFocus}
      onClose={() => {
        on.onClose();
      }}
      open={open && view !== null}
    >
      {view?.mode === "compose" ? (
        <ComposerView
          composer={view.composer}
          busy={busy}
          failed={failed}
          onCompose={(composer) => {
            on.onCompose(composer);
          }}
          onEdit={(name) => {
            on.onEdit(name);
          }}
          onSave={(composer) => {
            on.onSave(composer);
          }}
        />
      ) : null}
      {view?.mode === "read" ? (
        <Reader
          catalog={catalog}
          doc={doc}
          admin={admin}
          busy={busy}
          entry={view.entry}
          failed={failed}
          on={on}
          shares={shares}
          teams={teams}
          text={view.text}
        />
      ) : null}
    </SkillDocFrame>
  );
};
