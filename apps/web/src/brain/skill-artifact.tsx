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
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArchiveIcon,
  CheckIcon,
  Icon,
  LinkIcon,
  MessageSquareIcon,
  PlusIcon,
  ShareIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { copyText } from "../copy.ts";
import { ErrorText } from "../error-text.tsx";
import { formatDate, formatList } from "../format.ts";
import { ArtifactWorkspace } from "../frame/artifact-viewer/artifact-workspace.tsx";
import { ExportMenu } from "../frame/artifact-viewer/export-menu.tsx";
import {
  ArtifactError,
  ArtifactLoading,
  ArtifactPage,
} from "../frame/artifact-viewer/renderers.tsx";
import { SharePopover } from "../frame/artifact-viewer/share-popover.tsx";
import { DocumentEditor } from "../frame/document-editor/document-editor.tsx";
import { useDocumentImport } from "../frame/document-editor/document-import.tsx";
import { DocumentTitle } from "../frame/document-editor/document-title.tsx";
import { DocumentEditorHandle } from "../frame/document-editor/editor-handle.ts";
import type { DocumentAi } from "../frame/document-editor/editor-handle.ts";
import { DocumentRibbon } from "../frame/document-editor/ribbon.tsx";
import { useDocumentAi } from "../frame/document-editor/use-document-ai.ts";
import {
  isSkillName,
  parseSkillDoc,
  skillTitleOf,
  typedSkillName,
} from "./skill-card/parse-skill-doc.ts";
import { skillBrandOf, SkillMark } from "./skill-card/skill-tile.tsx";

// A skill open from the skills library (skills-page.tsx) in the Artifact
// workspace (frame/artifact-viewer), the whole of Brain › Skills while it
// is: a document page, paper from edge to edge. Its bar: `Skills /` the
// skill's mark, title and where it stands as a quiet badge; at its end the
// one or two actions the skill is for (Save or Create skill while
// writing, Try in chat, Add skill or Dismiss a proposal, Approve or
// Decline a share) and one "…" with the rest (Copy link, sharing,
// retiring, deleting, Download, Details). A skill the person may write
// (their own, or a new one) is written in place, as a document: its name
// as the serif title, when Grasp uses it underneath, its instructions in
// the document editor, never YAML; the page turns them into a
// `SKILL.md`. Any other reads the same, not written in. The inspector
// says whom it is for, where it stands and where it comes from, with what
// may be done to it, each that can't be undone asked first. Core holds
// every rule (skill-shares.ts): the workspace only asks, through the page.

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

/** The editor's fields, and whose they are. */
export interface Composer {
  /** The own skill being edited, by its name; null for a new one. */
  editing: string | null;
  /** The `SKILL.md` it started from, whose other fields it keeps. */
  base: string | undefined;
  /** Its skill is still being read: nothing can be typed meanwhile. */
  reading: boolean;
  name: string;
  description: string;
  body: string;
}

/** What the workspace shows: a skill of the library, a new one being written, or why neither. */
export type SkillView =
  | { kind: "loading" }
  | { kind: "missing" }
  | {
      kind: "skill";
      entry: LibrarySkill;
      /** Its `SKILL.md`; undefined for a team's, which can't be read here. */
      text: Read<string> | undefined;
      /** The person's own skill as the editor has it; undefined for any other. */
      composer: Composer | undefined;
    }
  | { kind: "new"; composer: Composer };

/** What the person can do with a skill from its workspace, each asked of core by the page. */
export interface SkillActions {
  onShare: (skill: ListedSkill, audience: SkillAudienceAsked) => void;
  onRemove: (name: string) => void;
  onRetire: (name: string, audience: SkillAudienceAsked) => void;
  onAccept: (proposal: SkillProposal) => void;
  onDismiss: (proposal: SkillProposal) => void;
  onApprove: (request: SkillShareRequest) => void;
  onDecline: (request: SkillShareRequest) => void;
  onCompose: (composer: Composer) => void;
  onSave: (composer: Composer) => void;
  /** Leaves the editor: what was typed goes. */
  onCancel: () => void;
  /** Starts a question in Grasp's chat with the skill `name`; none where the chat isn't on the page. */
  onTryInChat?: ((name: string) => void) | undefined;
}

/** A share of a skill that waits: of its current text, or of an older one a new ask replaces. */
type Waiting = "current" | "replaceable";

/** The key of a skill's shares for an audience: its name, and whom for. */
const waitingKey = (name: string, audience: SkillShareAudience): string =>
  audience.kind === "company"
    ? `company ${name}`
    : `team:${audience.team.id} ${name}`;

/** Of each of the person's skills and audiences with a share that waits: which kind. */
const waitingOf = (shares: readonly OwnSkillShare[]): Map<string, Waiting> =>
  new Map(
    shares
      .filter(({ status }) => status === "pending")
      .map(({ name, audience, outdated }): [string, Waiting] => [
        waitingKey(name, audience),
        outdated ? "replaceable" : "current",
      ])
  );

/** A team's name, or its ID once the team is gone. */
const teamName = (team: { id: string; name: string | null }): string =>
  team.name ?? team.id;

const styles = stylex.create({
  // What the page says of the skill above its instructions, and below them.
  lead: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    marginBlockEnd: space["10"],
  },
  when: {
    margin: 0,
    marginBlockStart: space["4"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  whenWords: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    color: colors.foreground,
  },
  hint: {
    margin: 0,
    fontFamily: font.mono,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.subtleForeground,
  },
  // A field written on the page as its words: no box, the caret shows it.
  field: {
    boxSizing: "border-box",
    width: "100%",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    outline: "none",
    "::placeholder": { color: colors.subtleForeground },
  },
  // A field as tall as its words.
  grows: { resize: "none", fieldSizing: "content" },
  foot: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    marginBlockStart: space["8"],
  },
  // A failure, above the page, at its measure.
  said: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "46rem",
    marginInline: "auto",
    paddingBlockStart: space["6"],
    paddingInline: space["6"],
  },
  // The inspector's groups.
  stack: { display: "flex", flexDirection: "column", gap: space["6"] },
  group: { display: "flex", flexDirection: "column", gap: space["2"] },
  start: { alignSelf: "flex-start" },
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
const InUseLine = ({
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

/** What a proposed skill rests on, in a whole sentence. */
const Basis = ({ proposal }: { proposal: SkillProposal }) => {
  const { t } = useLingui();
  const workflow = proposal.basis.workflow.name;
  const { version } = proposal.basis;
  const count = proposal.basis.runs.length;
  const [latest] = proposal.basis.runs;
  const ended = latest === undefined ? "" : formatDate(latest.endedAt);
  return t`${plural(count, {
    one: `From your last run of ${workflow}, version ${version}, which succeeded on ${ended}.`,
    other: `From your last # runs of ${workflow}, version ${version}, which all succeeded, the latest on ${ended}.`,
  })}`;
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

/** One of the inspector's groups: its heading, and what it holds. */
const Group = ({
  title,
  children,
}: {
  title: ReactNode;
  children: ReactNode;
}) => {
  const heading = useId();
  return (
    <section aria-labelledby={heading} {...stylex.props(styles.group)}>
      <Heading id={heading} level={3} size="2xs">
        {title}
      </Heading>
      {children}
    </section>
  );
};

/** The key of a share: its skill, and whom for. */
const shareKey = (share: OwnSkillShare) =>
  waitingKey(share.name, share.audience);

/** The person's shares of their skill `name`: the newest one for each audience, where it stands. */
const SharesOf = ({
  name,
  shares,
}: {
  name: string;
  shares: readonly OwnSkillShare[];
}) => {
  // Newest first: the first of each audience is its newest.
  const newest = shares
    .filter((share) => share.name === name)
    .filter(
      (share, index, all) =>
        all.findIndex((each) => shareKey(each) === shareKey(share)) === index
    );
  if (newest.length === 0) {
    return null;
  }
  return (
    <Group title={<Trans>Shares</Trans>}>
      {newest.map((share) => (
        <div key={share.id} {...stylex.props(styles.group)}>
          <Text color="muted" size="sm">
            <ShareAudience audience={share.audience} />
            {" · "}
            {formatDate(share.requestedAt)}
          </Text>
          <ShareStatus live={share.inUse} share={share} />
        </div>
      ))}
    </Group>
  );
};

/** A connection a skill needs, by the name its company goes by where the product knows it. */
const connectionName = (id: string): string =>
  skillBrandOf({ name: "", connections: [id] })?.name ?? id;

/** What a skill needs and what it uses, in a few quiet words; nothing when nothing. */
const Needs = ({
  requires,
}: {
  requires: { connections: string[]; tools: string[] };
}) => {
  const connections = formatList(requires.connections.map(connectionName));
  const tools = formatList(requires.tools);
  if (requires.connections.length === 0 && requires.tools.length === 0) {
    return null;
  }
  return (
    <Text color="muted" size="sm">
      {requires.connections.length === 0 ? null : (
        <Trans>Needs {connections}</Trans>
      )}
      {requires.connections.length > 0 && requires.tools.length > 0
        ? " · "
        : null}
      {requires.tools.length === 0 ? null : <Trans>Uses {tools}</Trans>}
    </Text>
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

/** What a skill says, as its page draws it. */
interface Said {
  description: string | null;
  body: string;
  requires: { connections: string[]; tools: string[] };
}

/** When Grasp uses a skill, as its page says it: its own words, or what every skill is for. */
const WhenLine = ({ description }: { description: string | null }) =>
  description === null || description === "" ? (
    <Trans>How things are done here. It never grants access.</Trans>
  ) : (
    description
  );

/**
 * A skill's page to read: its title in the serif, when Grasp uses it, its
 * instructions as the document, and what it needs at its foot.
 */
const SkillPage = ({
  title,
  said,
  note,
}: {
  title: string;
  said: Said;
  note?: ReactNode;
}) => {
  const { t } = useLingui();
  const { description, body, requires } = said;
  return (
    <ArtifactPage>
      <header {...stylex.props(styles.lead)}>
        <DocumentTitle
          ariaLabel={t`Skill name`}
          editable={false}
          placeholder={t`Untitled skill`}
          value={title}
        />
        <p {...stylex.props(styles.when)}>
          <Trans>When Grasp uses this</Trans>
        </p>
        <p {...stylex.props(styles.whenWords)}>
          <WhenLine description={description} />
        </p>
      </header>
      {body.trim() === "" ? null : (
        <DocumentEditor
          ariaLabel={t`Instructions`}
          editable={false}
          value={body}
        />
      )}
      <div {...stylex.props(styles.foot)}>
        {body.trim() === "" && note === undefined ? (
          <Text color="muted" size="sm">
            <Trans>This skill has no instructions yet.</Trans>
          </Text>
        ) : null}
        {note}
        <Needs requires={requires} />
      </div>
    </ArtifactPage>
  );
};

/** A skill the person can't write, as it is saved; while it is read, or when it couldn't be, says so. */
const Preview = ({
  entry,
  text,
}: {
  entry: LibrarySkill | undefined;
  text: Read<string> | undefined;
}) => {
  const { t } = useLingui();
  const title = entry === undefined ? "" : skillTitleOf(nameOf(entry));
  if (entry?.kind === "team") {
    return (
      <SkillPage
        note={
          <Text color="muted" size="sm">
            <Trans>
              The instructions of a team&apos;s skill can&apos;t be opened here
              yet. Its members&apos; agents use them.
            </Trans>
          </Text>
        }
        said={{
          description: entry.skill.description,
          body: "",
          requires: { connections: [], tools: [] },
        }}
        title={title}
      />
    );
  }
  if (text === undefined || text.state === "loading") {
    return <ArtifactLoading label={t`Reading the instructions…`} />;
  }
  if (text.state === "refused") {
    return (
      <ArtifactError>
        <ErrorText>{text.message}</ErrorText>
      </ArtifactError>
    );
  }
  const doc = parseSkillDoc(text.data);
  const listed = entry === undefined ? null : listedOf(entry);
  return (
    <SkillPage
      said={{
        description: doc.description === "" ? listed : doc.description,
        body: doc.body,
        requires: doc.requires,
      }}
      title={title}
    />
  );
};

/** The name a skill is saved under: a hyphen typed last waits for the next word, and goes when saved. */
const finalNameOf = (composer: Composer): string =>
  composer.name.replace(/-+$/u, "");

/** Whether the editor's skill can be saved as it stands. */
const savable = (composer: Composer): boolean =>
  isSkillName(finalNameOf(composer)) && composer.description.trim() !== "";

/** Whether the person's own skill, as the editor has it, differs from the `saved` text. */
const changedFrom = (
  composer: Composer,
  saved: string | undefined
): boolean => {
  if (composer.editing === null || saved === undefined) {
    return false;
  }
  const doc = parseSkillDoc(saved);
  return composer.description !== doc.description || composer.body !== doc.body;
};

/**
 * The page of a skill the person writes, written in place as a document:
 * its name as the serif title (a new skill's; one saved keeps its name;
 * Enter goes on to when Grasp uses it), when Grasp uses it underneath, and
 * its instructions in the document editor, never YAML, with Grasp's
 * writing help.
 */
const Writer = ({
  composer,
  busy,
  on,
  ai,
  handle,
  fullWidth,
}: {
  composer: Composer;
  busy: boolean;
  on: SkillActions;
  ai: DocumentAi;
  handle: DocumentEditorHandle;
  /** The column runs the canvas's whole width (the ribbon's Full width). */
  fullWidth: boolean;
}) => {
  const { t } = useLingui();
  const when = useId();
  const whenField = useRef<HTMLTextAreaElement>(null);
  /** The title as typed, which the name is made of. */
  const [typed, setTyped] = useState<string>();
  const held = busy || composer.reading;
  const creating = composer.editing === null;
  const finalName = finalNameOf(composer);
  const change = (fields: Partial<Composer>) => {
    on.onCompose({ ...composer, ...fields });
  };
  // What was typed, while the name is still made of it; else the name as people read it.
  const title =
    typed !== undefined && typedSkillName(typed) === composer.name
      ? typed
      : skillTitleOf(composer.name);
  let named: ReactNode = null;
  if (creating && finalName !== "") {
    named = isSkillName(finalName) ? (
      <p {...stylex.props(styles.hint)}>
        <Trans>Saved as {finalName}</Trans>
      </p>
    ) : (
      <ErrorText>{t`Use letters and digits in the name.`}</ErrorText>
    );
  }
  return (
    <ArtifactPage fullWidth={fullWidth}>
      <div {...stylex.props(styles.lead)}>
        <DocumentTitle
          ariaLabel={t`Skill name`}
          disabled={held}
          editable
          onBlur={() => {
            change({ name: finalName });
          }}
          onChange={(next) => {
            setTyped(next);
            change({ name: typedSkillName(next) });
          }}
          onEnter={() => {
            whenField.current?.focus();
          }}
          placeholder={t`Untitled skill`}
          readOnly={!creating}
          value={title}
        />
        {named}
        <label htmlFor={when} {...stylex.props(styles.when)}>
          <Trans>When Grasp uses this</Trans>
        </label>
        <textarea
          disabled={held}
          id={when}
          onChange={(event) => {
            change({ description: event.target.value });
          }}
          placeholder={t`When to use it, in one sentence.`}
          ref={whenField}
          rows={1}
          value={composer.description}
          {...stylex.props(styles.whenWords, styles.field, styles.grows)}
        />
      </div>
      {composer.reading ? (
        <Text color="muted" size="sm">
          <Trans>Reading the skill…</Trans>
        </Text>
      ) : (
        <DocumentEditor
          ai={ai}
          ariaLabel={t`Instructions`}
          documentTitle={title}
          handle={handle}
          onValueChange={(body) => {
            change({ body });
          }}
          placeholder={t`Write the steps. Type / for headings, lists, tables and more.`}
          value={composer.body}
        />
      )}
      <div {...stylex.props(styles.foot)}>
        <Needs requires={parseSkillDoc(composer.base ?? "").requires} />
      </div>
    </ArtifactPage>
  );
};

/** Whether the person may retire `entry`, a company's or a team's skill in use. */
const retirable = (entry: LibrarySkill, admin: boolean): boolean => {
  if (entry.kind === "company") {
    return (
      admin && entry.skill.version !== null && entry.skill.onItsWay === null
    );
  }
  return (
    entry.kind === "team" &&
    entry.skill.decided &&
    entry.skill.onItsWay !== "retirement"
  );
};

/** A quiet pill in the skill's tab. */
const pill = (words: string, variant: "warning" | "secondary") => (
  <Badge size="sm" variant={variant}>
    {words}
  </Badge>
);

/** A skill's badge in its tab: where it stands, or its version past the first. */
const badgeOf = (entry: LibrarySkill | undefined, i18n: I18n): ReactNode => {
  if (entry === undefined) {
    return pill(
      i18n._(msg({ message: "Draft", context: "a skill" })),
      "warning"
    );
  }
  if (entry.kind === "proposal") {
    return pill(
      i18n._(msg({ message: "Proposed", context: "a skill" })),
      "warning"
    );
  }
  if (entry.kind === "request") {
    return pill(i18n._(msg`Pending approval`), "warning");
  }
  if (entry.kind !== "own" && entry.skill.version === null) {
    return pill(i18n._(msg`Not added yet`), "warning");
  }
  if (entry.kind !== "own" && entry.skill.onItsWay === "retirement") {
    return pill(i18n._(msg`Retiring`), "secondary");
  }
  const { version } = entry.skill;
  return version !== null && version > 1
    ? pill(
        i18n._(
          msg({ message: `v${version}`, context: "a skill's version, short" })
        ),
        "secondary"
      )
    : undefined;
};

/** What asks before it is done: deleting the person's skill, or retiring a shared one. */
type Confirming = "remove" | "retire";

/** Asks before something that can't be undone, as `confirming` says. */
const Confirm = ({
  entry,
  confirming,
  onOpenChange,
  on,
}: {
  entry: LibrarySkill;
  confirming: Confirming | undefined;
  onOpenChange: (open: boolean) => void;
  on: SkillActions;
}) => {
  const { t } = useLingui();
  const title = skillTitleOf(nameOf(entry));
  let words: {
    title: string;
    description: string;
    confirm: string;
    run: () => void;
  } | null = null;
  if (confirming === "remove" && entry.kind === "own") {
    const { name } = entry.skill;
    words = {
      title: t`Delete ${title}?`,
      description: t`${title} and every version of it are deleted for good, with a share of it that waits. You can't use its name again.`,
      confirm: t`Delete for good`,
      run: () => {
        on.onRemove(name);
      },
    };
  } else if (confirming === "retire" && entry.kind === "company") {
    const { name } = entry.skill;
    words = {
      title: t`Retire ${title}?`,
      description: t`Nobody's agents use ${title} from then on. Its versions stay as history, and a new approved share of its name brings it back.`,
      confirm: t`Retire`,
      run: () => {
        on.onRetire(name, "company");
      },
    };
  } else if (confirming === "retire" && entry.kind === "team") {
    const { name, team: owner } = entry.skill;
    const team = teamName(owner);
    words = {
      title: t`Retire ${title} for ${team}?`,
      description: t`The agents of ${team}'s members no longer use ${title}. Its versions stay as history, and a new approved share of its name with the team brings it back.`,
      confirm: t`Retire`,
      run: () => {
        on.onRetire(name, { team: owner.id });
      },
    };
  }
  return (
    <AlertDialog onOpenChange={onOpenChange} open={words !== null}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{words?.title}</AlertDialogTitle>
          <AlertDialogDescription>{words?.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel />
          <AlertDialogAction
            onClick={() => {
              words?.run();
            }}
            variant="destructive"
          >
            {words?.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/** Sharing the person's own skill: with the company, and with each of their teams, as each share stands. */
const shareItemsOf = ({
  skill,
  shares,
  teams,
  busy,
  on,
  i18n,
}: {
  skill: ListedSkill;
  shares: readonly OwnSkillShare[];
  teams: readonly SkillTeam[];
  busy: boolean;
  on: SkillActions;
  i18n: I18n;
}): DropdownMenuMoreItem[] => {
  const waiting = waitingOf(shares);
  const company = waiting.get(waitingKey(skill.name, { kind: "company" }));
  return [
    {
      label: {
        current: i18n._(msg`Waiting for an admin`),
        replaceable: i18n._(msg`Share this version instead`),
        none: i18n._(msg`Share with the company`),
      }[company ?? "none"],
      icon: ShareIcon,
      disabled: busy || company === "current",
      onSelect: () => {
        on.onShare(skill, "company");
      },
    },
    ...teams.map((team) => {
      const teamWaits =
        waiting.get(
          waitingKey(skill.name, {
            kind: "team",
            team: { id: team.id, name: null },
          })
        ) === "current";
      const named = team.name;
      return {
        label: teamWaits
          ? i18n._(msg`Waiting for an admin of ${named}`)
          : i18n._(msg`Share with ${named}`),
        icon: ShareIcon,
        disabled: busy || teamWaits,
        onSelect: () => {
          on.onShare(skill, { team: team.id });
        },
      };
    }),
  ];
};

/** Whom a skill is for, in a few words. */
const ScopeLine = ({ entry }: { entry: LibrarySkill | undefined }) => {
  if (
    entry === undefined ||
    entry.kind === "own" ||
    entry.kind === "proposal"
  ) {
    return <Trans>Only you</Trans>;
  }
  if (entry.kind === "company") {
    return <Trans context="a skill's audience">Company</Trans>;
  }
  if (entry.kind === "team") {
    const team = teamName(entry.skill.team);
    return <Trans>Team {team}</Trans>;
  }
  return <ShareAudience audience={entry.request.audience} />;
};

/** What a skill's audience means: whose agents use it, for Share. */
const AudienceWords = ({ entry }: { entry: LibrarySkill | undefined }) => {
  if (entry === undefined || entry.kind === "own") {
    return (
      <Trans>
        Only your agents use it. Share it for your company&apos;s or a
        team&apos;s agents to use it too; an admin adds it for them.
      </Trans>
    );
  }
  if (entry.kind === "proposal") {
    return <Trans>Proposed to you. Nobody uses it until it is added.</Trans>;
  }
  if (entry.kind === "company") {
    return <Trans>Every agent in your company uses it.</Trans>;
  }
  if (entry.kind === "team") {
    return <Trans>The agents of this team&apos;s members use it.</Trans>;
  }
  return <Trans>An admin decides whether it is added for them.</Trans>;
};

/** Where a skill stands, in a whole sentence. */
const StatusLine = ({ entry }: { entry: LibrarySkill | undefined }) => {
  if (entry === undefined) {
    return <Trans>Not saved yet</Trans>;
  }
  if (entry.kind === "own") {
    const { version } = entry.skill;
    return <Trans>Version {version}, in use</Trans>;
  }
  if (entry.kind === "company") {
    return <InUseLine inUse={entry.skill} team={null} />;
  }
  if (entry.kind === "team") {
    return <InUseLine inUse={entry.skill} team={teamName(entry.skill.team)} />;
  }
  if (entry.kind === "proposal") {
    return <Trans>Proposed to you, not added yet</Trans>;
  }
  return <Trans>Waiting for an admin to approve it</Trans>;
};

/** The inspector: whom the skill is for, where it stands and comes from, and what may be done to it. */
const Details = ({
  entry,
  admin,
  teams,
  shares,
  busy,
  on,
  onConfirm,
}: {
  entry: LibrarySkill | undefined;
  admin: boolean;
  teams: readonly SkillTeam[];
  shares: readonly OwnSkillShare[];
  busy: boolean;
  on: SkillActions;
  onConfirm: (confirming: Confirming) => void;
}) => {
  const { t, i18n } = useLingui();
  const own = entry?.kind === "own" ? entry.skill : undefined;
  let source: ReactNode = null;
  if (entry?.kind === "proposal") {
    source = <Basis proposal={entry.proposal} />;
  } else if (entry?.kind === "request") {
    source = (
      <>
        <AskedBy request={entry.request} /> <Replaces request={entry.request} />
      </>
    );
  }
  return (
    <div {...stylex.props(styles.stack)}>
      <Group title={<Trans>Scope</Trans>}>
        <Text size="sm">
          <ScopeLine entry={entry} />
        </Text>
      </Group>
      <Group title={<Trans>Status</Trans>}>
        <Text size="sm">
          <StatusLine entry={entry} />
        </Text>
      </Group>
      {source === null ? null : (
        <Group title={<Trans>Where it comes from</Trans>}>
          <Text color="muted" size="sm">
            {source}
          </Text>
        </Group>
      )}
      {own === undefined ? null : <SharesOf name={own.name} shares={shares} />}
      {own === undefined ? null : (
        <Group title={<Trans>Share</Trans>}>
          {shareItemsOf({ skill: own, shares, teams, busy, on, i18n }).map(
            (item) => (
              <Button
                disabled={item.disabled}
                key={item.label}
                onClick={() => {
                  item.onSelect?.();
                }}
                size="sm"
                style={styles.start}
                variant="outline"
              >
                <Icon icon={ShareIcon} />
                {item.label}
              </Button>
            )
          )}
        </Group>
      )}
      {own !== undefined || (entry !== undefined && retirable(entry, admin)) ? (
        <Group title={<Trans>Remove</Trans>}>
          <Button
            disabled={busy}
            onClick={() => {
              onConfirm(own === undefined ? "retire" : "remove");
            }}
            size="sm"
            style={styles.start}
            variant="destructive"
          >
            <Icon icon={own === undefined ? ArchiveIcon : TrashIcon} />
            {own === undefined ? t`Retire skill` : t`Delete skill`}
          </Button>
        </Group>
      ) : null}
    </div>
  );
};

/** The bar's actions: what the skill is for, as it stands. */
const Actions = ({
  entry,
  composer,
  changed,
  busy,
  on,
}: {
  entry: LibrarySkill | undefined;
  composer: Composer | undefined;
  /** The person's own skill has changes not saved yet. */
  changed: boolean;
  busy: boolean;
  on: SkillActions;
}) => {
  const { t } = useLingui();
  if (composer !== undefined && (entry === undefined || changed)) {
    const ready = savable(composer) && !busy && !composer.reading;
    const creating = composer.editing === null;
    return (
      <>
        <Button
          onClick={() => {
            on.onCancel();
          }}
          size="sm"
          variant="ghost"
        >
          {creating ? t`Cancel` : t`Discard changes`}
        </Button>
        <Button
          disabled={!ready}
          onClick={() => {
            if (ready) {
              on.onSave({ ...composer, name: finalNameOf(composer) });
            }
          }}
          size="sm"
          variant="default"
        >
          {creating ? t`Create skill` : t`Save`}
        </Button>
      </>
    );
  }
  if (entry === undefined) {
    return null;
  }
  if (entry.kind === "proposal") {
    return (
      <>
        <Button
          disabled={busy}
          onClick={() => {
            on.onDismiss(entry.proposal);
          }}
          size="sm"
          variant="ghost"
        >
          {t({ message: "Dismiss", context: "a skill proposed to you" })}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            on.onAccept(entry.proposal);
          }}
          size="sm"
          variant="default"
        >
          <Icon icon={PlusIcon} />
          {t`Add skill`}
        </Button>
      </>
    );
  }
  if (entry.kind === "request") {
    return (
      <>
        <Button
          disabled={busy}
          onClick={() => {
            on.onDecline(entry.request);
          }}
          size="sm"
          variant="ghost"
        >
          {t`Decline`}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            on.onApprove(entry.request);
          }}
          size="sm"
          variant="default"
        >
          <Icon icon={CheckIcon} />
          {t`Approve`}
        </Button>
      </>
    );
  }
  const { onTryInChat } = on;
  const { name } = entry.skill;
  return onTryInChat === undefined ? null : (
    <Button
      onClick={() => {
        onTryInChat(name);
      }}
      size="sm"
      variant="outline"
    >
      <Icon icon={MessageSquareIcon} />
      {t`Try in chat`}
    </Button>
  );
};

/** Whether the skill is written in place: the person's own, or a new one, once read. */
const writingOf = (view: SkillView): boolean => {
  if (view.kind === "new") {
    return !view.composer.reading;
  }
  return (
    view.kind === "skill" &&
    view.composer !== undefined &&
    !view.composer.reading &&
    view.text?.state !== "refused"
  );
};

/** The skill's instructions as Markdown, for Export: as written now, else as read. */
const instructionsOf = (
  composer: Composer | undefined,
  text: string | undefined
): string | undefined => {
  if (composer !== undefined) {
    return composer.body;
  }
  return text === undefined ? undefined : parseSkillDoc(text).body;
};

/** Share: whose agents use the skill; for the person's own, sharing it on; Try in chat. */
const ShareSkill = ({
  entry,
  shares,
  teams,
  busy,
  on,
}: {
  entry: LibrarySkill | undefined;
  shares: readonly OwnSkillShare[];
  teams: readonly SkillTeam[];
  busy: boolean;
  on: SkillActions;
}) => {
  const { i18n } = useLingui();
  const { onTryInChat } = on;
  const actions =
    entry?.kind === "own"
      ? shareItemsOf({ skill: entry.skill, shares, teams, busy, on, i18n }).map(
          ({ label, disabled, onSelect }) => ({
            label,
            disabled: disabled ?? false,
            onSelect: () => {
              onSelect?.();
            },
          })
        )
      : [];
  const name = entry === undefined ? undefined : nameOf(entry);
  return (
    <SharePopover
      actions={actions}
      audience={<ScopeLine entry={entry} />}
      explanation={<AudienceWords entry={entry} />}
      onOpenInChat={
        onTryInChat === undefined || name === undefined
          ? undefined
          : () => {
              onTryInChat(name);
            }
      }
    />
  );
};

/** The skill's `SKILL.md`, once read: what Download Markdown saves. */
const textOf = (view: SkillView): string | undefined =>
  view.kind === "skill" && view.text?.state === "ready"
    ? view.text.data
    : undefined;

/** The editor's fields, for a skill the person may write: their own, or a new one. */
const composerOfView = (view: SkillView): Composer | undefined =>
  view.kind === "skill" || view.kind === "new" ? view.composer : undefined;

/** The skill's name in the breadcrumb: its title, New skill until one is typed, or Skill while it isn't known. */
const titleOf = (view: SkillView, i18n: I18n): string => {
  if (view.kind === "new") {
    return view.composer.name === ""
      ? i18n._(msg`New skill`)
      : skillTitleOf(view.composer.name);
  }
  return view.kind === "skill"
    ? skillTitleOf(nameOf(view.entry))
    : i18n._(msg`Skill`);
};

/** The "…": Copy link, and what may be done to the skill, each that can't be undone asked first. */
const menuOf = ({
  entry,
  admin,
  shares,
  teams,
  busy,
  on,
  onConfirm,
  i18n,
}: {
  entry: LibrarySkill | undefined;
  admin: boolean;
  shares: readonly OwnSkillShare[];
  teams: readonly SkillTeam[];
  busy: boolean;
  on: SkillActions;
  onConfirm: (confirming: Confirming) => void;
  i18n: I18n;
}): DropdownMenuMoreItem[] => [
  {
    label: i18n._(msg`Copy link`),
    icon: LinkIcon,
    onSelect: () => {
      void copyText(window.location.href);
    },
  },
  ...(entry?.kind === "own"
    ? [
        ...shareItemsOf({ skill: entry.skill, shares, teams, busy, on, i18n }),
        {
          label: i18n._(msg`Delete skill`),
          icon: TrashIcon,
          variant: "destructive" as const,
          disabled: busy,
          onSelect: () => {
            onConfirm("remove");
          },
        },
      ]
    : []),
  ...(entry !== undefined && retirable(entry, admin)
    ? [
        {
          label: i18n._(msg`Retire skill`),
          icon: ArchiveIcon,
          variant: "destructive" as const,
          disabled: busy,
          onSelect: () => {
            onConfirm("retire");
          },
        },
      ]
    : []),
];

/** The skill's mark in the breadcrumb: the tool it works in, once its text says so. */
const TabMark = ({ view }: { view: SkillView }) => {
  const text = textOf(view);
  const composer = composerOfView(view);
  const entry = view.kind === "skill" ? view.entry : undefined;
  return (
    <SkillMark
      connections={
        text === undefined
          ? undefined
          : parseSkillDoc(text).requires.connections
      }
      description={
        entry === undefined ? composer?.description : listedOf(entry)
      }
      name={entry === undefined ? (composer?.name ?? "") : nameOf(entry)}
    />
  );
};

/** The canvas: the skill's page to write or to read, or why neither is there. */
const Canvas = ({
  view,
  busy,
  on,
  ai,
  handle,
  fullWidth,
}: {
  view: SkillView;
  busy: boolean;
  on: SkillActions;
  ai: DocumentAi;
  handle: DocumentEditorHandle;
  fullWidth: boolean;
}) => {
  const { t } = useLingui();
  if (view.kind === "loading") {
    return <ArtifactLoading label={t`Reading the skill…`} />;
  }
  if (view.kind === "missing") {
    return (
      <ArtifactError>
        <Text color="muted" size="sm">
          <Trans>This skill isn&apos;t in your library anymore.</Trans>
        </Text>
      </ArtifactError>
    );
  }
  const text = view.kind === "skill" ? view.text : undefined;
  if (view.composer === undefined) {
    return (
      <Preview
        entry={view.kind === "skill" ? view.entry : undefined}
        text={text}
      />
    );
  }
  if (text?.state === "refused") {
    return (
      <ArtifactError>
        <ErrorText>{text.message}</ErrorText>
      </ArtifactError>
    );
  }
  return (
    <Writer
      ai={ai}
      busy={busy}
      composer={view.composer}
      fullWidth={fullWidth}
      handle={handle}
      on={on}
    />
  );
};

/**
 * One skill in the Artifact workspace (see the file's head). What the page
 * read of it comes in `view`; what may be done to it is asked through `on`.
 */
export const SkillArtifact = ({
  view,
  admin,
  teams,
  shares,
  busy,
  failed,
  on,
  onClose,
  tab,
  newMenu,
}: {
  view: SkillView;
  /** Its tab among the files open. */
  tab: { id: string; kind: "skill" };
  /** `+`: the new skill the page offers. */
  newMenu: readonly DropdownMenuMoreItem[];
  admin: boolean;
  teams: readonly SkillTeam[];
  shares: readonly OwnSkillShare[];
  busy: boolean;
  /** Why core refused what was asked last. */
  failed: string | undefined;
  on: SkillActions;
  onClose: () => void;
}) => {
  const { t, i18n } = useLingui();
  const ai = useDocumentAi();
  // oxlint-disable-next-line react/hook-use-state -- made once, never replaced
  const [handle] = useState(() => new DocumentEditorHandle());
  const [fullWidth, setFullWidth] = useState(false);
  const [details, setDetails] = useState(false);
  const [confirming, setConfirming] = useState<Confirming>();
  const imports = useDocumentImport(handle);
  const entry = view.kind === "skill" ? view.entry : undefined;
  const composer = composerOfView(view);
  const known = view.kind === "skill" || view.kind === "new";
  const name = entry === undefined ? (composer?.name ?? "") : nameOf(entry);
  const text = textOf(view);
  const changed = composer !== undefined && changedFrom(composer, text);
  const writing = writingOf(view);
  const title = titleOf(view, i18n);
  return (
    <>
      <ArtifactWorkspace
        actions={
          <Actions
            busy={busy}
            changed={changed}
            composer={composer}
            entry={entry}
            on={on}
          />
        }
        backLabel={t`Back to skills`}
        badge={known ? badgeOf(entry, i18n) : undefined}
        icon={<TabMark view={view} />}
        inspector={
          known
            ? {
                label: t`Details`,
                open: details,
                onOpenChange: setDetails,
                content: (
                  <Details
                    admin={admin}
                    busy={busy}
                    entry={entry}
                    on={on}
                    onConfirm={setConfirming}
                    shares={shares}
                    teams={teams}
                  />
                ),
              }
            : undefined
        }
        exportMenu={
          <ExportMenu
            document
            markdown={instructionsOf(composer, text)}
            markdownFile={
              text === undefined ? undefined : { name: `${name}.md`, text }
            }
            title={title}
          />
        }
        onClose={onClose}
        overflowMenu={[
          ...(writing ? [imports.item] : []),
          ...menuOf({
            entry,
            admin,
            shares,
            teams,
            busy,
            on,
            onConfirm: setConfirming,
            i18n,
          }),
        ]}
        newMenu={newMenu}
        ribbon={
          writing ? (
            <DocumentRibbon
              fullWidth={fullWidth}
              handle={handle}
              onFullWidthChange={setFullWidth}
            />
          ) : undefined
        }
        searchable
        share={
          known ? (
            <ShareSkill
              busy={busy}
              entry={entry}
              on={on}
              shares={shares}
              teams={teams}
            />
          ) : undefined
        }
        surface="document"
        tab={tab}
        title={title}
      >
        {imports.picker}
        {failed === undefined ? null : (
          <div {...stylex.props(styles.said)}>
            <ErrorText>{failed}</ErrorText>
          </div>
        )}
        <Canvas
          ai={ai}
          busy={busy}
          fullWidth={fullWidth}
          handle={handle}
          on={on}
          view={view}
        />
      </ArtifactWorkspace>
      {entry === undefined ? null : (
        <Confirm
          confirming={confirming}
          entry={entry}
          on={on}
          onOpenChange={(open) => {
            if (!open) {
              setConfirming(undefined);
            }
          }}
        />
      )}
    </>
  );
};
