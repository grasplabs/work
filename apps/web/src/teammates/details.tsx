import { errorCodeOf } from "@grasp-os/shared/errors";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { isRudeName, nameTrouble } from "@grasp-os/shared/soul-names";
import type {
  Input,
  List,
  Profile,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input as TextInput } from "@grasp-os/ui/components/input";
import {
  SidePanel,
  SidePanelContent,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { readWithin } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import {
  PagePanel,
  PagePanelClose,
  PagePanelHeader,
} from "../frame/page-panel.tsx";
import { LoadingLines } from "../frame/page-states.tsx";
import { mailTime } from "../home/home-mail-words.ts";
import { isAddress } from "../home/home-recipients.ts";
import { SoulHead } from "../souls/soul-head.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { Why } from "../why-tooltip.tsx";
import { forget, ofTeammate, useKept } from "./kept.ts";
import { LookPicker } from "./look-picker.tsx";
import { look } from "./look-styles.ts";
import { usePages } from "./pages.tsx";
import type { Listed } from "./pages.tsx";
import { Failed } from "./parts.tsx";
import { PersonSelect } from "./person-select.tsx";
import { OwnWords } from "./plain-parts.tsx";
import { Running } from "./running.tsx";
import { letGoOf } from "./sending.ts";
import { Share } from "./share.tsx";
import { tellDesks, useReadAgain } from "./sync.ts";
import { useChange } from "./use-change.ts";
import type { Person, Whom } from "./whom.ts";

// What is behind a teammate, in the page's own panel: who looks after it,
// how it works, whose calendars it looks in, how it looks, and its end.
// Each part stands only for whoever may use it, as core says in `rights`.
// What only the panel shows, it reads itself, and only while it is open.

const styles = stylex.create({
  box: { gap: space["3"], padding: space["4"] },
  line: { justifyContent: "space-between", gap: space["4"] },
  book: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  versions: { gap: space["4"], paddingBlockStart: space["3"] },
  version: { alignItems: "flex-start", gap: space["2"] },
  face: { alignSelf: "center" },
  grows: { overflowWrap: "anywhere" },
  // As far in as the dialog's own words.
  refused: { paddingBlockStart: space["3"], paddingInline: space["6"] },
});

/** The pages of how it works, the newest first. */
type Book = Awaited<ReturnType<TeammatesApi["playbook"]>>["items"][number];
type Books = Listed<Book>;

/** Nobody to choose from: while they are read, and for someone who chooses nobody. */
const nobody: Listed<Person> = { items: [], next: null };

/**
 * A list the panel shows, read as it opens on `teammate` and again as
 * things change; none until then. What was read stays through a read that
 * fails; one that never was is `unread`.
 */
const useListed = <T,>(
  { teammateId, generation }: Profile,
  open: boolean,
  load: (api: TeammatesApi) => Promise<List<T>>
): Listed<T> | undefined => {
  const core = useCore();
  const router = useRouter();
  const [list, setList] = useState<Listed<T>>();
  useReadAgain(
    async (signal) => {
      if (!open) {
        return;
      }
      try {
        const read = await readWithin(
          core,
          async (session) => await load(session.teammates)
        );
        if (!signal.aborted) {
          setList(read);
        }
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        if (errorCodeOf(error) !== "teammate.conflict") {
          setList(
            (before) => before ?? { items: [], next: null, unread: true }
          );
        } else if (list === undefined) {
          // The teammate changed since the page was read: read as it is now, this is read again under that.
          await router.invalidate();
        }
      }
    },
    { onReturn: open },
    `${teammateId} ${generation} ${open}`
  );
  return list;
};

/** Asks before something that can't be taken back. */
const Asks = ({
  ask,
  title,
  about,
  yes,
  disabled = false,
  onYes,
}: {
  /** What the button that asks says. */
  ask: ReactNode;
  title: string;
  about: string;
  /** What the yes is called: what it does. */
  yes: string;
  disabled?: boolean;
  onYes: (session: Session) => Promise<void>;
}) => {
  const { busy, failure, run, clear } = useCoreAction();
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog
      onOpenChange={(next, details) => {
        if (busy) {
          details.cancel();
          return;
        }
        clear();
        setOpen(next);
      }}
      open={open}
    >
      <span>
        <AlertDialogTrigger asChild>
          <Button disabled={disabled} size="sm" variant="outline">
            {ask}
          </Button>
        </AlertDialogTrigger>
      </span>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{about}</AlertDialogDescription>
        </AlertDialogHeader>
        <div {...stylex.props(failure !== undefined && styles.refused)}>
          <Failed why={failure} />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>
            <Trans>Cancel</Trans>
          </AlertDialogCancel>
          <Button
            disabled={busy}
            onClick={() => {
              void (async () => {
                const done = await run(async (session) => {
                  await onYes(session);
                  return true;
                });
                if (done === true) {
                  setOpen(false);
                }
              })();
            }}
            status={busy ? "loading" : "idle"}
            variant="destructive"
          >
            {yes}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

const keyOf = ({ teammateId, generation }: Profile) => ({
  teammateId,
  generation,
});

/** Everything core keeps of its profile, as a change of one part of it is saved. */
const profileOf = (
  { name, role, hue, shape, variant, management }: Profile,
  changed: Partial<Input<"create">>
) => ({
  name: changed.name ?? name,
  role: changed.role ?? role,
  hue: changed.hue ?? hue,
  shape: changed.shape ?? shape,
  // Another shape is chosen from those drawn by hand. Another name or colour
  // leaves a made one the figure it was.
  variant: (changed.shape ?? shape) === shape ? variant : null,
  outsideMail: changed.outsideMail ?? management?.outsideMail ?? "off",
});

/** What a backup sees and may do, before one is chosen and after. */
const BackupMeans = ({
  backup,
  chosen,
  name,
}: {
  backup: string | undefined;
  /** Chosen, and not yet saved. */
  chosen: boolean;
  name: string;
}) => {
  if (backup === undefined) {
    return <Trans>A backup checks for you when you’re away.</Trans>;
  }
  return chosen ? (
    <Trans>
      {backup} will read everything {name} was asked and wrote, the older work
      too, and can copy and finish it.
    </Trans>
  ) : (
    <Trans>
      {backup} reads everything {name} is asked and writes, the older work too.
    </Trans>
  );
};

/** The owner's choice of who checks when they are away, with what that person then sees said before it is made. */
const Backup = ({
  teammate,
  people,
}: {
  teammate: Profile;
  people: Listed<Person>;
}) => {
  const { t } = useLingui();
  const { busy, failure, change } = useChange();
  const { name, ownerId, management } = teammate;
  const backupId = management?.backupId ?? null;
  const backupName = management?.backupName ?? null;
  const now: Whom | null =
    backupId === null ? null : { userId: backupId, name: backupName ?? "" };
  /** Chosen, not saved; none while nothing else is. */
  const [next, setNext] = useState<{ person: Whom | null; told: string }>();
  const shown = next === undefined ? now : next.person;
  const changes =
    next !== undefined && (next.person?.userId ?? null) !== backupId;
  const whom = next?.told ?? "";
  return (
    <>
      <Field>
        <FieldLabel>
          <Trans>Backup</Trans>
        </FieldLabel>
        <PersonSelect
          chosen={shown}
          disabled={busy}
          none={t`Nobody`}
          onChoose={(person, told) => {
            setNext({ person, told });
          }}
          people={people}
          without={[ownerId]}
        />
      </Field>
      <Text as="p" color="muted" size="sm">
        <BackupMeans
          backup={changes && shown !== null ? whom : shown?.name}
          chosen={changes}
          name={name}
        />
      </Text>
      {changes ? (
        <div {...stylex.props(look.row)}>
          <Button
            disabled={busy}
            focusableWhenDisabled
            onClick={() => {
              void (async () => {
                const saved = await change(
                  async (session) =>
                    await session.teammates.update({
                      ...keyOf(teammate),
                      backupId: next.person?.userId ?? null,
                    })
                );
                if (saved !== undefined) {
                  setNext(undefined);
                }
              })();
            }}
            size="sm"
            status={busy ? "loading" : "idle"}
          >
            {next.person === null ? (
              <Trans>Remove {backupName}</Trans>
            ) : (
              <Trans>Let {whom} check</Trans>
            )}
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setNext(undefined);
            }}
            size="sm"
            variant="ghost"
          >
            <Trans>Cancel</Trans>
          </Button>
        </div>
      ) : null}
      <Failed why={failure} />
    </>
  );
};

/** Who checks what it writes: whose it is, and who does when they are away. */
const Checks = ({
  teammate,
  people,
  owns,
}: {
  teammate: Profile;
  people: Listed<Person>;
  /** The person is its owner, who alone chooses the backup. */
  owns: boolean;
}) => {
  const { t } = useLingui();
  const { ownerName, management } = teammate;
  const backupName = management?.backupName ?? null;
  return (
    <SidePanelSection title={t`Who checks`}>
      <div {...stylex.props(look.stack, styles.box)}>
        <div {...stylex.props(look.row, look.small, styles.line)}>
          <span {...stylex.props(look.muted)}>
            <Trans>Owner</Trans>
          </span>
          <span>{ownerName ?? t`No owner`}</span>
        </div>
        {owns ? <Backup people={people} teammate={teammate} /> : null}
        {!owns && backupName !== null ? (
          <div {...stylex.props(look.row, look.small, styles.line)}>
            <span {...stylex.props(look.muted)}>
              <Trans>Backup</Trans>
            </span>
            <span>{backupName}</span>
          </div>
        ) : null}
      </div>
    </SidePanelSection>
  );
};

/** How it works, in its own words: one text, saved over the version the person had in front of them. */
const Written = ({ teammate, books }: { teammate: Profile; books: Books }) => {
  const { t } = useLingui();
  const now = useMinute();
  const { busy, failure, change } = useChange();
  const { teammateId, generation, name } = teammate;
  const pages = usePages(
    books,
    ({ version }) => String(version),
    async (api, cursor) =>
      await api.playbook({ teammateId, generation, cursor })
  );
  /** What the person wrote, and the version they began from. */
  const [begun, setBegun] = useKept<Pick<Book, "body" | "version">>(
    ofTeammate(teammateId, "how")
  );
  const [editing, setEditing] = useState(begun !== undefined);
  const [current, ...earlier] = pages.items;
  if (current === undefined) {
    return pages.unread ? (
      <SidePanelSection title={t`How it works`}>
        <div {...stylex.props(look.stack, styles.box)}>{pages.button}</div>
      </SidePanelSection>
    ) : null;
  }
  const text = begun?.body ?? current.body;
  const same = text.trim() === current.body.trim();
  /** Another was saved since; not while the person's own is on its way, which is read before it is done. */
  const moved =
    !busy && !same && begun !== undefined && begun.version !== current.version;
  const save = async (body: string) => {
    const saved = await change(
      async (session) =>
        await session.teammates.savePlaybook({
          teammateId,
          generation,
          version: current.version,
          body,
        })
    );
    if (saved !== undefined) {
      setBegun(undefined);
      setEditing(false);
    }
  };
  return (
    <SidePanelSection
      action={
        editing ? undefined : (
          <Button
            aria-label={t`Change how ${name} works`}
            onClick={() => {
              setEditing(true);
            }}
            size="xs"
            variant="ghost"
          >
            <Trans>Edit</Trans>
          </Button>
        )
      }
      title={t`How it works`}
    >
      <div {...stylex.props(look.stack, styles.box)}>
        {editing ? (
          <>
            <Textarea
              aria-label={t`How ${name} works`}
              autoFocus
              onValueChange={(next) => {
                setBegun(
                  next === current.body
                    ? undefined
                    : {
                        body: next,
                        // Text core has already begins again from there.
                        version:
                          begun === undefined || same
                            ? current.version
                            : begun.version,
                      }
                );
              }}
              readOnly={busy}
              rows={6}
              value={text}
            />
            {moved ? (
              <output {...stylex.props(look.small, look.muted)}>
                <Trans>
                  This changed since you began. Saving puts your text in its
                  place, and keeps the other under Earlier versions.
                </Trans>
              </output>
            ) : null}
            <div {...stylex.props(look.row)}>
              <Why
                why={same ? t`You haven’t changed anything yet.` : undefined}
              >
                <Button
                  disabled={same || text.trim() === "" || busy}
                  focusableWhenDisabled
                  onClick={() => {
                    void save(text);
                  }}
                  size="sm"
                  status={busy ? "loading" : "idle"}
                >
                  <Trans>Save</Trans>
                </Button>
              </Why>
              <Button
                disabled={busy}
                onClick={() => {
                  setBegun(undefined);
                  setEditing(false);
                }}
                size="sm"
                variant="ghost"
              >
                <Trans>Cancel</Trans>
              </Button>
            </div>
          </>
        ) : (
          <OwnWords small>{current.body}</OwnWords>
        )}
        <Failed why={failure} />
        {earlier.length === 0 ? null : (
          <Collapsible fitContent variant="plain">
            <CollapsibleTrigger weight="normal">
              <Trans>Earlier versions</Trans>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ol
                // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
                role="list"
                {...stylex.props(look.list, styles.versions)}
              >
                {earlier.map(({ version, body, createdAt }: Book) => (
                  <li
                    key={version}
                    {...stylex.props(look.stack, styles.version)}
                  >
                    <span {...stylex.props(look.tiny, look.muted)}>
                      {mailTime(createdAt, now)}
                    </span>
                    <span {...stylex.props(look.small, styles.book)}>
                      {body}
                    </span>
                    <Button
                      disabled={busy}
                      onClick={() => {
                        void save(body);
                      }}
                      size="xs"
                      variant="outline"
                    >
                      <Trans>Use this again</Trans>
                    </Button>
                  </li>
                ))}
              </ol>
              {pages.button}
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </SidePanelSection>
  );
};

/** How it works, once it is read. */
const Works = ({ teammate, open }: { teammate: Profile; open: boolean }) => {
  const { t } = useLingui();
  const { teammateId, generation } = teammate;
  const books = useListed(
    teammate,
    open,
    async (api) => await api.playbook({ teammateId, generation })
  );
  return books === undefined ? (
    <SidePanelSection title={t`How it works`}>
      <div {...stylex.props(look.stack, styles.box)}>
        <LoadingLines />
      </div>
    </SidePanelSection>
  ) : (
    <Written books={books} teammate={teammate} />
  );
};

type Calendar = Awaited<
  ReturnType<TeammatesApi["calendarOptions"]>
>["items"][number];

/** The calendars it looks in for free times: the person's own to give, and for its owner those colleagues share. */
const Calendars = ({
  teammate,
  owns,
  open,
}: {
  teammate: Profile;
  owns: boolean;
  open: boolean;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const { busy, failure, change } = useChange();
  const { teammateId, generation, name } = teammate;
  const [options, setOptions] = useState<readonly Calendar[]>();
  const [unread, setUnread] = useState<string>();
  const read = async (signal: AbortSignal) => {
    if (!open) {
      return;
    }
    try {
      const all: Calendar[] = [];
      let cursor: string | undefined;
      do {
        // oxlint-disable-next-line no-await-in-loop -- each page names the next
        const page = await readWithin(
          core,
          // oxlint-disable-next-line no-loop-func -- read before the next turn
          async (session) =>
            await session.teammates.calendarOptions({
              teammateId,
              generation,
              ...(cursor === undefined ? {} : { cursor }),
            })
        );
        all.push(...page.items);
        cursor = page.next ?? undefined;
      } while (cursor !== undefined && !signal.aborted);
      if (!signal.aborted) {
        setOptions(all);
        setUnread(undefined);
      }
    } catch (error) {
      if (!signal.aborted) {
        setUnread(changeFailureText(error));
      }
    }
  };
  useReadAgain(
    read,
    {
      // Tried again by itself only while they couldn't be read.
      everyMs: open && unread !== undefined ? 60_000 : undefined,
      onReturn: open,
    },
    `${teammateId} ${generation} ${open}`
  );
  const turn = async ({ connectionId: id, status }: Calendar, on: boolean) => {
    const connectionId = connectionIdSchema.parse(id);
    const key = { teammateId, generation };
    await change(async (session) => {
      if (!on) {
        return await session.teammates.calendar(
          owns
            ? { ...key, remove: connectionId }
            : { ...key, revoke: connectionId }
        );
      }
      const shared =
        status === "available"
          ? await session.teammates.calendar({ ...key, share: connectionId })
          : undefined;
      // The owner's own yes is the second half of it.
      return owns
        ? await session.teammates.calendar({
            teammateId,
            generation: shared?.generation ?? generation,
            include: connectionId,
          })
        : shared;
    });
  };
  return (
    <SidePanelSection title={t`Calendars`}>
      <div {...stylex.props(look.stack, styles.box)}>
        {options?.length === 0 ? (
          <>
            <Text as="p" color="muted" size="sm">
              <Trans>
                {name} looks in your calendar for free times. It isn’t connected
                yet.
              </Trans>
            </Text>
            <span>
              <Button asChild size="sm" variant="outline">
                <Link to="/connectors">
                  <Trans>Connect your calendar</Trans>
                </Link>
              </Button>
            </span>
          </>
        ) : null}
        {options?.map((each) => {
          const { connectionId, label, status } = each;
          const asked = status === "requested";
          return (
            <div
              key={connectionId}
              {...stylex.props(look.row, look.small, styles.line)}
            >
              <span {...stylex.props(look.stack, styles.grows)}>
                <span>{label}</span>
                {asked ? (
                  <span {...stylex.props(look.tiny, look.muted)}>
                    {owns
                      ? t`Wants to share it with ${name}`
                      : t`Shared. The owner still has to say yes.`}
                  </span>
                ) : null}
              </span>
              <Switch
                aria-label={t`Let ${name} look in ${label}`}
                checked={status === "active" || (asked && !owns)}
                disabled={busy}
                onCheckedChange={(on) => {
                  void turn(each, on);
                }}
              />
            </div>
          );
        })}
        {options !== undefined && options.length > 0 ? (
          <Text as="p" color="muted" size="sm">
            <Trans>{name} only sees when you are free or busy.</Trans>
          </Text>
        ) : null}
        <Failed why={failure ?? unread} />
      </div>
    </SidePanelSection>
  );
};

/** Its face, name and role, seen here as they are changed and saved as one. */
const Looks = ({ teammate }: { teammate: Profile }) => {
  const { t } = useLingui();
  const { busy, failure, change } = useChange();
  const { teammateId, name, role, shape, hue } = teammate;
  const was = { name, role, shape, hue };
  /** Only what the person changed: the rest is saved as it is by then. */
  const [begun, setBegun] = useKept<Partial<typeof was>>(
    ofTeammate(teammateId, "look")
  );
  const now = { ...was, ...begun };
  /** Core has all of it already: saved, though its answer was lost, or changed alike elsewhere. */
  const saved =
    begun !== undefined &&
    now.name === name &&
    now.role === role &&
    now.shape === shape &&
    now.hue === hue;
  useEffect(() => {
    if (saved) {
      setBegun(undefined);
    }
  });
  /** Keeps what is changed; nothing once it is as it was, which leaving the page then doesn't ask about. */
  const begin = (changed: Partial<typeof was>) => {
    const next = { ...now, ...changed };
    const differs = {
      ...(next.name === name ? {} : { name: next.name }),
      ...(next.role === role ? {} : { role: next.role }),
      ...(next.shape === shape ? {} : { shape: next.shape }),
      ...(next.hue === hue ? {} : { hue: next.hue }),
    };
    setBegun(Object.keys(differs).length === 0 ? undefined : differs);
  };
  const same =
    now.name.trim() === name &&
    now.role.trim() === role &&
    now.shape === shape &&
    now.hue === hue;
  const held = (): string | undefined => {
    if (now.name.trim() === "") {
      return t`Give it a name first.`;
    }
    if (
      isRudeName(now.name) ||
      (now.name.trim() !== name && nameTrouble(now.name) !== undefined)
    ) {
      return t`Give it a name people can call it by.`;
    }
    if (now.role.trim() === "") {
      return t`Say what it does first.`;
    }
    return undefined;
  };
  return (
    <SidePanelSection title={t`Name and look`}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (held() !== undefined || busy) {
            return;
          }
          // Shown as it is saved.
          const trimmed = { name: now.name.trim(), role: now.role.trim() };
          begin(trimmed);
          void (async () => {
            const changed = await change(
              async (session) =>
                await session.teammates.update({
                  ...keyOf(teammate),
                  profile: profileOf(teammate, { ...now, ...trimmed }),
                })
            );
            if (changed !== undefined) {
              setBegun(undefined);
            }
          })();
        }}
        {...stylex.props(look.stack, styles.box)}
      >
        <span {...stylex.props(styles.face)}>
          <SoulHead look={now} size="lg" tried />
        </span>
        <LookPicker look={now} onLook={begin} />
        <Field>
          <FieldLabel>
            <Trans>Name</Trans>
          </FieldLabel>
          <TextInput
            autoComplete="off"
            maxLength={60}
            onValueChange={(next) => {
              begin({ name: next });
            }}
            readOnly={busy}
            value={now.name}
          />
        </Field>
        <Field>
          <FieldLabel>
            <Trans>What it does</Trans>
          </FieldLabel>
          <TextInput
            autoComplete="off"
            maxLength={120}
            onValueChange={(next) => {
              begin({ role: next });
            }}
            readOnly={busy}
            value={now.role}
          />
        </Field>
        {same ? null : (
          <div {...stylex.props(look.row)}>
            <Why why={held()}>
              <Button
                disabled={held() !== undefined || busy}
                focusableWhenDisabled
                size="sm"
                status={busy ? "loading" : "idle"}
                type="submit"
              >
                <Trans>Save</Trans>
              </Button>
            </Why>
            <Button
              disabled={busy}
              onClick={() => {
                setBegun(undefined);
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Trans>Cancel</Trans>
            </Button>
          </div>
        )}
        <Failed why={failure} />
      </form>
    </SidePanelSection>
  );
};

/** Whether it runs, and whom it may write to. */
const Runs = ({ teammate }: { teammate: Profile }) => {
  const { t } = useLingui();
  const { busy, failure, change } = useChange();
  /** Where the switch was put, until the page has it from core: it answers the press at once. */
  const [asked, setAsked] = useState<boolean>();
  const { name, ownerId, state, management } = teammate;
  const outside = management?.outsideMail === "review";
  if (asked === outside) {
    setAsked(undefined);
  }
  return (
    <SidePanelSection title={t`What it may do`}>
      <div {...stylex.props(look.stack, styles.box)}>
        <div {...stylex.props(look.row, look.small, styles.line)}>
          <span>
            <Trans>Write to people outside the company</Trans>
          </span>
          <Switch
            aria-label={t`Write to people outside the company`}
            checked={failure === undefined ? (asked ?? outside) : outside}
            disabled={busy}
            onCheckedChange={(on) => {
              setAsked(on);
              void change(
                async (session) =>
                  await session.teammates.update({
                    ...keyOf(teammate),
                    profile: profileOf(teammate, {
                      outsideMail: on ? "review" : "off",
                    }),
                  })
              );
            }}
          />
        </div>
        <Failed why={failure} />
        {ownerId === null ? null : (
          <>
            <Text as="p" color="muted" size="sm">
              {state === "paused" ? (
                <Trans>{name} is paused. Nothing runs.</Trans>
              ) : (
                <Trans>While {name} is paused, nobody can give it work.</Trans>
              )}
            </Text>
            <Running teammate={teammate} />
          </>
        )}
      </div>
    </SidePanelSection>
  );
};

/** An admin's: someone else looks after it from now on. */
const Owner = ({
  teammate,
  people,
}: {
  teammate: Profile;
  people: Listed<Person>;
}) => {
  const { t } = useLingui();
  const [next, setNext] = useState<Whom | null>(null);
  const [whom, setWhom] = useState("");
  const { name, ownerId } = teammate;
  return (
    <SidePanelSection
      title={ownerId === null ? t`Choose an owner` : t`Change owner`}
    >
      <div {...stylex.props(look.stack, styles.box)}>
        <PersonSelect
          chosen={next}
          label={t`New owner`}
          none={t`Choose someone`}
          onChoose={(person, told) => {
            setNext(person);
            setWhom(told);
          }}
          people={people}
          without={[ownerId]}
        />
        {next === null ? null : (
          <Asks
            about={t`${whom} will see everything ${name} was asked and wrote. ${name} is paused until ${whom} wakes it up, and has no backup any more.`}
            ask={<Trans>Give to {whom}</Trans>}
            onYes={async (session) => {
              await session.teammates.update({
                ...keyOf(teammate),
                ownerId: next.userId,
              });
              setNext(null);
              await tellDesks();
            }}
            title={t`Give ${name} to ${whom}?`}
            yes={ownerId === null ? t`Make owner` : t`Change owner`}
          />
        )}
      </div>
    </SidePanelSection>
  );
};

/** The owner's: one customer's work, taken out for good. */
const Customers = ({ teammate }: { teammate: Profile }) => {
  const { t } = useLingui();
  const core = useCore();
  const { teammateId, name } = teammate;
  const [address, setAddress] = useState("");
  const whom = address.trim().toLowerCase();
  return (
    <SidePanelSection title={t`Remove a customer’s data`}>
      <div {...stylex.props(look.stack, styles.box)}>
        <Field>
          <FieldLabel>
            <Trans>The customer’s email address</Trans>
          </FieldLabel>
          <TextInput
            autoCapitalize="none"
            autoComplete="off"
            inputMode="email"
            onValueChange={setAddress}
            placeholder={t`name@company.com`}
            value={address}
          />
        </Field>
        {isAddress(whom) ? (
          <Asks
            about={t`Everything ${name} was asked and wrote for this address goes. You can’t undo this, and ${name} can’t write to it again. What was said in a chat stays, and can still be used. Deleting that chat removes it there.`}
            ask={<Trans>Remove this customer</Trans>}
            onYes={async (session) => {
              await session.teammates.eraseContact({
                ...keyOf(teammate),
                address: whom,
              });
              // And what this tab still holds of them.
              forget(core, teammateId, whom);
              letGoOf(core, teammateId, whom);
              setAddress("");
              await tellDesks();
            }}
            title={t`Remove ${whom}?`}
            yes={t`Remove`}
          />
        ) : null}
      </div>
    </SidePanelSection>
  );
};

/** Its end, and that of all its work. */
const Ends = ({ teammate }: { teammate: Profile }) => {
  const { t } = useLingui();
  const core = useCore();
  const navigate = useNavigate();
  const { teammateId, name } = teammate;
  return (
    <SidePanelSection title={t`Delete`}>
      <div {...stylex.props(look.stack, styles.box)}>
        <Asks
          about={t`All the work ${name} did goes with it. You can’t undo this.`}
          ask={<Trans>Delete {name}</Trans>}
          onYes={async (session) => {
            await session.teammates.erase(keyOf(teammate));
            // Nothing written for it can go anywhere now: leaving loses nothing.
            letGoOf(core, teammateId);
            forget(core, teammateId);
            await navigate({ to: "/teammates" });
            await tellDesks();
          }}
          title={t`Delete ${name}?`}
          yes={t`Delete`}
        />
      </div>
    </SidePanelSection>
  );
};

/** Whether there is anything behind `teammate` for this person to see. */
export const hasDetails = ({ management, ownerId, rights }: Profile): boolean =>
  management !== null || (rights.includes("calendar") && ownerId !== null);

interface Behind {
  teammate: Profile;
  you: string;
  admin: boolean;
  open: boolean;
}

/** The parts of the panel the person may use; beside a chat with it too (chat/soul-bar.tsx). */
export const DetailParts = ({ teammate, you, admin, open }: Behind) => {
  const { ownerId, rights, management } = teammate;
  const owns = ownerId === you;
  // For choosing its owner, and for its owner its backup.
  const chooses = admin || owns;
  const people =
    useListed(teammate, open, async (api) =>
      chooses ? await api.people({ limit: 100 }) : nobody
    ) ?? nobody;
  return (
    <>
      {/* Without one nothing else of it works: that comes first. */}
      {admin && ownerId === null ? (
        <Owner people={people} teammate={teammate} />
      ) : null}
      {rights.includes("playbook") ? (
        <Works open={open} teammate={teammate} />
      ) : null}
      {management === null ? null : (
        <Checks owns={owns} people={people} teammate={teammate} />
      )}
      {rights.includes("calendar") && ownerId !== null ? (
        <Calendars open={open} owns={owns} teammate={teammate} />
      ) : null}
      {management === null ? null : (
        <>
          <Runs teammate={teammate} />
          <Looks teammate={teammate} />
          <Share owns={owns} teammate={teammate} />
        </>
      )}
      {admin && ownerId !== null ? (
        <Owner people={people} teammate={teammate} />
      ) : null}
      {owns ? <Customers teammate={teammate} /> : null}
      {rights.includes("erase") ? <Ends teammate={teammate} /> : null}
    </>
  );
};

export const Details = ({
  onOpen,
  ...behind
}: Behind & { onOpen: (open: boolean) => void }) => {
  const { t } = useLingui();
  const { teammate, open } = behind;
  const { teammateId, name } = teammate;
  const label = t`Details of ${name}`;
  // Drawn from its first opening on, so what was begun in it stays as it closes.
  const [opened, setOpened] = useState(open);
  if (open && !opened) {
    setOpened(true);
  }
  return (
    <PagePanel byRequest label={label} onOpenChange={onOpen} open={open}>
      <SidePanel aria-label={label}>
        <PagePanelClose
          onClose={() => {
            onOpen(false);
          }}
        />
        <PagePanelHeader title={t`Details`} />
        <SidePanelContent key={teammateId}>
          {opened ? <DetailParts {...behind} /> : null}
        </SidePanelContent>
      </SidePanel>
    </PagePanel>
  );
};
