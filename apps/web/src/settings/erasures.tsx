import { isNameTyped } from "@grasp-os/shared/members";
import type {
  Erasure,
  ErasureArea,
  ErasureCursor,
  ErasurePreview,
  RemovedPeoplePage,
  RemovedPerson,
} from "@grasp-os/shared/members";
import { Alert } from "@grasp-os/ui/components/alert";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Heading } from "@grasp-os/ui/components/heading";
import { Input } from "@grasp-os/ui/components/input";
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@grasp-os/ui/components/progress";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, EllipsisIcon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";

import { failureText } from "../error-words.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";

// Erasing someone an admin removed (GRA-903, GRA-1195): their email,
// sign-ins and personal content go; their name and ID stay on the
// company's records. The dialog shows who it is as core has them now
// (`members.erasure`), and erases only once the admin types their name
// exactly as shown, which core checks again (`member.erase_name_mismatch`),
// so a mix-up of two people, or a stale list, erases nobody. It then
// follows each area until all are done; core finishes any that failed on
// its own.

/** How often an erasure under way is asked about again, in ms. */
const followEveryMs = 2000;

/**
 * Who `person` is shown as: their name; a guest, who has none, by their
 * address while it is kept, and as a guest once it is erased (`guest`).
 */
const shownAs = (
  person: { name: string; email: string | null },
  guest: string
): string => (person.name === "" ? (person.email ?? guest) : person.name);

/** Each area of an erasure, in the page's language, as core names them. */
const areaLabels: Record<string, MessageDescriptor> = {
  identity: msg`Email and sign-ins`,
  channels: msg`Chat accounts, invitations and notifications`,
  teammates: msg`Souls’ messages and drafts`,
  connect: msg`Personal connections`,
  workspace: msg`Chats and drafts`,
  apps: msg`What they sent through App forms, and usage signals of their collections`,
  brain: msg`Personal Knowledge and memories`,
  runs: msg`Unfinished runs (stopped) and decision confirmations`,
  interview: msg`Onboarding interview`,
  brain_sources: msg`What the Brain keeps that only they may read`,
  brain_shared: msg`What the Brain learned about them under the address they signed in with, and what they said, where others may read it`,
};

/** How far an area got, in the page's language. */
const stateLabels: Record<string, MessageDescriptor> = {
  pending: msg`In progress`,
  complete: msg`Erased`,
  // Core skips an area it can't reach (the interview, once the address was
  // let in again or the key changed), so it may still hold data.
  skipped: msg`Skipped, may still hold data`,
};

/** How each state stands: erased is done, skipped wants a look. */
const stateTones: Record<string, "success" | "warning" | "default"> = {
  pending: "default",
  complete: "success",
  skipped: "warning",
};

/** How many of `areas` are done, one way or another. */
const doneOf = (areas: readonly ErasureArea[]): number =>
  areas.filter(({ state }) => state !== "pending").length;

const styles = stylex.create({
  // A row's last cell: where it stands, then its menu, on one line.
  ends: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
  },
  stack: { display: "flex", flexDirection: "column", gap: space["4"] },
  areas: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  area: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  columns: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(12rem, 1fr))",
    gap: space["4"],
  },
  column: { display: "flex", flexDirection: "column", gap: space["1"] },
  bullets: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    paddingInlineStart: space["5"],
  },
});

/** An area's name, in the page's language; as core names it when it is new to the page. */
const useAreaName = () => {
  const { i18n } = useLingui();
  return (area: string): string => {
    const label = areaLabels[area];
    return label === undefined ? area : i18n._(label);
  };
};

/** Each area of an erasure, and how far it got. */
const ErasureAreas = ({ areas }: { areas: readonly ErasureArea[] }) => {
  const { t, i18n } = useLingui();
  const areaName = useAreaName();
  const done = doneOf(areas);
  const total = areas.length;
  return (
    <div {...stylex.props(styles.stack)}>
      <Progress
        getAriaValueText={() => t`${done} of ${total}`}
        max={total}
        value={done}
      >
        <ProgressLabel>{t`Areas finished`}</ProgressLabel>
        <ProgressValue>{() => t`${done} of ${total}`}</ProgressValue>
      </Progress>
      <ul {...stylex.props(styles.areas)}>
        {areas.map(({ area, state }) => {
          const stateLabel = stateLabels[state];
          return (
            <li key={area} {...stylex.props(styles.area)}>
              <Text as="span">{areaName(area)}</Text>
              <Badge variant={stateTones[state] ?? "default"}>
                {stateLabel === undefined ? state : i18n._(stateLabel)}
              </Badge>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

/**
 * What erasing someone takes, as core says its erasure runs (`areas`), so
 * the dialog promises nothing it won't do; and what it keeps.
 */
const WhatErasingDoes = ({ areas }: { areas: readonly string[] }) => {
  const { t } = useLingui();
  const areaName = useAreaName();
  const kept = [
    t`Their name, on what they did, so it stays traceable`,
    t`Runs they started, and their place in the roster`,
    t`The audit trail`,
    t`Documents they or others shared with a team or the company stay, and their text can still name them.`,
    t`An admin can still delete a specific document.`,
    t`Cards about them without the address they signed in with can remain. Those built from documents go when an admin deletes those documents, and those an App wrote go when that App’s data is reset.`,
  ];
  return (
    <div {...stylex.props(styles.columns)}>
      <div {...stylex.props(styles.column)}>
        <Heading level={3} size="xs">
          {t`Erased`}
        </Heading>
        <ul {...stylex.props(styles.bullets)}>
          {areas.map((area) => (
            <li key={area}>
              <Text as="span" size="sm" color="muted">
                {areaName(area)}
              </Text>
            </li>
          ))}
        </ul>
      </div>
      <div {...stylex.props(styles.column)}>
        <Heading level={3} size="xs">
          {t`Kept`}
        </Heading>
        <ul {...stylex.props(styles.bullets)}>
          {kept.map((line) => (
            <li key={line}>
              <Text as="span" size="sm" color="muted">
                {line}
              </Text>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

/** A spinner while a preview loads, or why it didn't. */
const Loading = ({ lost }: { lost: string | undefined }) => {
  const { t } = useLingui();
  return lost === undefined ? (
    <Spinner aria-label={t`Loading…`} />
  ) : (
    <Alert variant="destructive">{lost}</Alert>
  );
};

/**
 * Erasing `person`: who they are now, and their name typed to confirm;
 * then each area as it goes, until all are done.
 */
const EraseDialog = ({
  person,
  onOpenChange,
}: {
  person: RemovedPerson;
  onOpenChange: (open: boolean) => void;
}) => {
  const core = useCore();
  const router = useRouter();
  const { t } = useLingui();
  const { busy, run } = useCoreAction();
  const [failure, setFailure] = useState<string>();
  const [preview, setPreview] = useState<ErasurePreview>();
  const [erasure, setErasure] = useState<Erasure | null>(person.erasure);
  const [typed, setTyped] = useState("");
  const [lost, setLost] = useState<string>();
  const { userId } = person;

  // Who they are as core has them now, not as the list showed them.
  useEffect(() => {
    let current = true;
    const load = async (): Promise<void> => {
      try {
        const fresh = await core.withSession(
          async (session) => await session.members.erasure(userId),
          undefined,
          { repeatable: true }
        );
        if (current) {
          setPreview(fresh);
          setErasure(fresh.erasure);
        }
      } catch (error) {
        if (current) {
          setLost(failureText(error));
        }
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [core, userId]);

  // While it runs, each area as it goes.
  const following = erasure !== null && erasure.completedAt === null;
  useEffect(() => {
    const follow = async (): Promise<void> => {
      try {
        const fresh = await core.withSession(
          async (session) => await session.members.erasure(userId),
          undefined,
          { repeatable: true }
        );
        setLost(undefined);
        setErasure(fresh.erasure);
      } catch {
        setLost(
          t`Grasp can’t say how far it got just now. It goes on all the same.`
        );
      }
    };
    const timer = following
      ? setInterval(() => {
          void follow();
        }, followEveryMs)
      : undefined;
    return () => {
      clearInterval(timer);
    };
  }, [core, following, t, userId]);

  const erase = async (): Promise<void> => {
    let refused: string | undefined;
    const started = await run(
      async (session) => await session.members.erase(userId, typed),
      (reason) => {
        refused = reason;
      }
    );
    if (started !== undefined) {
      setFailure(undefined);
      setErasure(started);
      return;
    }
    // The call failed, perhaps after core saved the request (the answer
    // lost, a later step failing): core goes on with a saved one, so it is
    // followed rather than shown as failed.
    try {
      const fresh = await core.withSession(
        async (session) => await session.members.erasure(userId),
        undefined,
        { repeatable: true }
      );
      if (fresh.erasure !== null) {
        setFailure(undefined);
        setErasure(fresh.erasure);
        return;
      }
    } catch {
      // Whether it started can't be told: the refusal says what is known.
    }
    setFailure(refused);
  };
  const formId = useId();
  const name = shownAs(preview ?? person, t`Guest`);
  // A guest, who has no name, is confirmed by their address.
  const confirmed =
    preview !== undefined &&
    (preview.name === ""
      ? typed === preview.email
      : isNameTyped(typed, preview.name));
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          void router.invalidate();
        }
        onOpenChange(open);
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Erase ${name}?`}</DialogTitle>
          <DialogDescription>
            {erasure === null
              ? t`Their personal data goes for good. Their name stays on the company’s records, so what they did stays traceable.`
              : t`Each area is erased on its own. One that fails is tried again until it is done, even after you close this.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {erasure === null ? (
            <div {...stylex.props(styles.stack)}>
              {preview === undefined ? (
                <Loading lost={lost} />
              ) : (
                <>
                  <Text color="default" weight="medium">
                    {preview.email === null || preview.name === ""
                      ? name
                      : `${preview.name} (${preview.email})`}
                  </Text>
                  <WhatErasingDoes areas={preview.areas} />
                  <Form
                    aria-label={t`Erase ${name}?`}
                    id={formId}
                    onSubmit={(event) => {
                      event.preventDefault();
                      void erase();
                    }}
                  >
                    <Field data-invalid={failure !== undefined}>
                      <FieldLabel>{t`Type ${name} to confirm`}</FieldLabel>
                      <Input
                        autoComplete="off"
                        onValueChange={setTyped}
                        value={typed}
                      />
                      <FieldDescription>
                        {t`Exactly as it’s written here.`}
                      </FieldDescription>
                      {failure === undefined ? null : (
                        <FieldError match>{failure}</FieldError>
                      )}
                    </Field>
                  </Form>
                </>
              )}
            </div>
          ) : (
            <div {...stylex.props(styles.stack)}>
              <ErasureAreas areas={erasure.areas} />
              <output aria-live="polite">
                <Text as="span" color="muted">
                  {erasure.completedAt === null
                    ? t`Erasing…`
                    : t`${name} is erased.`}
                </Text>
              </output>
              {(lost ?? failure) === undefined ? null : (
                <Alert variant="warning">{lost ?? failure}</Alert>
              )}
            </div>
          )}
        </DialogBody>
        {erasure === null ? (
          <DialogFooter>
            <DialogClose>{t`Cancel`}</DialogClose>
            <Button
              disabled={busy || !confirmed}
              form={formId}
              type="submit"
              variant="destructive"
            >
              {t`Erase`}
            </Button>
          </DialogFooter>
        ) : (
          <DialogFooter>
            <DialogClose>{t`Close`}</DialogClose>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
};

/**
 * Letting the address that was an erased person's in again: the company
 * gave it to someone else. The admin types it, since Grasp keeps no copy.
 */
const ReleaseAddressDialog = ({
  person,
  onOpenChange,
}: {
  person: RemovedPerson;
  onOpenChange: (open: boolean) => void;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  const [email, setEmail] = useState("");
  const [answer, setAnswer] = useState<"released" | "not-theirs">();
  const formId = useId();
  const name = shownAs(person, t`Guest`);
  const release = async (): Promise<void> => {
    const result = await run(
      async (session) => await session.members.releaseAddress(email)
    );
    if (result !== undefined) {
      setAnswer(result.released ? "released" : "not-theirs");
      await router.invalidate({ sync: true });
    }
  };
  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Let ${name}’s old address in again?`}</DialogTitle>
          <DialogDescription>
            {t`For an address your company gave to someone else. Anyone signing in with it then gets in, ${name} too if your sign-in provider still has it for them.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div {...stylex.props(styles.stack)}>
            <Form
              aria-label={t`Let ${name}’s old address in again?`}
              id={formId}
              onSubmit={(event) => {
                event.preventDefault();
                void release();
              }}
            >
              <Field data-invalid={failure !== undefined}>
                <FieldLabel>{t`The address`}</FieldLabel>
                <Input
                  autoComplete="off"
                  onValueChange={(value) => {
                    setEmail(value);
                    setAnswer(undefined);
                  }}
                  required
                  type="email"
                  value={email}
                />
                <FieldDescription>
                  {t`Grasp keeps no copy of it, so type it in full.`}
                </FieldDescription>
                <FieldError match="valueMissing">
                  {t`Enter the address to let in again.`}
                </FieldError>
                {failure === undefined ? null : (
                  <FieldError match>{failure}</FieldError>
                )}
              </Field>
            </Form>
            {answer === undefined ? null : (
              <output aria-live="polite">
                <Text as="span" color="muted">
                  {answer === "released"
                    ? t`The address can sign in again.`
                    : t`That address wasn’t kept out.`}
                </Text>
              </output>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose>
            {answer === "released" ? t`Close` : t`Cancel`}
          </DialogClose>
          <Button
            disabled={busy || answer === "released"}
            form={formId}
            type="submit"
          >
            {t`Let it in`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** Where `person` stands once an erasure started: being erased, or erased. Removed alone, the group's name says it. */
const Standing = ({ person }: { person: RemovedPerson }) => {
  const { t } = useLingui();
  const { erasure } = person;
  if (erasure === null) {
    return null;
  }
  if (erasure.completedAt === null) {
    const done = doneOf(erasure.areas);
    const total = erasure.areas.length;
    return <Badge variant="info">{t`Erasing, ${done} of ${total}`}</Badge>;
  }
  return <Badge variant="success">{t`Erased`}</Badge>;
};

/**
 * What can be done about someone an admin removed, in the people table's
 * last column: where an erasure stands once one started, and a menu to
 * erase them, follow the erasure, or release their address once erased.
 * Grasp's staff (`staff`) never erase anyone, as core refuses them.
 */
export const RemovedActions = ({
  person,
  staff,
}: {
  person: RemovedPerson;
  staff: boolean;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState<"erase" | "release">();
  const { erasure, email } = person;
  const name = shownAs(person, t`Guest`);
  const who =
    email === null || person.name === "" ? name : `${person.name} (${email})`;
  const close = (next: boolean): void => {
    if (!next) {
      setOpen(undefined);
    }
  };
  const erases = erasure === null && !staff;
  const erasing = erasure !== null && erasure.completedAt === null;
  const releasable = erasure?.completedAt !== null && person.addressKeptOut;
  return (
    <span {...stylex.props(styles.ends)}>
      <Standing person={person} />
      {erases || erasing || releasable ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={t`Actions for ${who}`}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={EllipsisIcon} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {erases || erasing ? (
              <DropdownMenuItem
                {...(erases ? { icon: TrashIcon } : {})}
                onSelect={() => {
                  setOpen("erase");
                }}
                {...(erases ? { variant: "destructive" as const } : {})}
              >
                {erases ? t`Erase…` : t`Follow`}
              </DropdownMenuItem>
            ) : null}
            {releasable ? (
              <DropdownMenuItem
                onSelect={() => {
                  setOpen("release");
                }}
              >
                {t`Release address…`}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {open === "erase" ? (
        <EraseDialog onOpenChange={close} person={person} />
      ) : null}
      {open === "release" ? (
        <ReleaseAddressDialog onOpenChange={close} person={person} />
      ) : null}
    </span>
  );
};

/** Where the page after `people` goes on from: its last person. */
const cursorAfter = (
  people: readonly RemovedPerson[]
): ErasureCursor | undefined => {
  const last = people.at(-1);
  return last === undefined
    ? undefined
    : { at: last.removedAt, userId: last.userId };
};

/**
 * The people admins removed, for the foot of the members list: whom an
 * admin may erase, and whom they did. The latest page first; older ones on
 * request (`showMore`).
 */
export const useRemovedPeople = (page: RemovedPeoplePage) => {
  const { busy, failure, run } = useCoreAction();
  // Older pages count only on top of the first page they were read after:
  // fresh loader data (after an erasure, say) starts the list over from its
  // own first page, instead of keeping older rows as they were.
  const [paged, setPaged] = useState<{
    after: RemovedPeoplePage;
    more: boolean;
    older: RemovedPerson[];
  }>();
  const current = paged?.after === page ? paged : undefined;
  const people = [...page.people, ...(current?.older ?? [])];
  const more = current?.more ?? page.more;
  const showMore = async (): Promise<void> => {
    const next = await run(
      async (session) => await session.members.removed(cursorAfter(people)),
      undefined,
      { repeatable: true }
    );
    if (next !== undefined) {
      setPaged({
        after: page,
        more: next.more,
        older: [...(current?.older ?? []), ...next.people],
      });
    }
  };
  return { people, more, showMore, busy, failure };
};
