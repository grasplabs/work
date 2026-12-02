import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Button } from "@grasp-os/ui/components/button";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Field, FieldContent, FieldLabel } from "@grasp-os/ui/components/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@grasp-os/ui/components/input-group";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import {
  CheckIcon,
  Icon,
  LinkIcon,
  MessageCircleIcon,
  SendIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";

// Comments on the workflow canvas (concept/workflow-canvas only), as a
// design tool keeps them: a pin stands where someone pressed, in the
// drawing's own pixels, and opens to its thread: the messages, a reply
// field that knows @mentions, resolve and delete. Threads live in the
// caller's state; a real canvas keeps them with the workflow's draft.

/** One message in a thread. `time` is an ISO date. */
export interface CommentMessage {
  id: string;
  author: string;
  time: string;
  text: string;
}

/** A thread pinned to the canvas at (x, y), in the canvas world's pixels. */
export interface CommentThread {
  id: string;
  x: number;
  y: number;
  resolved: boolean;
  messages: CommentMessage[];
}

/** The people a message can mention (sample). */
const PEOPLE = ["Sanne de Wit", "Daan Visser", "Lotte Bakker"] as const;

const minuteMs = 60_000;

/** An ISO date `minutes` before now. */
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * minuteMs).toISOString();

/** How long ago `iso` was, short, in the page's language ("5 min. ago", "now"). */
const agoOf = (iso: string, locale: string) => {
  const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  const words = new Intl.RelativeTimeFormat(locale, {
    numeric: "auto",
    style: "short",
  });
  const steps = [
    { unit: "day", size: 86_400 },
    { unit: "hour", size: 3600 },
    { unit: "minute", size: 60 },
  ] as const;
  const step = steps.find((each) => Math.abs(seconds) >= each.size);
  return step === undefined
    ? words.format(0, "second")
    : words.format(Math.round(seconds / step.size), step.unit);
};

/** Three sample threads in the page's language (one resolved), positioned for a 640px-wide canvas world with cards at x 160–480. */
export const useSampleThreads = (): CommentThread[] => {
  const { t } = useLingui();
  return [
    {
      id: "sample-1",
      x: 488,
      y: 92,
      resolved: false,
      messages: [
        {
          id: "sample-1-1",
          author: "Sanne de Wit",
          time: minutesAgo(130),
          text: t`Should this wait for the signed quote before it emails the customer?`,
        },
        {
          id: "sample-1-2",
          author: "Daan Visser",
          time: minutesAgo(95),
          text: t`Yes, otherwise they get the welcome mail twice. @Lotte Bakker can you add the check?`,
        },
        {
          id: "sample-1-3",
          author: "Lotte Bakker",
          time: minutesAgo(42),
          text: t`On it. I'll put a condition right after the trigger.`,
        },
      ],
    },
    {
      id: "sample-2",
      x: 150,
      y: 300,
      resolved: false,
      messages: [
        {
          id: "sample-2-1",
          author: "Daan Visser",
          time: minutesAgo(8),
          text: t`The summary reads a bit long for Slack. Can we keep it to three lines?`,
        },
      ],
    },
    {
      id: "sample-3",
      x: 476,
      y: 452,
      resolved: true,
      messages: [
        {
          id: "sample-3-1",
          author: "Lotte Bakker",
          time: minutesAgo(1500),
          text: t`Which channel should the report go to?`,
        },
        {
          id: "sample-3-2",
          author: "Sanne de Wit",
          time: minutesAgo(1440),
          text: t`Sales, please. Finance reads it there too.`,
        },
      ],
    },
  ];
};

// ---- Placing ------------------------------------------------------------------------------------

/** Where a press on `layer` stands in its parent's own pixels, at any zoom. */
const placeOf = (event: MouseEvent<HTMLDivElement>) => {
  const layer = event.currentTarget;
  const box = layer.getBoundingClientRect();
  const scale = layer.offsetWidth === 0 ? 1 : box.width / layer.offsetWidth;
  return {
    x: Math.round((event.clientX - box.left) / scale),
    y: Math.round((event.clientY - box.top) / scale),
  };
};

// ---- Styles -------------------------------------------------------------------------------------

// The pin is concentric with its avatar: the avatar's circle, set in by space-1 on every side, so
// the pin's corner is the avatar's radius plus that inset.
const PIN_RADIUS = `calc(${size.avatarXs} / 2 + ${space[1]})`;
// The mention list sits in the popover's body: its corner is the panel's less the body's padding;
// an option inside it, the list's less the list's own inset.
const LIST_RADIUS = `max(0px, calc(${radius.xl} - ${space.popoverPadding}))`;
const OPTION_RADIUS = `max(0px, calc(${LIST_RADIUS} - ${space[1]}))`;
const HAIRLINE = `0 0 0 ${size.hairline} ${colors.border}`;
// The messages' room inside Damsko's popover (popupHeight, 20rem), leaving the header and the
// reply field theirs. Damsko has no token for a scrolling list's room in a popover.
const MESSAGES_HEIGHT = "11rem";
const HOVER = media.hover;
const STILL = media.reducedMotion;

const at = stylex.create({
  place: (x: number, y: number) => ({ left: x, top: y }),
});

const styles = stylex.create({
  // The layer over the drawing: it lets presses through to the canvas, all but its pins.
  layer: {
    position: "absolute",
    inset: 0,
    zIndex: 3,
    pointerEvents: "none",
  },
  // While placing, the drawing's empty space takes a press as the place for a new thread.
  catcher: {
    position: "absolute",
    inset: 0,
    pointerEvents: "auto",
    cursor: "crosshair",
  },
  // A point with no size at (x, y): the pin stands on it by its bottom-start corner, and the
  // thread opens from it. No transform here, so the thread's panel is placed in plain pixels.
  spot: {
    position: "absolute",
    width: 0,
    height: 0,
    pointerEvents: "auto",
    zIndex: 1,
  },
  spotOpen: { zIndex: 2 },
  pin: {
    position: "absolute",
    bottom: 0,
    left: 0,
    boxSizing: "border-box",
    display: "inline-flex",
    alignItems: "center",
    gap: space[1],
    height: `calc(${size.avatarXs} + 2 * ${space[1]})`,
    minWidth: `calc(${size.avatarXs} + 2 * ${space[1]})`,
    margin: 0,
    padding: space[1],
    borderWidth: 0,
    borderRadius: PIN_RADIUS,
    borderEndStartRadius: 0,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    color: colors.foreground,
    boxShadow: `${HAIRLINE}, ${shadow.md}`,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    cursor: "pointer",
    WebkitTapHighlightColor: "transparent",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: size.ringOffset,
    // Under a pointer it lifts a little; with reduced motion it stays put.
    transform: {
      default: "none",
      ":hover": {
        default: null,
        [HOVER]: `translateY(calc(-1 * ${size.hairline}))`,
        [STILL]: null,
      },
    },
    transitionProperty: "transform, opacity, box-shadow",
    transitionDuration: { default: duration.hover, [STILL]: "0s" },
    transitionTimingFunction: duration.ease,
  },
  // The open thread's pin: ringed in the accent.
  pinOpen: {
    boxShadow: `0 0 0 ${size.ringWidth} ${colors.ring}, ${shadow.md}`,
  },
  // A resolved thread steps back; open or under a pointer it comes forward again.
  pinResolved: {
    opacity: {
      default: size.opacityDisabled,
      ":hover": 1,
      ":focus-visible": 1,
    },
  },
  pinResolvedOpen: { opacity: 1 },
  // The count after the avatar, on the pin's own inset.
  count: {
    paddingInlineEnd: space[1],
  },
  // A resolved pin's check, in the avatar's own circle.
  check: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: size.avatarXs,
    height: size.avatarXs,
    borderRadius: radius.circle,
    backgroundColor: colors.successSubtle,
    color: colors.success,
  },
  // The thread: its header, the messages, the reply field.
  header: {
    display: "flex",
    alignItems: "center",
    gap: space[1],
    marginBlockStart: `calc(-1 * ${space[1]})`,
  },
  headerTitle: { flexGrow: 1, minWidth: 0 },
  // The messages scroll in their own room, so the reply field below always shows inside
  // Damsko's popover height.
  messages: {
    display: "grid",
    rowGap: space[4],
    maxHeight: MESSAGES_HEIGHT,
    overflowY: "auto",
    overscrollBehavior: "contain",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  message: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    columnGap: space[2],
    alignItems: "start",
  },
  messageBody: { display: "grid", rowGap: space[1], minWidth: 0 },
  byline: {
    display: "flex",
    alignItems: "baseline",
    gap: space[2],
    minWidth: 0,
  },
  words: { whiteSpace: "pre-wrap" },
  mention: { color: colors.foreground, fontWeight: font.weightMedium },
  // The people an @ can name, above the reply field.
  list: {
    display: "grid",
    rowGap: 0,
    margin: 0,
    padding: space[1],
    listStyle: "none",
    borderRadius: LIST_RADIUS,
    cornerShape: radius.shape,
    backgroundColor: colors.popover,
    boxShadow: `${HAIRLINE}, ${shadow.sm}`,
  },
  option: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    paddingBlock: space[1],
    paddingInline: space[2],
    borderRadius: OPTION_RADIUS,
    cornerShape: radius.shape,
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: { default: duration.hover, [STILL]: "0s" },
    transitionTimingFunction: duration.ease,
  },
  optionActive: { backgroundColor: colors.accent },
  hint: { flexGrow: 1 },
  // The list's toggle for resolved threads.
  panel: { display: "grid", rowGap: space[3] },
});

// ---- A message ------------------------------------------------------------------------------------

/** A message's words, with the people it mentions in ink. */
const Words = ({ text }: { text: string }) => {
  const pattern = new RegExp(`(@(?:${PEOPLE.join("|")}))`, "u");
  const parts = text.split(pattern);
  return (
    <Text size="sm">
      <span {...stylex.props(styles.words)}>
        {parts.map((part, index) =>
          pattern.test(part) ? (
            // A split string's parts never move: their place is their key.
            <span key={index} {...stylex.props(styles.mention)}>
              {part}
            </span>
          ) : (
            part
          )
        )}
      </span>
    </Text>
  );
};

const Message = ({ message }: { message: CommentMessage }) => {
  const { i18n } = useLingui();
  return (
    <li {...stylex.props(styles.message)}>
      <Avatar decorative name={message.author} size="xs">
        <AvatarFallback />
      </Avatar>
      <div {...stylex.props(styles.messageBody)}>
        <span {...stylex.props(styles.byline)}>
          <Text as="span" size="sm" truncate weight="medium">
            {message.author}
          </Text>
          <Text as="span" color="muted" size="xs">
            <time dateTime={message.time}>
              {agoOf(message.time, i18n.locale)}
            </time>
          </Text>
        </span>
        <Words text={message.text} />
      </div>
    </li>
  );
};

// ---- The reply field ----------------------------------------------------------------------------

/** The @ being typed before the caret, if any: where it starts and what follows it. */
const mentionAt = (text: string, caret: number) => {
  const before = text.slice(0, caret);
  const start = before.lastIndexOf("@");
  if (start === -1 || (start > 0 && !/\s/u.test(before[start - 1] ?? ""))) {
    return null;
  }
  const query = before.slice(start + 1);
  if (query.includes("\n") || query.length > 24) {
    return null;
  }
  const lower = query.toLowerCase();
  const people = PEOPLE.filter(
    (name) =>
      name.toLowerCase().startsWith(lower) ||
      name
        .toLowerCase()
        .split(" ")
        .some((word) => word.startsWith(lower))
  );
  return people.length === 0 ? null : { start, people };
};

const Composer = ({
  fresh,
  onSend,
  field,
}: {
  fresh: boolean;
  onSend: (text: string) => void;
  field: (element: HTMLTextAreaElement | null) => void;
}) => {
  const { t } = useLingui();
  const listId = useId();
  const own = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState("");
  const [mention, setMention] = useState<{
    start: number;
    people: readonly string[];
  } | null>(null);
  const [active, setActive] = useState(0);

  const attach = (element: HTMLTextAreaElement | null) => {
    own.current = element;
    field(element);
  };

  const read = (text: string) => {
    setDraft(text);
    const caret = own.current?.selectionStart ?? text.length;
    setMention(mentionAt(text, caret));
    setActive(0);
  };

  const pick = (name: string) => {
    if (mention === null) {
      return;
    }
    const caret = own.current?.selectionStart ?? draft.length;
    const inserted = `@${name} `;
    const next = draft.slice(0, mention.start) + inserted + draft.slice(caret);
    const after = mention.start + inserted.length;
    setDraft(next);
    setMention(null);
    // The caret goes after the name once the field holds it.
    requestAnimationFrame(() => {
      own.current?.focus();
      own.current?.setSelectionRange(after, after);
    });
  };

  const send = () => {
    const text = draft.trim();
    if (text === "") {
      return;
    }
    onSend(text);
    setDraft("");
    setMention(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (mention !== null) {
      const count = mention.people.length;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setActive(
          (active + (event.key === "ArrowDown" ? 1 : count - 1)) % count
        );
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(mention.people[active] ?? mention.people[0] ?? "");
        return;
      }
      if (event.key === "Escape") {
        // Closes the list, not the thread.
        event.preventDefault();
        event.stopPropagation();
        setMention(null);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };

  const optionId = (index: number) => `${listId}-${String(index)}`;
  const people = mention?.people ?? [];

  return (
    <>
      {mention === null ? null : (
        // A listbox the reply field drives (aria-activedescendant), so focus stays in the field as
        // a combobox's does; a <select> or <datalist> cannot stand beside a textarea or draw faces.
        <div
          aria-label={t`People`}
          id={listId}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- see above
          role="listbox"
          {...stylex.props(styles.list)}
        >
          {people.map((name, index) => (
            <div
              aria-selected={index === active}
              id={optionId(index)}
              key={name}
              onPointerDown={(event) => {
                // The field keeps focus; the name goes in.
                event.preventDefault();
                pick(name);
              }}
              onPointerEnter={() => {
                setActive(index);
              }}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an option of the listbox above
              role="option"
              {...stylex.props(
                styles.option,
                index === active && styles.optionActive
              )}
            >
              <Avatar decorative name={name} size="2xs">
                <AvatarFallback />
              </Avatar>
              {name}
            </div>
          ))}
        </div>
      )}
      <InputGroup>
        <InputGroupTextarea
          aria-activedescendant={
            mention === null ? undefined : optionId(active)
          }
          aria-autocomplete="list"
          aria-controls={mention === null ? undefined : listId}
          aria-label={fresh ? t`Comment` : t`Reply`}
          onKeyDown={onKeyDown}
          onValueChange={(value: string) => {
            read(value);
          }}
          placeholder={fresh ? t`Add a comment` : t`Reply`}
          ref={attach}
          rows={1}
          value={draft}
        />
        <InputGroupAddon align="block-end">
          <Text color="muted" size="xs" style={styles.hint}>
            {t`@ to mention someone`}
          </Text>
          <InputGroupButton
            aria-label={t`Send`}
            disabled={draft.trim() === ""}
            onClick={send}
            size="icon-xs"
            variant="default"
          >
            <Icon icon={SendIcon} />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </>
  );
};

// ---- A pin and its thread -----------------------------------------------------------------------

const Pin = ({
  thread,
  open,
  me,
  onOpen,
  onChange,
  onRemove,
}: {
  thread: CommentThread;
  open: boolean;
  me: string;
  onOpen: (open: boolean) => void;
  onChange: (next: CommentThread) => void;
  onRemove: () => void;
}) => {
  const { t } = useLingui();
  const field = useRef<HTMLTextAreaElement | null>(null);
  const [first] = thread.messages;
  const fresh = first === undefined;
  const author = first?.author ?? me;
  const replies = Math.max(0, thread.messages.length - 1);
  const count = thread.messages.length;

  let label = t`New comment`;
  if (!fresh) {
    label = thread.resolved
      ? t`${plural(replies, {
          one: `Resolved comment by ${author}, # reply`,
          other: `Resolved comment by ${author}, # replies`,
        })}`
      : t`${plural(replies, {
          one: `Comment by ${author}, # reply`,
          other: `Comment by ${author}, # replies`,
        })}`;
  }

  return (
    <div
      {...stylex.props(
        styles.spot,
        open && styles.spotOpen,
        at.place(thread.x, thread.y)
      )}
    >
      <Popover
        onOpenChange={(next) => {
          onOpen(next);
          // A new thread closed with nothing written leaves nothing behind.
          if (!next && fresh) {
            onRemove();
          }
        }}
        open={open}
      >
        <PopoverTrigger asChild>
          <button
            aria-label={label}
            type="button"
            {...stylex.props(
              styles.pin,
              open && styles.pinOpen,
              thread.resolved && styles.pinResolved,
              thread.resolved && open && styles.pinResolvedOpen
            )}
          >
            {thread.resolved ? (
              <span {...stylex.props(styles.check)}>
                <Icon icon={CheckIcon} />
              </span>
            ) : (
              <Avatar decorative name={author} size="xs">
                <AvatarFallback />
              </Avatar>
            )}
            {count > 1 ? (
              <span aria-hidden="true" {...stylex.props(styles.count)}>
                {count}
              </span>
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          initialFocus={() => field.current}
          side="right"
        >
          <div {...stylex.props(styles.header)}>
            <PopoverTitle style={styles.headerTitle}>
              {fresh ? t`New comment` : t`Comment`}
            </PopoverTitle>
            {fresh ? null : (
              <>
                <Button
                  aria-label={thread.resolved ? t`Reopen` : t`Resolve`}
                  aria-pressed={thread.resolved}
                  onClick={() => {
                    onChange({ ...thread, resolved: !thread.resolved });
                  }}
                  size="icon-sm"
                  tooltip={thread.resolved ? t`Reopen` : t`Resolve`}
                  variant="ghost"
                >
                  <Icon icon={CheckIcon} />
                </Button>
                <DropdownMenuMore
                  aria-label={t`More actions`}
                  items={[
                    {
                      label: t`Copy link`,
                      icon: LinkIcon,
                      onSelect: () => {
                        const link = new URL(window.location.href);
                        link.hash = `comment-${thread.id}`;
                        void navigator.clipboard.writeText(link.toString());
                      },
                    },
                    {
                      label: t`Delete thread`,
                      icon: TrashIcon,
                      variant: "destructive",
                      onSelect: onRemove,
                    },
                  ]}
                />
              </>
            )}
          </div>
          {fresh ? null : (
            <ol {...stylex.props(styles.messages)}>
              {thread.messages.map((message) => (
                <Message key={message.id} message={message} />
              ))}
            </ol>
          )}
          <Composer
            field={(element) => {
              field.current = element;
            }}
            fresh={fresh}
            onSend={(text) => {
              onChange({
                ...thread,
                messages: [
                  ...thread.messages,
                  {
                    id: crypto.randomUUID(),
                    author: me,
                    time: new Date().toISOString(),
                    text,
                  },
                ],
              });
            }}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
};

/** A layer that fills its positioned parent (position absolute, inset 0). Draws each thread as a pin at (x, y) in the parent's px coordinates. While `placing`, a press on the layer's empty area adds a new thread there (with an empty message list) and opens its composer, then calls onPlaced(). When not placing, the layer itself must not catch pointer events (pins still do). */
export const CommentLayer = ({
  threads,
  onThreadsChange,
  placing,
  onPlaced,
  me,
  openId,
  onOpenChange,
}: {
  threads: CommentThread[];
  onThreadsChange: (next: CommentThread[]) => void;
  placing: boolean;
  onPlaced: () => void;
  me: string;
  openId?: string | null;
  onOpenChange?: (id: string | null) => void;
}) => {
  const [ownOpen, setOwnOpen] = useState<string | null>(null);
  const shown = openId === undefined ? ownOpen : openId;
  const show = (id: string | null) => {
    setOwnOpen(id);
    onOpenChange?.(id);
  };

  return (
    <div {...stylex.props(styles.layer)}>
      {placing ? (
        // A pointer's place on the drawing; the pins and their threads are the keyboard's way.
        <div
          aria-hidden="true"
          onClick={(event) => {
            const place = placeOf(event);
            const id = crypto.randomUUID();
            onThreadsChange([
              ...threads,
              { id, ...place, resolved: false, messages: [] },
            ]);
            show(id);
            onPlaced();
          }}
          {...stylex.props(styles.catcher)}
        />
      ) : null}
      {threads.map((thread) => (
        <Pin
          key={thread.id}
          me={me}
          onChange={(next) => {
            onThreadsChange(
              threads.map((each) => (each.id === next.id ? next : each))
            );
          }}
          onOpen={(next) => {
            if (next) {
              show(thread.id);
            } else if (shown === thread.id) {
              show(null);
            }
          }}
          onRemove={() => {
            onThreadsChange(threads.filter((each) => each.id !== thread.id));
            if (shown === thread.id) {
              show(null);
            }
          }}
          open={shown === thread.id}
          thread={thread}
        />
      ))}
    </div>
  );
};

// ---- The list -----------------------------------------------------------------------------------

const Row = ({
  thread,
  onOpen,
}: {
  thread: CommentThread;
  onOpen: (id: string) => void;
}) => {
  const { t, i18n } = useLingui();
  const [first] = thread.messages;
  const last = thread.messages.at(-1);
  if (first === undefined || last === undefined) {
    return null;
  }
  const replies = thread.messages.length - 1;
  const { author } = first;
  const when = agoOf(last.time, i18n.locale);
  const line = first.text.split("\n")[0] ?? "";
  return (
    <Item
      onClick={() => {
        onOpen(thread.id);
      }}
      size="sm"
    >
      <ItemMedia align="start">
        <Avatar name={author} size="sm">
          <AvatarFallback />
        </Avatar>
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{line}</ItemTitle>
        <ItemDescription>
          {replies === 0
            ? t`${author}, ${when}`
            : t`${plural(replies, {
                one: `${author}, # reply, ${when}`,
                other: `${author}, # replies, ${when}`,
              })}`}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
};

/** A list of all threads (open first, resolved after), each row: author avatar, first line, reply count, time; press opens that thread (onOpen(id)). A toggle to show resolved ones. Fits a ~20rem side panel. */
export const CommentsList = ({
  threads,
  onOpen,
}: {
  threads: CommentThread[];
  onOpen: (id: string) => void;
}) => {
  const { t } = useLingui();
  const [showResolved, setShowResolved] = useState(false);
  const posted = threads.filter((thread) => thread.messages.length > 0);
  const open = posted.filter((thread) => !thread.resolved);
  const resolved = posted.filter((thread) => thread.resolved);
  const shown = showResolved ? [...open, ...resolved] : open;

  return (
    <div {...stylex.props(styles.panel)}>
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel>{t`Show resolved`}</FieldLabel>
        </FieldContent>
        <Switch checked={showResolved} onCheckedChange={setShowResolved} />
      </Field>
      {shown.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia icon={MessageCircleIcon} variant="icon" />
            <EmptyTitle>{t`No open comments`}</EmptyTitle>
            <EmptyDescription>
              {t`Pick the comment tool and press anywhere on the canvas to start one.`}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup>
          {shown.map((thread) => (
            <Row key={thread.id} onOpen={onOpen} thread={thread} />
          ))}
        </ItemGroup>
      )}
    </div>
  );
};
