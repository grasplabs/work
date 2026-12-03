import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@grasp-os/ui/components/avatar";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import { Field, FieldContent, FieldLabel } from "@grasp-os/ui/components/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ArrowUpRightIcon,
  CheckIcon,
  FileIcon,
  Icon,
  VideoIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import type { DraftStatus } from "../draft/draft.tsx";
import { DraftText } from "../draft/draft.tsx";
import { MessageDraft } from "../draft/message.tsx";
import { untilDamsko } from "../until-damsko.ts";
import { Fold } from "./fold.tsx";
import { photoOf } from "./photos.ts";
import { Inset } from "./rich.tsx";
import { sessionStore } from "./session.ts";
import type { ToolCard } from "./tools-day.ts";

// What the cards from other tools hold (clean-day.tsx), each made for its
// work and each working in place, its state kept for the session: a
// document to approve or send back with a note, a mention or a comment to
// answer, an issue's status, a lead to take, a task to tick off, a call to
// join. Every one ends in a quiet line with Undo. Their text keeps to the
// card's three styles: the body, and muted meta.

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: space["4"] },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  centred: { alignSelf: "center" },
  plain: { fontWeight: font.weightNormal },
  // A quote: who wrote it, then their words at the body's size.
  quote: { display: "flex", flexDirection: "column", gap: space["1"] },
  status: { minWidth: "10rem" },
  check: { paddingInline: space["3"] },
});

const wait = async (ms: number) => {
  // oxlint-disable-next-line promise/avoid-new -- setTimeout has no promise form in browsers
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

const now = () => new Date().toISOString();

/** A card's life in the session: done or not, when, and what it holds as changed. */
interface ToolState {
  done: boolean;
  doneAt?: string;
  /** The note sent back with a document, or the reply's words. */
  text: string;
  /** Asking for changes: the note open. */
  noting: boolean;
  status: DraftStatus;
  /** An issue's place on the board. */
  stage: string;
  before?: string;
}

const toolStore = sessionStore<ToolState>();

const useTool = (card: ToolCard) =>
  toolStore.useValue(card.id, {
    done: false,
    text: card.reply ?? "",
    noting: false,
    status: "ready",
    stage: "todo",
  });

/** A short time, as the sent lines say it. */
const useClock = () => {
  const { i18n } = useLingui();
  return (iso: string) =>
    new Intl.DateTimeFormat(i18n.locale, {
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
};

/** The quiet line a card ends in once done, and its Undo. */
const DoneLine = ({ words, onUndo }: { words: string; onUndo: () => void }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.row, untilDamsko.regularLabels)}>
      <output>
        <Text as="span" color="muted" size="sm">
          <Icon icon={CheckIcon} /> {words}
        </Text>
      </output>
      <Button onClick={onUndo} size="xs" variant="ghost">
        {t({ message: "Undo", context: "takes a change back" })}
      </Button>
    </div>
  );
};

/** What was written and by whom, in the card's inset. */
const Quote = ({ quote }: { quote: NonNullable<ToolCard["quote"]> }) => (
  <Item size="sm">
    <ItemMedia style={styles.centred}>
      <Avatar decorative name={quote.from.name} size="sm">
        <AvatarImage src={photoOf(quote.from.name)} />
        <AvatarFallback />
      </Avatar>
    </ItemMedia>
    <ItemContent>
      <ItemTitle>
        <span {...stylex.props(styles.plain)}>{quote.text}</span>
      </ItemTitle>
      <ItemDescription>
        {quote.from.name} · {quote.when}
      </ItemDescription>
    </ItemContent>
  </Item>
);

/** A document, an issue, a contact: its mark, its name and one line. */
const Thing = ({
  thing,
  icon = FileIcon,
  href,
  open,
}: {
  thing: NonNullable<ToolCard["thing"]>;
  icon?: IconData;
  href: string;
  /** "Open in SharePoint". */
  open: string;
}) => (
  <Item size="sm">
    <ItemMedia style={styles.centred} variant="icon">
      <Icon icon={icon} />
    </ItemMedia>
    <ItemContent>
      <ItemTitle>
        <span {...stylex.props(styles.plain)}>{thing.name}</span>
      </ItemTitle>
      <ItemDescription>{thing.meta}</ItemDescription>
    </ItemContent>
    <ItemActions style={styles.centred}>
      <Button aria-label={open} asChild size="icon-sm" variant="ghost">
        <a href={href} rel="noopener noreferrer" target="_blank">
          <Icon icon={ArrowUpRightIcon} />
        </a>
      </Button>
    </ItemActions>
  </Item>
);

/** The card's inset: what it holds, as rows. */
const Holds = ({ card, app }: { card: ToolCard; app: string }) => {
  const { t } = useLingui();
  return card.quote === undefined && card.thing === undefined ? null : (
    <Inset>
      <ItemGroup aria-label={card.title} separated>
        {card.thing === undefined ? null : (
          <Thing href={card.href} open={t`Open in ${app}`} thing={card.thing} />
        )}
        {card.quote === undefined ? null : <Quote quote={card.quote} />}
      </ItemGroup>
    </Inset>
  );
};

/**
 * A document to approve (SharePoint), or anything else with one yes
 * (the general card): Approve, or Request changes with a note to send
 * back; then the line that says which, with Undo.
 */
export const ApproveBody = ({
  card,
  app,
  approve,
  changes = true,
  bare = false,
}: {
  card: ToolCard;
  app: string;
  /** The one action's words ("Approve", "Approve leave"). */
  approve: string;
  /** Whether it can be sent back with a note. */
  changes?: boolean;
  /** In a frame whose footer approves: the note's way back alone here. */
  bare?: boolean;
}) => {
  const { t } = useLingui();
  const clock = useClock();
  const [state, setState] = useTool(card);
  const done = () => {
    if (!state.done) {
      return null;
    }
    const at = clock(state.doneAt ?? now());
    return (
      <DoneLine
        onUndo={() => {
          setState((was) => ({ ...was, done: false, noting: false }));
        }}
        words={
          state.noting
            ? t`Sent back with your note · ${at}`
            : t`Approved · ${at}`
        }
      />
    );
  };
  return (
    <div {...stylex.props(styles.stack)}>
      <Holds app={app} card={card} />
      <Fold open={state.noting && !state.done}>
        <Textarea
          aria-label={t`A note with your changes`}
          onValueChange={(text) => {
            setState((was) => ({ ...was, text }));
          }}
          placeholder={t`What should change?`}
          // Opened, the note takes the focus.
          ref={(node) => node?.focus()}
          rows={2}
          value={state.text}
        />
      </Fold>
      {done() ??
        // On the day the card's own foot holds these, and an empty row
        // would leave its gap above that foot.
        (bare ? null : (
          <div {...stylex.props(styles.row, untilDamsko.regularLabels)}>
            <Button
              onClick={async () => {
                setState((was) => ({ ...was, status: "sending" }));
                await wait(700);
                setState((was) => ({
                  ...was,
                  done: true,
                  doneAt: now(),
                  status: "ready",
                }));
              }}
              status={state.status === "sending" ? "loading" : "idle"}
            >
              {state.noting ? t`Send back` : approve}
            </Button>

            {changes && !state.noting ? (
              <Button
                onClick={() => {
                  setState((was) => ({ ...was, noting: true }));
                }}
                variant="outline"
              >
                {t`Request changes`}
              </Button>
            ) : null}
            {state.noting ? (
              <Button
                onClick={() => {
                  setState((was) => ({ ...was, noting: false }));
                }}
                variant="ghost"
              >
                {t({
                  message: "Cancel",
                  context: "closes the note without sending",
                })}
              </Button>
            ) : null}
          </div>
        ))}
    </div>
  );
};

/**
 * A mention, a comment or a question to answer (Notion, Google Docs,
 * Figma, Teams): what was written in the inset, then the reply Grasp
 * drafted on the Draft family's message frame, to change and send.
 */
export const ReplyBody = ({
  card,
  app,
  mark,
  place,
  bare = false,
}: {
  card: ToolCard;
  app: string;
  mark?: IconData | undefined;
  /** Where the reply goes ("Launch plan", "#operations"). */
  place: string;
  /** In a frame whose footer sends: the reply's words in place, no frame of its own. */
  bare?: boolean;
}) => {
  const { t } = useLingui();
  const [state, setState] = useTool(card);
  if (bare) {
    return (
      <div {...stylex.props(styles.stack)}>
        <Holds app={app} card={card} />
        <Inset plain>
          <DraftText
            label={t`Your reply`}
            onValueChange={(text) => {
              setState((was) => ({ ...was, text }));
            }}
            value={state.text}
          />
        </Inset>
      </div>
    );
  }
  const tile = (
    <BrandIcon decorative logo={mark} name={app} size="xs" tile={false} />
  );
  return (
    <div {...stylex.props(styles.stack)}>
      <Holds app={app} card={card} />
      <MessageDraft
        doneAt={state.doneAt}
        draft={{ to: { name: place, mark: tile }, text: state.text }}
        fill
        onDismiss={() => {
          setState((was) => ({ ...was, status: "dismissed" }));
        }}
        onDraftChange={(next) => {
          setState((was) => ({ ...was, text: next.text }));
        }}
        onRestore={() => {
          setState((was) => ({ ...was, status: "ready" }));
        }}
        onSend={async () => {
          setState((was) => ({ ...was, status: "sending" }));
          await wait(800);
          setState((was) => ({ ...was, status: "sent", doneAt: now() }));
        }}
        onUndo={() => {
          setState((was) => ({ ...was, status: "ready" }));
        }}
        status={state.status}
      />
    </div>
  );
};

/** An issue assigned to the person (Linear): its row, and its status to move, with Undo. */
export const IssueBody = ({ card, app }: { card: ToolCard; app: string }) => {
  const { t } = useLingui();
  const [state, setState] = useTool(card);
  const stages = [
    {
      value: "todo",
      label: t({ message: "Todo", context: "an issue's status" }),
    },
    {
      value: "progress",
      label: t({ message: "In progress", context: "an issue's status" }),
    },
    {
      value: "done",
      label: t({ message: "Done", context: "an issue's status" }),
    },
  ];
  const label = stages.find(({ value }) => value === state.stage)?.label ?? "";
  return (
    <div {...stylex.props(styles.stack)}>
      <Holds app={app} card={card} />
      <div {...stylex.props(styles.row, untilDamsko.regularLabels)}>
        <Select
          items={stages}
          onValueChange={(value) => {
            if (value !== null && value !== state.stage) {
              setState((was) => ({ ...was, before: was.stage, stage: value }));
            }
          }}
          value={state.stage}
        >
          <SelectTrigger aria-label={t`Status`} size="sm" style={styles.status}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent />
        </Select>
        {state.before === undefined ? null : (
          <DoneLine
            onUndo={() => {
              setState((was) => ({
                ...was,
                stage: was.before ?? was.stage,
                before: undefined,
              }));
            }}
            words={t`Moved to ${label} in ${app}`}
          />
        )}
      </div>
    </div>
  );
};

/** A lead nobody owns (HubSpot): the contact, and Assign to me, with Undo. */
export const LeadBody = ({ card, app }: { card: ToolCard; app: string }) => {
  const { t } = useLingui();
  const [state, setState] = useTool(card);
  return (
    <div {...stylex.props(styles.stack)}>
      <Holds app={app} card={card} />
      {state.done ? (
        <DoneLine
          onUndo={() => {
            setState((was) => ({ ...was, done: false }));
          }}
          words={t`Yours now in ${app}`}
        />
      ) : (
        <div {...stylex.props(styles.row, untilDamsko.regularLabels)}>
          <Button
            onClick={() => {
              setState((was) => ({ ...was, done: true, doneAt: now() }));
            }}
          >
            {t`Assign to me`}
          </Button>
        </div>
      )}
    </div>
  );
};

/** A task due (Asana): ticked off in place, with Undo. */
export const TaskBody = ({ card, app }: { card: ToolCard; app: string }) => {
  const { t } = useLingui();
  const [state, setState] = useTool(card);
  const name = card.thing?.name ?? card.title;
  return (
    <div {...stylex.props(styles.stack)}>
      <Inset plain>
        <Field orientation="horizontal">
          <Checkbox
            checked={state.done}
            onCheckedChange={(checked) => {
              setState((was) => ({ ...was, done: checked === true }));
            }}
          />
          <FieldContent>
            <FieldLabel>{name}</FieldLabel>
            <Text as="span" color="muted" size="sm">
              {card.thing?.meta ?? ""}
            </Text>
          </FieldContent>
        </Field>
      </Inset>
      {state.done ? (
        <DoneLine
          onUndo={() => {
            setState((was) => ({ ...was, done: false }));
          }}
          words={t`Done in ${app}`}
        />
      ) : null}
    </div>
  );
};

/** A call (Zoom): what and when, and Join. */
export const CallBody = ({ card, app }: { card: ToolCard; app: string }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.stack)}>
      <Holds app={app} card={card} />
      <div {...stylex.props(styles.row, untilDamsko.regularLabels)}>
        <Button asChild>
          <a href={card.href} rel="noopener noreferrer" target="_blank">
            <Icon icon={VideoIcon} />
            {t({ message: "Join", context: "joins a video meeting" })}
          </a>
        </Button>
      </div>
    </div>
  );
};

/** An issue's status, set from a frame's footer: moved on, with the line that says so. */
export const useIssueStage = (card: ToolCard) => {
  const [, setState] = useTool(card);
  return (stage: string) => {
    setState((was) => ({ ...was, before: was.stage, stage }));
  };
};

/**
 * A document's way back run from a frame's footer: the note open, its
 * words, closing it, and sending it back.
 */
export const useApproveNote = (card: ToolCard) => {
  const [state, setState] = useTool(card);
  return {
    noting: state.noting && !state.done,
    empty: state.text.trim() === "",
    toggle: () => {
      setState((was) => ({ ...was, noting: !was.noting }));
    },
    send: async () => {
      setState((was) => ({ ...was, status: "sending" }));
      await wait(700);
      setState((was) => ({
        ...was,
        done: true,
        doneAt: now(),
        status: "ready",
      }));
    },
  };
};
