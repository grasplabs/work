import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Button } from "@grasp-os/ui/components/button";
import { Combobox } from "@grasp-os/ui/components/combobox";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Icon, UsersIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

// Whom something is shared with, as #2503's Share access drew it, on
// Damsko's parts: the add row on top (who, from the people and teams the
// page offers; the role to give; Add), then each member with
// their role at the row's end, a quiet Select whose last choice takes them
// away. Damsko's own share dialog (blocks/share-dialog-01) is a whole
// Dialog: this is the list it holds, for Sharing's settings and Share's
// dialog alike (sharing.tsx). Several can be picked at once, each a chip
// in the field, and Add gives them all the level chosen.

/** Someone, or something, who can be given access. */
export interface ShareCandidate {
  /** What `onAdd` receives; a member's own id once added. */
  id: string;
  name: string;
  kind: "person" | "team";
  /** A quiet second line, typed into too: a namesake's hint, "Guest". */
  note?: string;
}

/** Someone who has access, at a level. */
export interface ShareMember {
  id: string;
  name: string;
  note?: string;
  kind: "person" | "group";
  /** Their level: one of the levels' values. */
  level: string;
}

/** One level of access ("User"). */
export interface ShareLevel {
  value: string;
  label: string;
}

// Narrow enough that the field would be cut to a few letters beside its
// level and Add: a phone's dialog, not a desktop one.
const NARROW = "@container (width < 24rem)";

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    containerType: "inline-size",
  },
  // The field, its level, Add; on a narrow column the field takes a line of its own.
  add: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) auto auto",
      [NARROW]: "minmax(0, 1fr) auto",
    },
    gridTemplateAreas: {
      default: '"who level go"',
      [NARROW]: '"who who" "level go"',
    },
    gap: space[2],
    alignItems: "start",
  },
  who: { gridArea: "who", minWidth: 0 },
  level: { gridArea: "level", minWidth: 0 },
  go: { gridArea: "go" },
  rows: {
    display: "flex",
    flexDirection: "column",
    gap: space[1],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // Its room under the add row comes with its first member.
  some: { marginBlockStart: space[4] },
  row: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space[3],
    minHeight: size.controlLg,
  },
  // A team's face: its icon in a round the size of a small avatar.
  tile: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: size.avatarSm,
    height: size.avatarSm,
    borderRadius: radius.full,
    // A veil, so it stands out on a page's card and in Share's dialog alike.
    backgroundColor: colors.accent,
    color: colors.mutedForeground,
  },
  words: { display: "flex", flexDirection: "column", minWidth: 0 },
  name: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  note: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
  },
  failed: {
    gridColumn: "1 / -1",
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.destructive,
  },
});

// A choice in a row's levels that is not a level: it takes the member away.
const REMOVE = "\u0000remove";

/** A member's face: a person's initials, or a team's icon. */
const Face = ({ kind, name }: { kind: ShareMember["kind"]; name: string }) =>
  kind === "person" ? (
    <Avatar decorative name={name} size="sm">
      <AvatarFallback />
    </Avatar>
  ) : (
    <span aria-hidden="true" {...stylex.props(styles.tile)}>
      <Icon icon={UsersIcon} />
    </span>
  );

/**
 * A candidate's face in the list and in its chip: an Avatar, which the
 * chip draws at its own line's size; a team's icon in it.
 * The decision's people picker draws its people and teams with it too.
 */
export const choiceFace = (
  candidate: Pick<ShareCandidate, "name" | "kind">
) => (
  <Avatar decorative name={candidate.name} size="xs">
    <AvatarFallback>
      {candidate.kind === "person" ? undefined : <Icon icon={UsersIcon} />}
    </AvatarFallback>
  </Avatar>
);

/** An option's line under its name, when it has one. */
const describedBy = (line: string | undefined) =>
  line === undefined ? {} : { description: line };

/** Whether the page's work finished without throwing or rejecting. */
const settles = async (work: () => unknown): Promise<boolean> => {
  try {
    await work();
    return true;
  } catch {
    return false;
  }
};

/** The add row: who, the level to give, and Add. */
const AddRow = ({
  candidates,
  members,
  levels,
  failedLabel,
  onAdd,
}: {
  candidates: readonly ShareCandidate[];
  members: readonly ShareMember[];
  levels: readonly ShareLevel[];
  failedLabel: string;
  onAdd: (ids: string[], level: string) => unknown;
}) => {
  const { t } = useLingui();
  const [picked, setPicked] = useState<string[]>([]);
  const [level, setLevel] = useState(levels[0]?.value ?? "");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const has = new Set(members.map(({ id }) => id));
  // Who got access since they were picked is listed under it: of several
  // added at once, only those who didn't are left to try again.
  const left = picked.filter((id) => !has.has(id));
  const find = t`Add people or teams`;
  const hasAccess = t`Has access`;
  const add = async (): Promise<void> => {
    setBusy(true);
    setFailed(false);
    const ok = await settles(() => onAdd(left, level));
    setBusy(false);
    setFailed(!ok);
    if (ok) {
      setPicked([]);
    }
  };
  return (
    <div {...stylex.props(styles.add)}>
      <Combobox
        aria-label={find}
        multiple
        items={candidates.map((candidate) => ({
          value: candidate.id,
          label: candidate.name,
          disabled: has.has(candidate.id),
          media: choiceFace(candidate),
          // Who has it already is marked, not offered again.
          ...describedBy(has.has(candidate.id) ? hasAccess : candidate.note),
          ...(candidate.note === undefined
            ? {}
            : { keywords: [candidate.note] }),
        }))}
        onValueChange={(value) => {
          setPicked(value);
        }}
        placeholder={find}
        style={styles.who}
        value={left}
      />
      <Select
        items={[...levels]}
        onValueChange={(value: string | null) => {
          if (value !== null) {
            setLevel(value);
          }
        }}
        value={level}
      >
        <SelectTrigger
          aria-label={t`Access for who you add`}
          style={styles.level}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent />
      </Select>
      <Button
        disabled={left.length === 0 || busy}
        onClick={() => {
          void add();
        }}
        style={styles.go}
      >
        {t`Add`}
      </Button>
      {failed ? (
        <p role="alert" {...stylex.props(styles.failed)}>
          {failedLabel}
        </p>
      ) : null}
    </div>
  );
};

/** One who has access: face, name and note, and the level, whose last choice takes them away. */
const Row = ({
  member,
  levels,
  onLevelChange,
  onRemove,
}: {
  member: ShareMember;
  levels: readonly ShareLevel[];
  onLevelChange: (id: string, level: string) => void;
  onRemove: (id: string) => void;
}) => {
  const { t } = useLingui();
  const { name } = member;
  return (
    <li data-share-member={member.id} {...stylex.props(styles.row)}>
      <Face kind={member.kind} name={name} />
      <span {...stylex.props(styles.words)}>
        <span {...stylex.props(styles.name)}>{name}</span>
        {member.note === undefined ? null : (
          <span {...stylex.props(styles.note)}>{member.note}</span>
        )}
      </span>
      <Select
        items={[
          ...levels,
          { type: "separator" },
          { value: REMOVE, label: t`Remove` },
        ]}
        onValueChange={(value: string | null) => {
          if (value === REMOVE) {
            onRemove(member.id);
          } else if (value !== null) {
            onLevelChange(member.id, value);
          }
        }}
        value={member.level}
      >
        <SelectTrigger
          aria-label={t`Access for ${name}`}
          size="sm"
          variant="ghost"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent />
      </Select>
    </li>
  );
};

/** Who has access and the add row over them: Sharing's list, and Share's dialog's. */
export const ShareAccess = ({
  candidates,
  members,
  levels,
  listLabel,
  failedLabel,
  onAdd,
  onLevelChange,
  onRemove,
}: {
  candidates: readonly ShareCandidate[];
  members: readonly ShareMember[];
  levels: readonly ShareLevel[];
  /** The list's name, for a screen reader. */
  listLabel: string;
  /** Said under the add row when adding failed. */
  failedLabel: string;
  /** Adds who was picked at the level chosen; a rejection says `failedLabel`. */
  onAdd: (ids: string[], level: string) => unknown;
  onLevelChange: (id: string, level: string) => void;
  onRemove: (id: string) => void;
}) => (
  <div {...stylex.props(styles.root)}>
    <AddRow
      candidates={candidates}
      failedLabel={failedLabel}
      levels={levels}
      members={members}
      onAdd={onAdd}
    />
    {/* Always there, empty too, as #2503's: who has it is a list of none
        before anyone is added. */}
    <ul
      aria-label={listLabel}
      {...stylex.props(styles.rows, members.length > 0 && styles.some)}
    >
      {members.map((member) => (
        <Row
          key={member.id}
          levels={levels}
          member={member}
          onLevelChange={onLevelChange}
          onRemove={onRemove}
        />
      ))}
    </ul>
  </div>
);
