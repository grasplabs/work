import { interviewLocaleSchema } from "@grasp-os/shared/onboarding";
import { isRudeName, nameTrouble } from "@grasp-os/shared/soul-names";
import type { Profile } from "@grasp-os/shared/teammates";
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
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { RefObject } from "react";

import { soulChatLink } from "../chat/chat-soul.ts";
import { starting } from "../chat/chat-starts.ts";
import { Why } from "../components/why-tooltip.tsx";
import { connectionStore } from "../core/connection-store.ts";
import { useKeepAlive } from "../core/use-core-reach.ts";
import { useCore } from "../core/use-core.ts";
import { failureText } from "../errors/error-words.ts";
import { useMediaQuery } from "../hooks/use-media-query.ts";
import { SoulHead } from "../souls/soul-head.tsx";
import { keyOf, profileOf } from "./details/profile.ts";
import { LookPicker } from "./look-picker.tsx";
import { lookFrom } from "./look.ts";
import type { Look } from "./look.ts";
import { Failed } from "./parts.tsx";
import type { Making } from "./ready-souls.ts";
import { useReady } from "./ready.ts";
import type { Ready } from "./ready.ts";
import { tellDesks } from "./sync.ts";
import type { Whom } from "./whom.ts";

// New Soul: a name and a look, and then its own chat, where it says hello and
// asks what it can help with. Nothing else is asked here. A ready-made one
// comes with its name, its look and its work.

const styles = stylex.create({
  panel: { width: { default: "27rem", [media.maxSm]: "100%" } },
  // Its parts are the panel's own.
  form: { display: "contents" },
  // Two texts in one place, as high as the longer: nothing under them moves as the one gives way to the other.
  either: { display: "grid" },
  one: { gridArea: "1 / 1" },
  unseen: { visibility: "hidden" },
  head: {
    justifySelf: "center",
    width: { default: "8rem", [media.maxSm]: "10rem" },
    height: { default: "8rem", [media.maxSm]: "10rem" },
    marginBlockStart: { default: 0, [media.maxSm]: space["4"] },
    marginBlockEnd: { default: space["2"], [media.maxSm]: space["4"] },
  },
  look: { display: "grid", rowGap: space["2"] },
  label: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  foot: {
    marginBlockStart: { default: space["6"], [media.maxSm]: "auto" },
  },
  // Side by side, each as wide as the other.
  half: { flexGrow: 1, flexBasis: 0 },
});

type Outcome =
  | { soul: Profile; why?: undefined }
  | { soul?: undefined; why: string };

const outcomeOf = async (ask: () => Promise<Profile>): Promise<Outcome> => {
  try {
    return { soul: await ask() };
  } catch (error) {
    // Pressed again it is asked for by the same key, so whether this one went
    // through is nothing to look into first.
    return { why: failureText(error) };
  }
};

/** A Soul core is making: the key it was asked for by, what it is to be, and what came of it. */
interface Attempt {
  key: string;
  name: string;
  look: Look;
  made: Promise<Outcome>;
}

/**
 * Those core hasn't answered for yet, each by what was pressed for it
 * (`placeOf`), on the connection of whoever asked. Writing how a ready-made
 * one will work takes core a while: who goes back meanwhile and opens it again
 * finds that one still being made, and makes no second.
 */
const attempts = connectionStore<ReadonlyMap<string, Attempt>>(new Map());

/** What New Soul is open for. */
interface Shown {
  making: Making;
  /** Whom it is made for, where that is somebody else. */
  whose: Whom | undefined;
}
const placeOf = ({ making, whose }: Shown): string =>
  `${making} ${whose?.userId ?? ""}`;

interface PartsProps {
  shown: Shown;
  ready: Ready | undefined;
  /** Where its name is written. */
  field: RefObject<HTMLInputElement | null>;
  /** Not while it closes. */
  open: boolean;
  /** Core is making it, or what it made is about to open. */
  busy: boolean;
  onLeave: () => void;
}

/** Whether `soul` is what was asked for now: a page that never heard it was made may have asked for another name by then. */
const isAsked = (soul: Profile, name: string, { hue, shape }: Look): boolean =>
  soul.name === name && soul.hue === hue && soul.shape === shape;

/**
 * What makes the Soul, and then opens its own chat, or for somebody else its
 * page; unless the person left for something else meanwhile. Core makes one by
 * a key and no second: asked again with another name or look, it gives the
 * same one, which then gets those.
 */
const useCreate = (
  { shown, ready, open }: Pick<PartsProps, "open" | "ready" | "shown">,
  onLeave: () => void
) => {
  const { t, i18n } = useLingui();
  const core = useCore();
  const navigate = useNavigate();
  const place = placeOf(shown);
  const attempt = attempts.usePart((all) => all.get(place));
  const [failure, setFailure] = useState<string>();
  const here = useRef(false);
  useEffect(() => {
    here.current = open;
    return () => {
      here.current = false;
    };
  }, [open]);
  // A connection that died without a word would never answer.
  useKeepAlive(attempt !== undefined);
  const ownerId = shown.whose?.userId;
  const workOf = ({ role, starter, job, way, asks }: Ready) => ({
    role,
    starter,
    playbook: [job, t`How we do it: ${way}`, t`Ask me first: ${asks}`].join(
      "\n"
    ),
    picked: true as const,
    locale: interviewLocaleSchema.safeParse(i18n.locale).data,
  });
  /** Goes to what came of it. */
  const arrive = async ({ soul, why }: Outcome) => {
    if (!here.current) {
      return;
    }
    if (soul === undefined) {
      setFailure(why);
      return;
    }
    here.current = false;
    onLeave();
    if (ownerId !== undefined) {
      await navigate({
        to: "/souls",
        search: { item: soul.teammateId },
        replace: true,
      });
      return;
    }
    const chatId = crypto.randomUUID();
    starting(chatId, {
      key: crypto.randomUUID(),
      title: soul.name,
      about: { kind: "teammate", id: soul.teammateId },
    });
    await navigate({ ...soulChatLink(chatId, soul), replace: true });
  };
  // Opened again while core is still at it.
  const arriveLate = useEffectEvent(arrive);
  useEffect(() => {
    void (async () => {
      const going = attempts.of(core).get(place);
      if (going !== undefined) {
        await arriveLate(await going.made);
      }
    })();
  }, [core, place]);
  const ask = async (key: string, name: string, look: Look) =>
    await core.withSession(
      async ({ teammates }) => {
        const soul = await teammates.create({
          ...(ready === undefined
            ? { starter: "answers" as const }
            : workOf(ready)),
          ...look,
          name,
          variant: null,
          outsideMail: "review",
          key,
          ...(ownerId === undefined ? {} : { ownerId }),
        });
        return isAsked(soul, name, look)
          ? soul
          : await teammates.update({
              ...keyOf(soul),
              profile: profileOf(soul, { ...look, name }),
            });
      },
      undefined,
      { repeatable: true }
    );
  const create = (key: string, name: string, look: Look): void => {
    const made = async () => {
      const outcome = await outcomeOf(async () => await ask(key, name, look));
      attempts.change(core, (was) => {
        const now = new Map(was);
        now.delete(place);
        return now;
      });
      // One whose answer never came may be there all the same.
      void tellDesks();
      return outcome;
    };
    setFailure(undefined);
    const going: Attempt = { key, name, look, made: made() };
    attempts.change(core, (was) => new Map(was).set(place, going));
    void (async () => {
      await arrive(await going.made);
    })();
  };
  return { attempt, failure, create };
};

/** Why the Soul can't have `name`; nothing where it can. */
const useHeld = () => {
  const { t } = useLingui();
  return (name: string): string | undefined => {
    if (name === "") {
      return t`Give it a name first.`;
    }
    return isRudeName(name) || nameTrouble(name) !== undefined
      ? t`Give it a name people can call it by.`
      : undefined;
  };
};

const Parts = ({ shown, ready, field, open, busy, onLeave }: PartsProps) => {
  const { t } = useLingui();
  const { attempt, failure, create } = useCreate(
    { shown, ready, open },
    onLeave
  );
  // oxlint-disable-next-line react/hook-use-state -- it stays the same for as long as this is open
  const [key] = useState(() => attempt?.key ?? crypto.randomUUID());
  const [name, setName] = useState(attempt?.name ?? ready?.name ?? "");
  const [look, setLook] = useState<Look>(
    () => attempt?.look ?? ready?.look ?? lookFrom(key)
  );
  const held = useHeld()(name.trim());
  const whom = shown.whose?.name;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (held === undefined && !busy) {
          create(key, name.trim(), look);
        }
      }}
      {...stylex.props(styles.form)}
    >
      <DialogHeader>
        <DialogTitle>
          <Trans>New Soul</Trans>
        </DialogTitle>
        {whom === undefined ? null : (
          <DialogDescription>
            <Trans>This Soul is for {whom}.</Trans>
          </DialogDescription>
        )}
        {ready === undefined ? null : (
          <DialogDescription>
            <span {...stylex.props(styles.either)}>
              <span {...stylex.props(styles.one, busy && styles.unseen)}>
                {ready.about} {ready.first}
              </span>
              <span {...stylex.props(styles.one, !busy && styles.unseen)}>
                <Trans>I’m reading up on your company first. One moment.</Trans>
              </span>
            </span>
          </DialogDescription>
        )}
      </DialogHeader>
      <DialogBody>
        <div {...stylex.props(styles.head)}>
          <SoulHead look={look} size="fill" />
        </div>
        <Field>
          <FieldLabel>
            <Trans>Name</Trans>
          </FieldLabel>
          <Input
            autoComplete="off"
            maxLength={60}
            onValueChange={setName}
            placeholder={t`Give your Soul a name`}
            readOnly={busy}
            ref={field}
            value={name}
          />
        </Field>
        <div {...stylex.props(styles.look)}>
          <span {...stylex.props(styles.label)}>
            <Trans context="of a Soul">Look</Trans>
          </span>
          <LookPicker disabled={busy} look={look} onLook={setLook} />
        </div>
        <Failed why={failure} />
      </DialogBody>
      <DialogFooter style={styles.foot}>
        <DialogClose disabled={busy} style={styles.half} variant="secondary">
          <Trans>Cancel</Trans>
        </DialogClose>
        <Why why={held}>
          <Button
            disabled={held !== undefined || busy}
            focusableWhenDisabled
            status={busy ? "loading" : "idle"}
            style={styles.half}
            type="submit"
          >
            <Trans>Create</Trans>
          </Button>
        </Why>
      </DialogFooter>
    </form>
  );
};

/** New Soul, over the page it was asked for on, while there is something `making`; `whose`, whom it is for, where that is somebody else. */
export const NewSoulDialog = ({
  making,
  whose,
  onClose,
}: {
  making: Making | undefined;
  whose: Whom | undefined;
  onClose: () => void;
}) => {
  const touch = useMediaQuery("(pointer: coarse)");
  const field = useRef<HTMLInputElement>(null);
  const open = making !== undefined;
  const asked = open ? { making, whose } : undefined;
  const at = asked === undefined ? undefined : placeOf(asked);
  // Each time it opens, and for each thing, it starts afresh; what it showed
  // last stays as it closes.
  const [last, setLast] = useState({ at, shown: asked, time: 0 });
  if (at !== last.at) {
    setLast(
      asked === undefined
        ? { ...last, at }
        : { at, shown: asked, time: last.time + 1 }
    );
  }
  const { shown, time } = last;
  const [left, setLeft] = useState<number>();
  const underWay = attempts.usePart(
    (all) => shown !== undefined && all.has(placeOf(shown))
  );
  const busy = underWay || left === time;
  const ready = useReady([]).find(({ id }) => id === shown?.making);
  return (
    <Dialog
      // Once it is asked for core makes it: there is nothing to call off.
      dismissible={!busy}
      onOpenChange={(next, details) => {
        if (busy) {
          details.cancel();
        } else if (!next) {
          onClose();
        }
      }}
      open={open}
    >
      <DialogContent
        // On a phone the keyboard would come up over the looks.
        initialFocus={touch ? "content" : () => field.current}
        onPhone="window"
        showCloseButton={!busy}
        style={styles.panel}
      >
        {shown === undefined ? null : (
          <Parts
            busy={busy}
            field={field}
            key={time}
            onLeave={() => {
              setLeft(time);
            }}
            open={open}
            ready={ready}
            shown={shown}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};
