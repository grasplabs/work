import { connectionIdSchema } from "@grasp-os/shared/ids";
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
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import { PagePanel, PagePanelHeader } from "../frame/page-panel.tsx";
import { mailTime } from "../home/home-mail-words.ts";
import { isAddress } from "../home/home-recipients.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { Why } from "../why-tooltip.tsx";
import type { Person } from "./company.tsx";
import { useKept } from "./kept.ts";
import { LookPicker } from "./look-picker.tsx";
import { look } from "./look-styles.ts";
import type { Look } from "./look.ts";
import { usePages } from "./pages.tsx";
import { Failed } from "./parts.tsx";
import { PersonSelect } from "./person-select.tsx";
import { Running } from "./running.tsx";
import { useReadAgain } from "./sync.ts";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import { useChange, useRefresh } from "./use-change.ts";

// What is behind a teammate, in the page's own panel: who looks after it,
// how it works, whose calendars it looks in, how it looks, and its end.
// Each part stands only for whoever may use it, as core says in `rights`.

const styles = stylex.create({
  box: { gap: space["3"], padding: space["4"] },
  line: { justifyContent: "space-between", gap: space["4"] },
  book: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  versions: { gap: space["4"], paddingBlockStart: space["3"] },
  version: { alignItems: "flex-start", gap: space["2"] },
  face: { alignSelf: "center" },
  grows: { overflowWrap: "anywhere" },
});

/** The pages of how it works, the newest first. */
export type Books = Awaited<ReturnType<TeammatesApi["playbook"]>>;
type Book = Books["items"][number];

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
        <Failed why={failure} />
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
  { name, role, hue, shape, management }: Profile,
  changed: Partial<Input<"create">>
) => ({
  name: changed.name ?? name,
  role: changed.role ?? role,
  hue: changed.hue ?? hue,
  shape: changed.shape ?? shape,
  outsideMail: changed.outsideMail ?? management?.outsideMail ?? "off",
});

/** Who checks what it writes: whose it is, and who does when they are away. */
const Checks = ({
  teammate,
  people,
  owns,
}: {
  teammate: Profile;
  people: List<Person>;
  /** The person is its owner, who alone chooses the backup. */
  owns: boolean;
}) => {
  const { t } = useLingui();
  const { busy, failure, change } = useChange();
  const { name, ownerId, ownerName, management } = teammate;
  const backupName = management?.backupName ?? null;
  const backupId = management?.backupId ?? null;
  return (
    <SidePanelSection title={t`Who checks`}>
      <div {...stylex.props(look.stack, styles.box)}>
        <div {...stylex.props(look.row, look.small, styles.line)}>
          <span {...stylex.props(look.muted)}>
            <Trans>Owner</Trans>
          </span>
          <span>{ownerName ?? t`No owner`}</span>
        </div>
        {owns ? (
          <Field>
            <FieldLabel>
              <Trans>Backup</Trans>
            </FieldLabel>
            <PersonSelect
              chosen={
                backupId === null
                  ? null
                  : { userId: backupId, name: backupName ?? "" }
              }
              disabled={busy}
              none={t`Nobody`}
              onChoose={(person) => {
                void change(
                  async (session) =>
                    await session.teammates.update({
                      ...keyOf(teammate),
                      backupId: person?.userId ?? null,
                    })
                );
              }}
              people={people}
              without={[ownerId]}
            />
          </Field>
        ) : null}
        {!owns && backupName !== null ? (
          <div {...stylex.props(look.row, look.small, styles.line)}>
            <span {...stylex.props(look.muted)}>
              <Trans>Backup</Trans>
            </span>
            <span>{backupName}</span>
          </div>
        ) : null}
        {owns ? (
          <Text as="p" color="muted" size="sm">
            {backupName === null ? (
              <Trans>A backup checks for you when you’re away.</Trans>
            ) : (
              <Trans>
                {backupName} can read and answer everything {name} writes.
              </Trans>
            )}
          </Text>
        ) : null}
        <Failed why={failure} />
      </div>
    </SidePanelSection>
  );
};

/** How it works, in its own words: one text, saved from the version it was read at. */
const Works = ({ teammate, books }: { teammate: Profile; books: Books }) => {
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
  const [begun, setBegun] = useKept<string>(`how ${teammateId}`);
  const [editing, setEditing] = useState(begun !== undefined);
  const [current, ...earlier] = pages.items;
  if (current === undefined) {
    return null;
  }
  const text = begun ?? current.body;
  const same = text.trim() === current.body.trim();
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
                setBegun(next === current.body ? undefined : next);
              }}
              readOnly={busy}
              rows={6}
              value={text}
            />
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
          <p {...stylex.props(look.small, styles.book)}>{current.body}</p>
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

type Calendar = Awaited<
  ReturnType<TeammatesApi["calendarOptions"]>
>["items"][number];

/** The calendars it looks in for free times: the person's own to give, and for its owner those colleagues share. */
const Calendars = ({
  teammate,
  owns,
}: {
  teammate: Profile;
  owns: boolean;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const { busy, failure, change } = useChange();
  const { teammateId, generation, name } = teammate;
  const [options, setOptions] = useState<readonly Calendar[]>();
  const [unread, setUnread] = useState<string>();
  const read = async () => {
    try {
      const all: Calendar[] = [];
      let cursor: string | undefined;
      do {
        // oxlint-disable-next-line no-await-in-loop -- each page names the next
        const page = await core.withSession(
          // oxlint-disable-next-line no-loop-func -- read before the next turn
          async (session) =>
            await session.teammates.calendarOptions({
              teammateId,
              generation,
              ...(cursor === undefined ? {} : { cursor }),
            }),
          undefined,
          { repeatable: true }
        );
        all.push(...page.items);
        cursor = page.next ?? undefined;
      } while (cursor !== undefined);
      setOptions(all);
      setUnread(undefined);
    } catch (error) {
      setUnread(changeFailureText(error));
    }
  };
  useReadAgain(
    () => {
      void read();
    },
    60_000,
    `${teammateId} ${generation}`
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
  const [begun, setBegun] = useKept<Look & { name: string; role: string }>(
    `look ${teammateId}`
  );
  const now = begun ?? { name, role, shape, hue };
  const same =
    now.name.trim() === name &&
    now.role.trim() === role &&
    now.shape === shape &&
    now.hue === hue;
  const held = (): string | undefined => {
    if (now.name.trim() === "") {
      return t`Give it a name first.`;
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
          void (async () => {
            const saved = await change(
              async (session) =>
                await session.teammates.update({
                  ...keyOf(teammate),
                  profile: profileOf(teammate, {
                    ...now,
                    name: now.name.trim(),
                    role: now.role.trim(),
                  }),
                })
            );
            if (saved !== undefined) {
              setBegun(undefined);
            }
          })();
        }}
        {...stylex.props(look.stack, styles.box)}
      >
        <span {...stylex.props(styles.face)}>
          <TeammateAvatar look={now} size="lg" />
        </span>
        <LookPicker
          look={now}
          onLook={(next) => {
            setBegun({ ...now, ...next });
          }}
        />
        <Field>
          <FieldLabel>
            <Trans>Name</Trans>
          </FieldLabel>
          <TextInput
            autoComplete="off"
            maxLength={60}
            onValueChange={(next) => {
              setBegun({ ...now, name: next });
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
              setBegun({ ...now, role: next });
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
  const { name, ownerId, state, management } = teammate;
  return (
    <SidePanelSection title={t`What it may do`}>
      <div {...stylex.props(look.stack, styles.box)}>
        <div {...stylex.props(look.row, look.small, styles.line)}>
          <span>
            <Trans>Write to people outside the company</Trans>
          </span>
          <Switch
            aria-label={t`Write to people outside the company`}
            checked={management?.outsideMail === "review"}
            disabled={busy}
            onCheckedChange={(on) => {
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
  people: List<Person>;
}) => {
  const { t } = useLingui();
  const refresh = useRefresh();
  const [next, setNext] = useState<{ userId: string; name: string } | null>(
    null
  );
  const { name, ownerId } = teammate;
  const whom = next?.name ?? "";
  return (
    <SidePanelSection title={t`Change owner`}>
      <div {...stylex.props(look.stack, styles.box)}>
        <PersonSelect
          chosen={next}
          label={t`New owner`}
          none={t`Choose someone`}
          onChoose={setNext}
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
              await refresh();
            }}
            title={t`Give ${name} to ${whom}?`}
            yes={t`Change owner`}
          />
        )}
      </div>
    </SidePanelSection>
  );
};

/** What can't be taken back: one customer's work, or all of it. */
const Ends = ({ teammate, owns }: { teammate: Profile; owns: boolean }) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const refresh = useRefresh();
  const { name } = teammate;
  const [address, setAddress] = useState("");
  const whom = address.trim().toLowerCase();
  return (
    <SidePanelSection title={t`Remove`}>
      <div {...stylex.props(look.stack, styles.box)}>
        {owns ? (
          <>
            <Field>
              <FieldLabel>
                <Trans>A customer’s data</Trans>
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
                about={t`Everything ${name} was asked and wrote for this address goes. You can’t undo this, and ${name} can’t write to it again.`}
                ask={<Trans>Remove this customer</Trans>}
                onYes={async (session) => {
                  await session.teammates.eraseContact({
                    ...keyOf(teammate),
                    address: whom,
                  });
                  setAddress("");
                  await refresh();
                }}
                title={t`Remove ${whom}?`}
                yes={t`Remove`}
              />
            ) : null}
          </>
        ) : null}
        <Asks
          about={t`All the work ${name} did goes with it. You can’t undo this.`}
          ask={<Trans>Delete {name}</Trans>}
          onYes={async (session) => {
            await session.teammates.erase(keyOf(teammate));
            await navigate({ to: "/teammates" });
            await refresh();
          }}
          title={t`Delete ${name}?`}
          yes={t`Delete`}
        />
      </div>
    </SidePanelSection>
  );
};

/** Whether there is anything behind `teammate` for this person to see. */
export const hasDetails = ({ management, rights }: Profile): boolean =>
  management !== null || rights.includes("calendar");

export const Details = ({
  teammate,
  people,
  books,
  you,
  admin,
  open,
  onOpen,
}: {
  teammate: Profile;
  people: List<Person>;
  /** How it works, for its owner. */
  books: Books | null;
  you: string;
  admin: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
}) => {
  const { t } = useLingui();
  const { teammateId, name, ownerId, rights, management } = teammate;
  const owns = ownerId === you;
  const label = t`Details of ${name}`;
  return (
    <PagePanel byRequest label={label} onOpenChange={onOpen} open={open}>
      <SidePanel aria-label={label}>
        <PagePanelHeader title={t`Details`} />
        <SidePanelContent key={teammateId}>
          {management === null ? null : (
            <Checks owns={owns} people={people} teammate={teammate} />
          )}
          {books === null ? null : <Works books={books} teammate={teammate} />}
          {rights.includes("calendar") && ownerId !== null ? (
            <Calendars owns={owns} teammate={teammate} />
          ) : null}
          {management === null ? null : (
            <>
              <Runs teammate={teammate} />
              <Looks teammate={teammate} />
            </>
          )}
          {admin ? <Owner people={people} teammate={teammate} /> : null}
          {rights.includes("erase") ? (
            <Ends owns={owns} teammate={teammate} />
          ) : null}
        </SidePanelContent>
      </SidePanel>
    </PagePanel>
  );
};
