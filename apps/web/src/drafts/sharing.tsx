import type { Identity } from "@grasp-os/shared/rpc";
import type { ChatSubject, ChatSubjectKind } from "@grasp-os/shared/subject";
import type {
  MemberRole,
  ShareCandidates,
  SubjectMember,
  SubjectMemberRef,
  SubjectMembersApi,
} from "@grasp-os/shared/subject-members";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, UsersIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { Fragment, useState } from "react";

import { useCoreRead, useHeldCoreRead } from "../apps/use-core-read.ts";
import { changeThenRefresh } from "../core/change-then-refresh.ts";
import type { Session } from "../core/core.ts";
import { fewAtOnce } from "../core/few-at-once.ts";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { roleLabel } from "../labels.ts";
import { usePeopleApart } from "../people/people-apart.ts";
import type { PeopleApart } from "../people/people-apart.ts";
import { ShareAccess } from "./share-access.tsx";
import type { ShareCandidate } from "./share-access.tsx";

// Whom an App or a workflow is shared with besides its owner and the
// admins, as a user or a builder: its Sharing settings, and Share in its
// bar (share-with-team.tsx), on Share access (share-access.tsx): each
// member with their role at the row's end, and a picker of the people and
// teams core offers to add. Taking someone off asks first. Both kinds give their members alike (`apps.members`,
// `workflowResources.members`), named by core; whom to share with comes
// from their `candidates`, the organization's people and teams by name,
// for whoever may share it, as a builder isn't an admin and can't list the
// organization's members. Core checks every change and records it in the
// audit log.

/** The members of `kind`'s subjects, over `session`. */
const membersOf = (
  session: Session,
  kind: ChatSubjectKind
): SubjectMembersApi =>
  kind === "app" ? session.apps.members : session.workflowResources.members;

/**
 * Whom something is shared with, as a page read it: undefined while it is
 * read; `reading`, an earlier read, held while it is read again.
 */
export type MembersRead =
  | (Loaded<SubjectMember[]> & { reading?: boolean })
  | undefined;

/** Whom `subject` is shared with. */
const readMembers = async (
  session: Session,
  { kind, id }: ChatSubject
): Promise<SubjectMember[]> => await membersOf(session, kind).list(id);

/**
 * The read of whom `subject` is shared with, read again each time it is
 * shared from the page, or asked for again (`shares`, one more each time),
 * the last one held while it is, and marked so; none to read without a subject (someone it isn't read
 * for). Undefined while it is read with none held, the first time or after
 * one that failed: a failure is never held as if nobody had it, nor over
 * the read that tries again.
 */
export const useMembersRead = (
  subject: ChatSubject | undefined,
  shares = 0
): MembersRead => {
  const scope =
    subject === undefined ? "none" : `${subject.kind}:${subject.id}`;
  const { loaded, current } = useHeldCoreRead(
    `${scope}/${shares}`,
    async (session) =>
      subject === undefined ? [] : await readMembers(session, subject),
    scope
  );
  if (current) {
    return loaded;
  }
  return loaded?.state === "ready" ? { ...loaded, reading: true } : undefined;
};

/** Whom it is shared with, once known: undefined while it is read, or when it couldn't be. */
export const membersKnown = (
  read: MembersRead
): readonly SubjectMember[] | undefined =>
  read?.state === "ready" ? read.data : undefined;

/**
 * Who uses it by name, as its status says it: the teams and people it is
 * shared with, those with a name the person may read.
 */
export const memberNames = (members: readonly SubjectMember[]): string[] =>
  members.flatMap(({ name }) => (name === null ? [] : [name]));

/** How a member is named: a team says so. */
interface MemberWords {
  team: (name: string) => string;
  /** Marks a guest, someone from outside the company, wherever they are listed. */
  guest: string;
}

/** Who `member` is, in words: a person told apart from a namesake. */
const memberName = (
  member: SubjectMember,
  words: MemberWords,
  apart: PeopleApart
) => {
  const name = member.name ?? member.id;
  return member.type === "team"
    ? words.team(name)
    : apart.named({ id: member.id, name });
};

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: space[3] },
  bare: { display: "grid", rowGap: space[4], minWidth: 0 },
});

/** The roles to give, from least to most. */
const roles: readonly MemberRole[] = ["user", "builder"];

/** Whom a member is: a person's face, or a team's mark. */
const Mark = ({
  type,
  name,
}: {
  type: SubjectMemberRef["type"];
  name: string;
}) => {
  if (type === "person") {
    return (
      <Avatar decorative name={name} size="xs">
        <AvatarFallback />
      </Avatar>
    );
  }
  return <Icon icon={UsersIcon} />;
};

/** The words that say a member's kind, in the page's language. */
const useMemberWords = (): MemberWords => {
  const { t } = useLingui();
  return {
    team: (team) => t`${team} (team)`,
    guest: t`Guest`,
  };
};

/** A member's or a candidate's key: its kind and its ID, as Share access knows them. */
const keyOf = ({ type, id }: SubjectMemberRef): string => `${type}:${id}`;

/** The member a key names, back from Share access. */
const refOf = (key: string): SubjectMemberRef | undefined => {
  const [type, ...rest] = key.split(":");
  const id = rest.join(":");
  return type === "person" || type === "team" ? { type, id } : undefined;
};

/** Everyone it can be shared with, as Share access offers them. */
const candidatesOf = (
  offered: ShareCandidates,
  owner: string,
  apart: PeopleApart,
  words: MemberWords
): ShareCandidate[] => [
  // Never the owner, who needs no share.
  ...offered.people
    .filter(({ id }) => id !== owner)
    .map((person) => {
      const note = person.guest === true ? words.guest : apart.hint(person);
      return {
        id: keyOf({ type: "person", id: person.id }),
        name: person.name,
        kind: "person" as const,
        ...(note === undefined ? {} : { note }),
      };
    }),
  ...offered.teams.map((team) => ({
    id: keyOf({ type: "team", id: team.id }),
    name: words.team(team.name),
    kind: "team" as const,
  })),
];

/** Current access, without controls for granting or changing roles. */
const MemberList = ({
  members,
  named,
  onRemove,
}: {
  members: readonly SubjectMember[];
  named: (member: SubjectMember) => string;
  onRemove?: (member: SubjectMember) => void;
}) => {
  const { t } = useLingui();
  return members.length === 0 ? null : (
    <ItemGroup aria-label={t`Shared with`}>
      {members.map((member, at) => {
        const name = named(member);
        return (
          <Fragment key={keyOf(member)}>
            {at === 0 ? null : <ItemSeparator />}
            <Item size="sm">
              <ItemMedia>
                <Mark name={member.name ?? name} type={member.type} />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{name}</ItemTitle>
                {member.guest === true ? (
                  <Text color="muted" size="sm">{t`Guest`}</Text>
                ) : null}
              </ItemContent>
              <ItemActions>
                <Text as="span" color="muted" size="sm">
                  {roleLabel(member.role)}
                </Text>
                {onRemove === undefined ? null : (
                  <Button
                    aria-label={t`Remove ${name}`}
                    onClick={() => {
                      onRemove(member);
                    }}
                    size="sm"
                    variant="outline"
                  >
                    {t`Remove`}
                  </Button>
                )}
              </ItemActions>
            </Item>
          </Fragment>
        );
      })}
    </ItemGroup>
  );
};

interface SharedMembers {
  subject: ChatSubject;
  /** Its owner, who needs no share and isn't offered. */
  owner: string;
  members: readonly SubjectMember[];
  named: (member: SubjectMember) => string;
}

/** Only the editor needs a session to read whom to offer. */
const SharePicker = ({
  subject,
  owner,
  members,
  named,
  change,
  onRemove,
}: SharedMembers & {
  change: (
    action: (members: SubjectMembersApi) => Promise<unknown>
  ) => Promise<boolean>;
  onRemove: (member: SubjectMember | undefined) => void;
}) => {
  const { t } = useLingui();
  const words = useMemberWords();
  const offered = useCoreRead(
    `${subject.kind}:${subject.id}`,
    async (session) =>
      await membersOf(session, subject.kind).candidates(subject.id)
  );
  // Everyone in the organization, so someone is told apart from a
  // namesake it is shared with already, or its owner.
  const apart = usePeopleApart(
    offered?.state === "ready" ? offered.data.people : []
  );
  return (
    <>
      <ShareAccess
        candidates={
          offered?.state === "ready"
            ? candidatesOf(offered.data, owner, apart, words)
            : []
        }
        failedLabel={t`Couldn't share`}
        levels={roles.map((role) => ({
          value: role,
          label: roleLabel(role),
        }))}
        listLabel={t`Shared with`}
        members={members.map((member) => ({
          id: keyOf(member),
          name: named(member),
          ...(member.guest === true ? { note: words.guest } : {}),
          kind: member.type === "team" ? ("group" as const) : member.type,
          level: member.role,
        }))}
        onAdd={async (ids, level) => {
          const role = roles.find((each) => each === level) ?? "user";
          const refs = ids.flatMap((id) => {
            const ref = refOf(id);
            return ref === undefined ? [] : [ref];
          });
          const done = await change(async (api) => {
            const share = async (ref: SubjectMemberRef) =>
              await api.add(subject.id, { ...ref, role });
            if (subject.kind === "app") {
              await fewAtOnce(refs, share);
              return;
            }
            for (const ref of refs) {
              // oxlint-disable-next-line no-await-in-loop -- each share of a workflow is checked against the one before
              await share(ref);
            }
          });
          if (!done) {
            throw new Error("Not shared.");
          }
        }}
        onLevelChange={(id, level) => {
          const ref = refOf(id);
          const role = roles.find((each) => each === level);
          if (ref !== undefined && role !== undefined) {
            void change(
              async (api) => await api.add(subject.id, { ...ref, role })
            );
          }
        }}
        onRemove={(id) => {
          onRemove(members.find((member) => keyOf(member) === id));
        }}
      />
      {offered !== undefined && offered.state !== "ready" ? (
        <Alert variant="destructive">
          <AlertTitle>{t`Who to share with couldn't be read. Try again in a moment.`}</AlertTitle>
        </Alert>
      ) : null}
    </>
  );
};

/** The editor and the remove-only list share the same confirmation. */
const ShareWith = ({
  removeOnly = false,
  subject,
  owner,
  members,
  named,
  onChanged,
}: SharedMembers & {
  removeOnly?: boolean;
  /** Told whom it is shared with may have changed, to read it again. */
  onChanged: () => void;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { failure, run } = useCoreAction();
  const [removing, setRemoving] = useState<SubjectMember>();
  const change = async (
    action: (members: SubjectMembersApi) => Promise<unknown>
  ): Promise<boolean> => {
    let done = false;
    await run(async (session) => {
      await changeThenRefresh(
        async () => {
          await action(membersOf(session, subject.kind));
          done = true;
        },
        async () => {
          await router.invalidate({ sync: true });
        }
      );
    });
    // Whatever came of it: of several shared at once, one that was refused
    // may follow others that went through.
    onChanged();
    return done;
  };
  const gone = removing === undefined ? "" : named(removing);
  return (
    <>
      {removeOnly ? (
        <MemberList members={members} named={named} onRemove={setRemoving} />
      ) : (
        <SharePicker
          change={change}
          members={members}
          named={named}
          onRemove={setRemoving}
          owner={owner}
          subject={subject}
        />
      )}
      {failure === undefined ? null : (
        <Alert variant="destructive">
          <AlertTitle>{failure}</AlertTitle>
        </Alert>
      )}
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            setRemoving(undefined);
          }
        }}
        open={removing !== undefined}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Stop sharing with ${gone}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {t`Their open pages of it stop within seconds, and they can no longer open it. You can share it with them again.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <Button
              errorText={t`Couldn't stop sharing`}
              onClick={async () => {
                if (removing === undefined) {
                  return;
                }
                const ref: SubjectMemberRef = {
                  type: removing.type,
                  id: removing.id,
                };
                const done = await change(async (api) => {
                  await api.remove(subject.id, ref);
                });
                if (!done) {
                  throw new Error("Still shared.");
                }
                setRemoving(undefined);
              }}
              variant="destructive"
            >
              {t`Stop sharing`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

type Viewer = Pick<Identity, "userId" | "role" | "teams">;

/** Whether `member` is the viewer, or a team they are in. */
const isViewers = ({ type, id }: SubjectMember, viewer: Viewer): boolean =>
  type === "person"
    ? id === viewer.userId
    : viewer.teams.some((team) => team.id === id);

/**
 * The order to take everyone's access away in: whoever does it last, and
 * the access that lets them do it last of all, as core refuses the rest
 * once a builder it was shared with no longer has it.
 */
const viewerLast = (
  members: readonly SubjectMember[],
  viewer: Viewer
): SubjectMember[] => {
  const rank = (member: SubjectMember): number => {
    if (!isViewers(member, viewer)) {
      return 0;
    }
    return member.role === "builder" ? 2 : 1;
  };
  return members.toSorted((one, other) => rank(one) - rank(other));
};

/**
 * Asks, then takes away everyone's access but its owner's and the admins',
 * one after another, for Share's dialog. Whom it is shared with is read
 * again whatever came of it: one that failed may follow others that didn't.
 * Someone who has it only as it is shared with them is told that theirs
 * goes too, and is taken to the list of what they can still open.
 */
export const StopSharingWithEveryone = ({
  subject,
  owner,
  members,
  viewer,
  open,
  onOpenChange,
  onChanged,
  onStopped,
}: {
  subject: ChatSubject;
  /** Its owner, who keeps it. */
  owner: string;
  members: readonly SubjectMember[];
  /** Who is signed in, whose own access goes last. */
  viewer: Viewer;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Told whom it is shared with may have changed, to read it again. */
  onChanged: () => void;
  /** Told once nobody it was shared with has access. */
  onStopped: () => void;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  const count = members.length;
  // Its owner and the admins keep it, shared with them or not.
  const leaves =
    owner !== viewer.userId &&
    viewer.role !== "admin" &&
    members.some((member) => isViewers(member, viewer));
  const stop = async (): Promise<void> => {
    let done = false;
    await run(async (session) => {
      await changeThenRefresh(
        async () => {
          const api = membersOf(session, subject.kind);
          for (const { type, id } of viewerLast(members, viewer)) {
            // oxlint-disable-next-line no-await-in-loop -- the viewer's own access goes last
            await api.remove(subject.id, { type, id });
          }
          done = true;
        },
        async () => {
          if (done && leaves) {
            await router.navigate({
              to: subject.kind === "app" ? "/apps" : "/workflows",
              // No longer theirs to stay on, whatever they typed there.
              ignoreBlocker: true,
            });
          }
          await router.invalidate({ sync: true });
        }
      );
    });
    if (done && leaves) {
      return;
    }
    onChanged();
    if (!done) {
      throw new Error("Still shared.");
    }
    onStopped();
    onOpenChange(false);
  };
  return (
    <>
      {failure === undefined ? null : (
        <Alert variant="destructive">
          <AlertTitle>{failure}</AlertTitle>
        </Alert>
      )}
      <AlertDialog dismissible={!busy} onOpenChange={onOpenChange} open={open}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Stop sharing with everyone?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {leaves
                ? t`${plural(count, {
                    one: "# person or team can no longer open it, and that includes you. Its owner can share it with you again.",
                    other:
                      "# people and teams can no longer open it, and that includes you. Its owner can share it with you again.",
                  })}`
                : t`${plural(count, {
                    one: "# person or team can no longer open it, and their open pages of it stop within seconds. You can share it with them again.",
                    other:
                      "# people and teams can no longer open it, and their open pages of it stop within seconds. You can share it with them again.",
                  })}`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy} />
            <Button
              errorText={t`Couldn't stop sharing`}
              onClick={stop}
              variant="destructive"
            >
              {t`Stop sharing`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

/** Names its members, each person told apart from a namesake among them. */
const useNamed = (
  members: readonly SubjectMember[]
): ((member: SubjectMember) => string) => {
  const words = useMemberWords();
  const apart = usePeopleApart(
    members.flatMap(({ type, id, name }) =>
      type === "person" && name !== null ? [{ id, name }] : []
    )
  );
  return (member) => memberName(member, words, apart);
};

/**
 * Sharing it, as Share's dialog in its bar holds it (share-with-team.tsx):
 * the same list as its Sharing settings, on whom it is shared with as the
 * bar read it (`members`). For its builders.
 */
export const ShareMembersAccess = ({
  subject,
  owner,
  members,
  onChanged,
}: {
  subject: ChatSubject;
  owner: string;
  members: readonly SubjectMember[];
  /** Told once whom it is shared with changed, to read it again. */
  onChanged: () => void;
}) => {
  const named = useNamed(members);
  return (
    <ShareWith
      members={members}
      named={named}
      onChanged={onChanged}
      owner={owner}
      subject={subject}
    />
  );
};

/**
 * Sharing, in an App's or a workflow's settings: who opens it, its owner
 * and the admins, who build it, and the people and teams it is shared
 * with, each as a user or a builder, read again after each change
 * made here. An owner or admin without source access can still revoke shares.
 * On a card under its own title, or `bare` in a panel that has them.
 */
export const Sharing = ({
  subject,
  owner,
  mode,
  identity,
  bare = false,
}: {
  subject: ChatSubject;
  owner: string;
  /** Whether what it stands in names it and gives it its ground. */
  bare?: boolean;
  mode: "edit" | "remove" | "view";
  identity: Pick<Identity, "userId">;
}) => {
  const { t } = useLingui();
  // Each change made here, which reads whom it is shared with again.
  const [changes, setChanges] = useState(0);
  const read = useCoreRead(
    `${subject.kind}:${subject.id}/${changes}`,
    async (session) => await readMembers(session, subject),
    subject.id
  );
  const members = read?.state === "ready" ? read.data : [];
  const named = useNamed(members);
  if (read?.state !== "ready") {
    return read === undefined ? null : (
      <NotLoadedState
        again={() => {
          setChanges(changes + 1);
        }}
        heading="h3"
        page={read}
      />
    );
  }
  const own = owner === identity.userId;
  let description: string;
  if (subject.kind === "app") {
    description = own
      ? t`Created by you. Even owners and admins can lose access to this App when a data source is restricted.`
      : t`Even owners and admins can lose access to this App when a data source is restricted.`;
  } else {
    description = own
      ? t`Created by you. It opens for you, the admins, and whoever it is shared with.`
      : t`It opens for the member who created it, the admins, and whoever it is shared with.`;
  }
  const access = (
    <div {...stylex.props(styles.section)}>
      {mode === "view" ? (
        <MemberList members={members} named={named} />
      ) : (
        <ShareWith
          members={members}
          named={named}
          onChanged={() => {
            setChanges((before) => before + 1);
          }}
          owner={owner}
          removeOnly={mode === "remove"}
          subject={subject}
        />
      )}
      {members.length === 0 ? (
        <Text color="muted" size="sm">
          {t`It isn’t shared with anyone.`}
        </Text>
      ) : null}
    </div>
  );
  if (bare) {
    return (
      <section aria-label={t`Access`} {...stylex.props(styles.bare)}>
        <Text color="muted" size="sm">
          {description}
        </Text>
        {access}
      </section>
    );
  }
  return (
    // One card, as every settings section is: who it opens for under its
    // title, then the add row and whom it is shared with.
    <Card asChild>
      <section aria-label={t`Access`}>
        <CardHeader>
          <CardTitle>{t`Access`}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent>{access}</CardContent>
      </section>
    </Card>
  );
};
