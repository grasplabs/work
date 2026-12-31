import { isPersonalAttribute } from "@grasp-os/shared/brain-code";
import type {
  BrainEntityListed,
  BrainMemoryShown,
  BrainShareAudience,
  BrainShareAudiences,
  BrainSharedListed,
  BrainStoreCursor,
} from "@grasp-os/shared/brain-memories";
import { shownVisibly } from "@grasp-os/shared/visible-text";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Dialog,
  DialogBody,
  DialogClose as DialogAction,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Item, ItemContent, ItemGroup } from "@grasp-os/ui/components/item";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { toast } from "@grasp-os/ui/components/toast";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import type { Loaded } from "../core/load-from-core.tsx";
import { ErrorText } from "../errors/error-text.tsx";
import { formatDate } from "../format.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";
import { useAsk, usePaged } from "./memories-asks.ts";
import { ShowMore } from "./memories-show-more.tsx";
import { useAttributeLabel } from "./memory-words.tsx";

// Sharing a memory of the person's own (GRA-1815): a fact or decision of
// their own about something named that isn't a person, shared with a
// team of theirs or everyone, as a copy read as someone's own word,
// exactly as the dialog shows it, every character nobody sees escaped
// (`shownVisibly`); theirs stays theirs alone. Whom with is core's to say
// (`shareAudiences`: three people or more). What they shared they can
// take back, also once they can no longer read it.

/** A team the person is in, whom they may share with. */
export interface Team {
  id: string;
  name: string;
}

/**
 * Says, where the person sees it whatever they scrolled to, that what
 * they acted on changed or is no longer theirs to read: the page reads
 * everything again beside it.
 */
export const sayChanged = (text: string): void => {
  toast.info(text);
};

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: space["3"] },
  form: { display: "flex", flexDirection: "column", gap: space["4"] },
  // The dialog's copy of what is shared: a line under another.
  said: { display: "flex", flexDirection: "column", gap: space["1"] },
  // A row's facts and its action, side by side, wrapping.
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // Texts are shown as text, with their own line breaks.
  plain: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});

/**
 * Whether `memory` is one the person may share: a current fact or decision
 * of their own store that names no second entity, never how Grasp acts
 * for them (core's `publishAs` takes no other).
 */
export const isShareable = ({
  store,
  endedAt,
  object,
  type,
  attribute,
}: BrainMemoryShown): boolean =>
  store === "own" &&
  endedAt === null &&
  object === null &&
  (type === "fact" || type === "decision") &&
  !isPersonalAttribute(attribute);

/** The audience a choice of the dialog's names: `everyone`, or a team's id. */
const audienceOf = (choice: string): BrainShareAudience =>
  choice === "everyone" ? "company" : { team: choice };

/**
 * Which texts of a memory show, the one rule for its line on the page and
 * for the share dialog, so they never differ: its attribute's label with
 * the value it holds, the label alone, or the value alone (a memory may
 * hold one without an attribute); then its statement, unless it is that
 * value, shown right above. `held` and `statement` as the caller shows
 * them (the dialog escapes what nobody sees); `held` is the value, or the
 * entity a relation names.
 */
const MemoryTexts = ({
  label,
  held,
  statement,
}: {
  label: string | null;
  held: string | null;
  statement: string;
}) => {
  let valueLine: ReactNode = null;
  if (label !== null) {
    valueLine =
      held === null ? (
        <Text as="span" size="sm" weight="medium">
          {label}
        </Text>
      ) : (
        <Trans>
          <Text as="span" size="sm" weight="medium">
            {label}
          </Text>
          : {held}
        </Trans>
      );
  } else if (held !== null) {
    valueLine = <Trans>Value: {held}</Trans>;
  }
  return (
    <>
      {valueLine === null ? null : (
        <Text as="span" size="sm">
          <span {...stylex.props(styles.plain)}>{valueLine}</span>
        </Text>
      )}
      {held !== null && statement === held ? null : (
        <Text as="span" size="sm">
          <span {...stylex.props(styles.plain)}>{statement}</span>
        </Text>
      )}
    </>
  );
};

/**
 * Whom a share is for: the teams and everyone core lets the person share
 * with (`loaded`), `choice` picked; a hint when there is no one yet, and
 * why when that couldn't be read, offering no one then.
 */
const AudienceField = ({
  loaded,
  onRetry,
  choice,
  busy,
  onPick,
}: {
  loaded: Loaded<BrainShareAudiences> | undefined;
  /** Reads whom they may share with again. */
  onRetry: () => void;
  choice: string | undefined;
  busy: boolean;
  onPick: (picked: string) => void;
}) => {
  const { t } = useLingui();
  const audiences = loaded?.state === "ready" ? loaded.data : undefined;
  return (
    <>
      <Field disabled={busy}>
        <FieldLabel>
          <Trans context="a memory shared with others">Who may read it</Trans>
        </FieldLabel>
        <Select
          items={[
            ...(audiences?.teams ?? []).map(({ id, name }) => ({
              value: id,
              label: t`Team ${name}`,
            })),
            ...(audiences?.company === true
              ? [{ value: "everyone", label: t`Everyone` }]
              : []),
          ]}
          onValueChange={(picked) => {
            if (picked !== null) {
              onPick(picked);
            }
          }}
          value={choice ?? null}
        >
          <SelectTrigger size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent />
        </Select>
        {audiences !== undefined && choice === undefined ? (
          <FieldDescription>
            <Trans>
              You can share with a team of yours, or with everyone, once it has
              three people or more.
            </Trans>
          </FieldDescription>
        ) : null}
      </Field>
      {loaded === undefined || loaded.state === "ready" ? null : (
        <PartNotLoaded onRetry={onRetry} page={loaded} />
      )}
    </>
  );
};

/**
 * Shares `memory`, what `about` names, with a team of the person's or
 * everyone: core keeps a copy in their own word, exactly as shown here,
 * for those readers. One opening of it (`opening`) is one share, so a
 * retry shares it once; another audience after a try is another share.
 * While it shares, it can't be closed.
 */
export const ShareDialog = ({
  memory,
  about,
  opening,
  onClose,
  onShared,
}: {
  memory: BrainMemoryShown;
  /** The name the page showed for what it is about. */
  about: string;
  opening: string;
  onClose: () => void;
  onShared: () => void;
}) => {
  const { t } = useLingui();
  const formId = useId();
  const attributeLabel = useAttributeLabel();
  // Whom core lets them share with: everyone and their teams, each of
  // three people or more (with fewer, the others would know who shared
  // it). Nothing is shared until that is read; a read that failed offers
  // no one, never "Everyone" alone.
  const { loaded, again } = useHeldCoreRead(
    `share-audiences#${opening}`,
    async (session) => await session.brainMemories.shareAudiences()
  );
  const audiences = loaded?.state === "ready" ? loaded.data : undefined;
  const [chosen, setChosen] = useState<string>();
  const offered = [
    ...(audiences?.teams ?? []).map(({ id }) => id),
    ...(audiences?.company === true ? ["everyone"] : []),
  ];
  const choice =
    chosen !== undefined && offered.includes(chosen) ? chosen : offered[0];
  const [change, setChange] = useState(opening);
  // The audience of a share that failed: another is a new share, with a
  // new id, while the same retries the same one.
  const [tried, setTried] = useState<string>();
  const { busy, failure, ask } = useAsk(`share#${change}`);
  const changedText = t`This memory has changed or is no longer yours to share. Look at it again first.`;
  const sharedText = t`Shared. It shows under the same name for those you shared it with.`;
  const { attribute, value, statement, validFrom, validUntil } = memory;
  const label = attribute === null ? null : attributeLabel(attribute);
  // What is shared, as shown: whole, never cut short, every character
  // nobody sees as an escape (`shownVisibly`), so a statement a model
  // was steered to hide something in shows what it holds. What is sent
  // is the text as stored, which core checks is exactly this.
  const aboutShown = shownVisibly(about);
  const held = value === null ? null : shownVisibly(value);
  const said = shownVisibly(statement);
  const from = validFrom === null ? null : formatDate(validFrom);
  const until = validUntil === null ? null : formatDate(validUntil);
  const share = async (to: string): Promise<void> => {
    setTried(to);
    await ask(
      async (memories) =>
        await memories.publish({
          memory: { entity: memory.about, memory: memory.id },
          shown: {
            about,
            attribute: memory.attribute,
            type: memory.type,
            value,
            statement,
            validFrom,
            validUntil,
          },
          audience: audienceOf(to),
          change,
        }),
      (shared) => {
        setTried(undefined);
        onClose();
        if (shared === null) {
          sayChanged(changedText);
        } else {
          toast.success(sharedText);
        }
        onShared();
      }
    );
  };
  return (
    <Dialog
      dismissible={!busy}
      onOpenChange={(open) => {
        // The close button too does nothing while it shares.
        if (!open && !busy) {
          onClose();
        }
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Share this memory?</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              They will read exactly what is below, as someone&apos;s own word,
              without your name. Your own memory stays yours alone, and you can
              take the copy back.
            </Trans>
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && choice !== undefined) {
                void share(choice);
              }
            }}
            {...stylex.props(styles.form)}
          >
            <div {...stylex.props(styles.said)}>
              <Text as="span" size="sm" weight="medium">
                <Trans>About {aboutShown}</Trans>
              </Text>
              {/* Every text a share copies shows, as the page's line shows it
                  (`MemoryTexts`), escaped. */}
              <MemoryTexts held={held} label={label} statement={said} />
              {from === null ? null : (
                <Text as="span" size="sm">
                  <Trans>True from {from}</Trans>
                </Text>
              )}
              {until === null ? null : (
                <Text as="span" size="sm">
                  <Trans>True until {until}</Trans>
                </Text>
              )}
            </div>
            <AudienceField
              busy={busy}
              choice={choice}
              loaded={loaded}
              onRetry={again}
              onPick={(picked) => {
                if (tried !== undefined && picked !== tried) {
                  setChange(crypto.randomUUID());
                  setTried(undefined);
                }
                setChosen(picked);
              }}
            />
            <ErrorText>{failure}</ErrorText>
          </form>
        </DialogBody>
        <DialogFooter>
          <DialogAction disabled={busy}>{t`Cancel`}</DialogAction>
          <Button
            disabled={busy || choice === undefined}
            form={formId}
            type="submit"
            variant="default"
          >
            {t`Share`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/**
 * Takes back `memory`, one the person shared: it stops being current for
 * everyone, and stays as history for those it was shared with.
 */
export const TakeBackButton = ({
  id,
  statement,
  read,
  onTakenBack,
}: {
  /** The shared memory's id. */
  id: string;
  /** What it says, or null when the person may no longer read it. */
  statement: string | null;
  /** The read of the page it is on: a failure shows until the next. */
  read: number;
  onTakenBack: () => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, ask } = useAsk(`unpublish#${id}`, `${read}`);
  const changedText = t`This memory has changed or is no longer yours to read. Look at it again first.`;
  return (
    <>
      <Button
        aria-label={
          statement === null
            ? t`Take back what you shared`
            : t`Take back what you shared: ${statement}`
        }
        disabled={busy}
        onClick={() => {
          void ask(
            async (memories) => await memories.unpublish(id),
            (outcome) => {
              if (outcome === "nothing") {
                sayChanged(changedText);
              }
              onTakenBack();
            }
          );
        }}
        size="sm"
        type="button"
        variant="outline"
      >
        {t`Take back`}
      </Button>
      <ErrorText>{failure}</ErrorText>
    </>
  );
};

/**
 * Opens a share of a memory about `entity` (`onShare`), named as the
 * panel names it: none for an entity it can't name as the person may
 * read it now, nor one about a person (core's `publishAs` takes neither).
 */
export const shareFor = (
  entity: BrainEntityListed | null | undefined,
  onShare: (memory: BrainMemoryShown, about: string) => void
): ((memory: BrainMemoryShown) => void) | undefined => {
  const name = entity?.name ?? null;
  // Named by a shared entity it stands for (a correction made it): a name
  // others said, never shared (core's `publishAs`).
  if (
    entity === undefined ||
    entity === null ||
    name === null ||
    entity.unreadable ||
    entity.borrowed ||
    entity.personalIdentifier ||
    entity.kind === "person"
  ) {
    return undefined;
  }
  return (memory) => {
    onShare(memory, name);
  };
};

/** What the person shared and hasn't taken back, as read at `changes`. */
export const useShared = (changes: number) =>
  usePaged(
    `shared#${changes}`,
    "shared",
    async (memories, next?: BrainStoreCursor) => {
      const page = await memories.shared(next);
      return { items: page.memories, next: page.next };
    },
    ({ id }: BrainSharedListed) => id
  );

/** Whom a shared memory is read by, in words: everyone, a team of theirs by name, or a team they've left. */
const AudienceLine = ({
  audience,
  teams,
}: {
  audience: BrainSharedListed["audience"];
  teams: Team[];
}) => {
  if (audience === "company") {
    return <Trans>Shared with everyone.</Trans>;
  }
  const team =
    audience === null
      ? undefined
      : teams.find(({ id }) => id === audience.team)?.name;
  return team === undefined ? (
    <Trans>Shared with a team you are no longer in.</Trans>
  ) : (
    <Trans>Shared with team {team}.</Trans>
  );
};

/** One memory the person shared: what it says while they may read it, whom with, when, and Take back. */
const SharedLine = ({
  id,
  audience,
  sharedAt,
  memory,
  teams,
  read,
  onChanged,
}: BrainSharedListed & {
  teams: Team[];
  read: number;
  onChanged: () => void;
}) => {
  const when = formatDate(sharedAt);
  return (
    <Item size="sm">
      <ItemContent>
        {memory === null ? (
          <Text as="span" size="sm" color="muted">
            <Trans>You can no longer read this memory.</Trans>
          </Text>
        ) : (
          <Text as="span" size="sm">
            <span {...stylex.props(styles.plain)}>{memory.statement}</span>
          </Text>
        )}
        <span {...stylex.props(styles.row)}>
          <Text as="span" size="xs" color="muted">
            <AudienceLine audience={audience} teams={teams} />
          </Text>
          <Text as="span" size="xs" color="muted">
            <Trans>Shared {when}</Trans>
          </Text>
        </span>
        <span {...stylex.props(styles.row)}>
          <TakeBackButton
            id={id}
            onTakenBack={onChanged}
            read={read}
            statement={memory?.statement ?? null}
          />
        </span>
      </ItemContent>
    </Item>
  );
};

/**
 * What the person shared and hasn't taken back, each with whom it is
 * shared with and Take back (what it says only while they may read it),
 * under a quiet disclosure, closed at first: none while they shared
 * nothing.
 */
export const SharedDisclosure = ({
  shared,
  teams,
  read,
  onChanged,
}: {
  shared: ReturnType<typeof useShared>;
  teams: Team[];
  /** The read of the page it is on. */
  read: number;
  onChanged: () => void;
}) => {
  const { first, items, next } = shared;
  if (first === undefined) {
    return null;
  }
  if (first.state !== "ready") {
    return <NotLoadedState again={shared.again} heading="h2" page={first} />;
  }
  if (items.length === 0 && next === null) {
    return null;
  }
  return (
    <Collapsible fitContent variant="plain">
      <CollapsibleTrigger weight="normal">
        <Trans>What you shared</Trans>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div {...stylex.props(styles.stack)}>
          <ItemGroup>
            {items.map(({ id, audience, sharedAt, memory }) => (
              <SharedLine
                audience={audience}
                id={id}
                key={id}
                memory={memory}
                onChanged={onChanged}
                read={read}
                sharedAt={sharedAt}
                teams={teams}
              />
            ))}
          </ItemGroup>
          <ShowMore listing={shared} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
};
