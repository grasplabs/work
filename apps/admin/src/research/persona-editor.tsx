/**
 * Creating a persona, or saving a new revision of one. A revision is never
 * changed once saved: editing writes the next revision, and invites keep
 * the revision they were created with.
 *
 * Two tabs, so neither part buries the other on a phone: Profile (who they
 * are and their background) and Facts (what an interviewer should uncover,
 * filed by topic, each topic closed until opened, each fact with a depth).
 * Both stay in the form while the other shows, so nothing typed is lost
 * moving between them, and once anything has changed Escape or a press
 * outside no longer closes the dialog. A search finds a fact among many; it
 * only narrows what shows, so every fact is still saved, and a refused save
 * shows the tab, the topic and the field to fix, ending a search that hides
 * it.
 *
 * A fact reads as one line: its words, edited where they stand, and one
 * quiet button that says its depth and opens everything else (its depth,
 * the topic to move it to, removing it). Moving it shows the topics in that
 * same menu, one level at every width, with a way back. A fact removed can
 * be put back from the line left in its topic.
 */
import {
  factDepths,
  maxPersonaFacts,
  topicDepths,
  personaInputSchema,
  personaTopics,
} from "@grasp-os/shared/interview-lab";
import type {
  FactDepth,
  FactGuide,
  PersonaTopic,
  PersonaVersion,
} from "@grasp-os/shared/interview-lab";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@grasp-os/ui/components/accordion";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Combobox } from "@grasp-os/ui/components/combobox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import { ScrollArea } from "@grasp-os/ui/components/scroll-area";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  EllipsisIcon,
  FolderIcon,
  Icon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
  UndoIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import { flushSync } from "react-dom";

import { Choice } from "../admin/choice.tsx";
import { requestLab } from "./manage.ts";
import {
  depthHints,
  depthWords,
  FactSearchStatus,
  FactTools,
  guidesOf,
  topicHints,
  topicWords,
  useFactSearch,
} from "./persona-facts.tsx";
import { kindWords } from "./words.ts";

const styles = stylex.create({
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
    gap: space["4"],
  },
  panel: { display: "grid", gap: space["3"] },
  facts: { display: "grid", gap: space["2"] },
  // On a phone, let the words use the full line. The topic and options
  // then share a second line, so an unfiled fact still has one action row.
  fact: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "start",
    columnGap: space["1"],
    rowGap: space["1"],
  },
  words: { gridColumn: { default: "1", "@media (width < 28rem)": "1 / -1" } },
  end: {
    gridColumn: "2",
    display: "flex",
    alignItems: "center",
    minHeight: {
      default: size.controlDefault,
      [media.pointerCoarse]: size.tapTarget,
    },
  },
  topicMenu: {
    display: "flex",
    flexDirection: "column",
    maxHeight: `calc(var(--available-height, ${size.popupHeight}) - 2 * ${space.popupPadding})`,
  },
  openTopics: { maxHeight: `var(--available-height, ${size.popupHeight})` },
  options: {
    minHeight: {
      default: size.controlSm,
      [media.pointerCoarse]: size.tapTarget,
    },
  },
  depth: {
    minWidth: { default: "6.25rem", "@media (width < 28rem)": "auto" },
    textAlign: "end",
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  pickTopic: { gridColumn: "1", gridRow: "2", justifySelf: "start" },
  // What was removed, cut to one line, and the way to put it back.
  undo: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  gone: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  add: { justifySelf: "start" },
  depths: {
    display: "grid",
    gap: space["2"],
    margin: 0,
    paddingBlockStart: space["2"],
    paddingInlineStart: space["5"],
    color: colors.bodyForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  // What to fix, between the part that scrolls and the actions: always in view beside Save.
  problem: { marginInline: space["6"], marginBlockStart: space["4"] },
});

/**
 * A fact being edited. Its words and its guide stay in one row, so removing
 * or moving a fact never shifts another fact's topic or depth. Facts of an
 * older revision have no guide until staff choose a topic.
 */
interface FactRow {
  key: string;
  text: string;
  guide: FactGuide | null;
}

const rowsOf = (persona: PersonaVersion | undefined): FactRow[] => {
  const guides = persona === undefined ? null : guidesOf(persona);
  return (persona?.facts ?? []).map((text, index) => ({
    key: crypto.randomUUID(),
    text,
    guide: guides?.[index] ?? null,
  }));
};

/** What to fix, and where: a field of the form by its name, or a fact's row by its key. */
interface Problem {
  words: string;
  field?: string;
  row?: string;
  /** The topic whose Add fact button to go to, when there is no fact at all. */
  add?: PersonaTopic;
}

/** The facts and their guides to save, with the rows they came from, or what to fix first. */
const factsOf = (
  rows: readonly FactRow[]
):
  | { facts: string[]; factGuides?: FactGuide[]; kept: FactRow[] }
  | { problem: Problem } => {
  const kept = rows
    .map((row) => ({ ...row, text: row.text.trim() }))
    .filter((row) => row.text !== "");
  const guides = kept.flatMap((row) => (row.guide === null ? [] : [row.guide]));
  if (kept.length === 0) {
    return {
      problem: { words: "Add at least one fact.", add: personaTopics[0] },
    };
  }
  if (guides.length > 0 && guides.length < kept.length) {
    return {
      problem: {
        words: "Choose a topic for every fact under “Needs a topic”.",
        row: kept.find((row) => row.guide === null)?.key,
      },
    };
  }
  const facts = kept.map((row) => row.text);
  return guides.length === 0
    ? { facts, kept }
    : { facts, factGuides: guides, kept };
};

const profileWords = "Keep job title, company, and team to 80 characters each.";
const factWords = `Keep up to ${maxPersonaFacts} facts, at most 500 characters each.`;
/** What to fix in each field the persona's schema may refuse. */
const fieldWords: Record<string, string> = {
  name: "Enter a name (up to 80 characters).",
  background: "Enter a background (up to 4,000 characters).",
  title: profileWords,
  company: profileWords,
  team: profileWords,
  facts: factWords,
  factGuides: factWords,
};

/** What to fix first, and where, for the first field the persona's schema refused. */
const problemOf = (
  issues: readonly { path: PropertyKey[] }[],
  kept: readonly FactRow[]
): Problem => {
  const [field, index] = issues[0]?.path ?? [];
  if (typeof field !== "string" || !Object.hasOwn(fieldWords, field)) {
    return { words: "Check the persona details and try again." };
  }
  const words = fieldWords[field] ?? "";
  if (field === "facts" || field === "factGuides") {
    return {
      words,
      row: typeof index === "number" ? kept[index]?.key : undefined,
    };
  }
  return { words, field };
};

type Section = PersonaTopic | "none";
type Part = "profile" | "facts";

const sectionOf = (row: FactRow): Section => row.guide?.topic ?? "none";

const sectionWords = (section: Section) =>
  section === "none" ? "Needs a topic" : topicWords[section];

/**
 * A fact's own name, so each of its controls says which fact it is for:
 * "Workflow fact 2", "fact 1 without a topic".
 */
const factName = (section: Section, place: number) =>
  section === "none"
    ? `fact ${place} without a topic`
    : `${topicWords[section]} fact ${place}`;

const topicItems = personaTopics.map((topic) => ({
  value: topic,
  label: topicWords[topic],
}));
const kindItems = (["own", "lead"] as const).map((kind) => ({
  value: kind,
  label: kindWords[kind],
}));

const capital = (words: string) =>
  `${words.charAt(0).toLocaleUpperCase()}${words.slice(1)}`;

// Sections open at first: an older revision's facts without a topic, or the
// first topic of a new persona, so the first fact is one press away.
const openedFor = (rows: readonly FactRow[]): string[] => {
  if (rows.some((row) => row.guide === null)) {
    return ["none"];
  }
  return rows.length === 0 ? [personaTopics[0]] : [];
};

/**
 * Where focus goes as a fact's menu closes: it stays where the act chosen
 * put it (the fact moved, the way to put it back), else it goes back to the
 * menu's button, by its id.
 */
const focusAfter = (button: string) => () => {
  const active = document.activeElement;
  return active instanceof HTMLElement &&
    active !== document.body &&
    active.closest('[role="menu"]') === null
    ? active
    : document.querySelector<HTMLElement>(`#${CSS.escape(button)}`);
};

/**
 * Shows the other view of a fact's open menu in place, with focus on the
 * item `target` finds in it. Focus waits on the menu itself while the item
 * it was on goes, so the menu keeps it and stays open. The menu is found by
 * its button, as a press by an agent comes with no element.
 */
const turnMenu = (button: string, show: () => void, target: string) => {
  const content = document
    .querySelector(`#${CSS.escape(button)}`)
    ?.getAttribute("aria-controls");
  const menu =
    content === undefined || content === null
      ? null
      : document.querySelector<HTMLElement>(`#${CSS.escape(content)}`);
  menu?.focus({ preventScroll: true });
  flushSync(show);
  menu?.querySelector<HTMLElement>(target)?.focus();
};

/** A fact taken out, with where it stood, to put back as it was. */
interface Removed {
  row: FactRow;
  index: number;
  section: Section;
}

/**
 * One fact being edited: its words where they stand, and one button that
 * says its depth and opens the rest. A fact without a topic asks for one
 * under its words instead, as its depth waits on it.
 */
const FactLine = ({
  row,
  name,
  idOf,
  invalid,
  problemId,
  onText,
  onEnter,
  onDepth,
  onMove,
  onRemove,
}: {
  row: FactRow;
  /** The fact's own name: "Workflow fact 2". */
  name: string;
  idOf: (part: string) => string;
  /** Refused on the last save. */
  invalid: boolean;
  problemId: string;
  onText: (text: string) => void;
  onEnter: () => void;
  onDepth: (depth: FactDepth) => void;
  onMove: (topic: PersonaTopic) => void;
  onRemove: () => void;
}) => {
  const optionsId = idOf(`options-${row.key}`);
  const { guide } = row;
  // What the fact's menu shows: its options, or the topics to move it to.
  const [view, setView] = useState<"options" | "topics">("options");
  const wrong = invalid
    ? { "aria-invalid": true as const, "aria-describedby": problemId }
    : {};
  return (
    <div {...stylex.props(styles.fact)}>
      <Textarea
        style={styles.words}
        id={idOf(`fact-${row.key}`)}
        aria-label={capital(name)}
        rows={1}
        value={row.text}
        maxLength={500}
        {...(guide === null ? {} : wrong)}
        onKeyDown={(event) => {
          // One fact is one line: Enter goes on to the next fact, never breaking this one nor sending the form.
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onEnter();
          }
        }}
        onChange={(event) => {
          onText(event.currentTarget.value);
        }}
      />
      <div {...stylex.props(styles.end)}>
        <DropdownMenu
          onOpenChange={(next) => {
            if (next) {
              setView("options");
            }
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              id={optionsId}
              variant="ghost"
              size="sm"
              style={styles.options}
              aria-label={
                guide === null
                  ? `Options for ${name}`
                  : `Options for ${name}: ${depthWords(guide.depth)}`
              }
            >
              {guide === null ? null : (
                <span aria-hidden="true" {...stylex.props(styles.depth)}>
                  {depthWords(guide.depth)}
                </span>
              )}
              <Icon icon={EllipsisIcon} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            finalFocus={focusAfter(optionsId)}
            style={view === "topics" && styles.openTopics}
          >
            {guide !== null && view === "topics" ? (
              <div {...stylex.props(styles.topicMenu)}>
                <DropdownMenuItem
                  icon={ChevronLeftIcon}
                  closeOnSelect={false}
                  onSelect={() => {
                    // Back on Move to topic, the first plain item after the depths.
                    turnMenu(
                      optionsId,
                      () => {
                        setView("options");
                      },
                      '[role="menuitem"]'
                    );
                  }}
                >
                  Back
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <ScrollArea type="auto">
                  <DropdownMenuRadioGroup
                    value={guide.topic}
                    onValueChange={(value) => {
                      const topic = personaTopics.find(
                        (each) => each === value
                      );
                      if (topic !== undefined) {
                        onMove(topic);
                      }
                    }}
                  >
                    <DropdownMenuLabel>{`Move to topic · ${personaTopics.length} topics`}</DropdownMenuLabel>
                    {personaTopics.map((topic) => (
                      <DropdownMenuRadioItem
                        key={topic}
                        value={topic}
                        closeOnSelect
                      >
                        {topicWords[topic]}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </ScrollArea>
              </div>
            ) : (
              <>
                {guide === null ? null : (
                  <>
                    <DropdownMenuRadioGroup
                      value={guide.depth}
                      onValueChange={(value) => {
                        const depth = factDepths.find((each) => each === value);
                        if (depth !== undefined) {
                          onDepth(depth);
                        }
                      }}
                    >
                      <DropdownMenuLabel>
                        Depth and score weight
                      </DropdownMenuLabel>
                      {factDepths.map((depth) => (
                        <DropdownMenuRadioItem
                          key={depth}
                          value={depth}
                          closeOnSelect
                        >
                          {depthWords(depth)}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      icon={FolderIcon}
                      closeOnSelect={false}
                      onSelect={() => {
                        // On the topic the fact is in, checked.
                        turnMenu(
                          optionsId,
                          () => {
                            setView("topics");
                          },
                          '[role="menuitemradio"][aria-checked="true"]'
                        );
                      }}
                    >
                      Move to topic
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuItem
                  variant="destructive"
                  icon={TrashIcon}
                  agentConfirm={`Removes ${name}; it can be put back until the persona is saved`}
                  onSelect={onRemove}
                >
                  Remove fact
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {guide === null ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              id={idOf(`topic-${row.key}`)}
              variant="outline"
              size="sm"
              aria-label={`Topic for ${name}`}
              style={styles.pickTopic}
              {...wrong}
            >
              Choose topic
              <Icon icon={ChevronDownIcon} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            finalFocus={focusAfter(idOf(`topic-${row.key}`))}
          >
            <DropdownMenuRadioGroup
              value={null}
              onValueChange={(value) => {
                const topic = personaTopics.find((each) => each === value);
                if (topic !== undefined) {
                  onMove(topic);
                }
              }}
            >
              <DropdownMenuLabel>Topic</DropdownMenuLabel>
              {personaTopics.map((topic) => (
                <DropdownMenuRadioItem key={topic} value={topic} closeOnSelect>
                  {topicWords[topic]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
};

export const PersonaEditor = ({
  persona,
  saved,
}: {
  /** The revision to start from; none for a new persona. */
  persona?: PersonaVersion;
  saved: (id: string | undefined) => void;
}) => {
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // A new persona's id, one each time the dialog opens: saving again after a
  // lost answer names the same persona, never a second one.
  const [newId, setNewId] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [rows, setRows] = useState<FactRow[]>([]);
  const [part, setPart] = useState<Part>("profile");
  // Restore in reverse order so each saved index matches the remaining rows.
  const [removals, setRemovals] = useState<Removed[]>([]);
  const removed = removals.at(-1);
  // Anything changed since the dialog opened: then only Cancel and the close button close it.
  const [dirty, setDirty] = useState(false);
  const search = useFactSearch();
  const opened = search.open;
  const setOpened = search.setOpen;
  const idOf = (name: string) => `${formId}-${name}`;
  const focusOn = (id: string) => {
    const target = document.querySelector(`#${CSS.escape(idOf(id))}`);
    if (target instanceof HTMLElement) {
      target.focus();
    }
  };
  const changeRows = (next: (current: FactRow[]) => FactRow[]) => {
    setRows(next);
    setDirty(true);
  };
  const change = (next: boolean) => {
    if (!busy) {
      if (next) {
        const start = rowsOf(persona);
        setNewId(crypto.randomUUID());
        setRows(start);
        setPart("profile");
        setRemovals([]);
        setDirty(false);
        search.reset(openedFor(start));
      }
      setOpen(next);
      setProblem(null);
    }
  };
  const edit = (key: string, patch: Partial<FactRow>) => {
    changeRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...patch } : row))
    );
  };
  // A new fact in its topic, with focus in it to type at once.
  const add = (topic: PersonaTopic) => {
    const key = crypto.randomUUID();
    flushSync(() => {
      changeRows((current) => [
        ...current,
        { key, text: "", guide: { topic, depth: topicDepths[topic] } },
      ]);
      // A fact added while searching shows, though it holds none of the words yet.
      search.keep(key);
    });
    focusOn(`fact-${key}`);
  };
  // The fact filed under another topic, that topic opened and focus in the fact there.
  const move = (row: FactRow, topic: PersonaTopic) => {
    flushSync(() => {
      edit(row.key, {
        guide: { topic, depth: row.guide?.depth ?? topicDepths[topic] },
      });
      setOpened((current) => [...new Set([...current, topic])]);
    });
    focusOn(`fact-${row.key}`);
  };
  // The fact gone, with focus on the way to put it back. A blank one goes
  // for good, with focus on its topic's Add fact, or the Facts tab when it had none.
  const remove = (row: FactRow) => {
    const section = sectionOf(row);
    const index = rows.findIndex((each) => each.key === row.key);
    const kept = row.text.trim() !== "";
    flushSync(() => {
      changeRows((current) => current.filter((each) => each.key !== row.key));
      if (kept) {
        setRemovals((current) => [...current, { row, index, section }]);
      }
    });
    const target = section === "none" ? "facts-tab" : `add-${section}`;
    focusOn(kept ? "undo" : target);
  };
  // The fact removed last, back where it stood, its topic open and focus in it.
  const restore = ({ row, index, section }: Removed) => {
    flushSync(() => {
      changeRows((current) => [
        ...current.slice(0, index),
        row,
        ...current.slice(index),
      ]);
      setRemovals((current) => current.slice(0, -1));
      search.keep(row.key);
      setOpened((current) => [...new Set([...current, section])]);
    });
    focusOn(`fact-${row.key}`);
  };
  // Enter in a fact: on to the next fact of its topic, or, from the last one
  // with words, a new fact to type, while there is room.
  const onward = (row: FactRow, shown: readonly FactRow[]) => {
    const after = shown[shown.findIndex((each) => each.key === row.key) + 1];
    if (after !== undefined) {
      focusOn(`fact-${after.key}`);
    } else if (
      row.guide !== null &&
      row.text.trim() !== "" &&
      rows.length < maxPersonaFacts
    ) {
      add(row.guide.topic);
    }
  };
  // Every fact still without a topic, filed under one.
  const fileAll = (topic: PersonaTopic) => {
    flushSync(() => {
      changeRows((current) =>
        current.map((row) =>
          row.guide === null
            ? { ...row, guide: { topic, depth: topicDepths[topic] } }
            : row
        )
      );
      setOpened((current) => [
        ...new Set([...current.filter((each) => each !== "none"), topic]),
      ]);
    });
    focusOn(`add-${topic}`);
  };
  // Says what to fix, shows its tab, ends a search that hides it, opens the
  // topic that holds it and puts focus on it, so it is in view however long
  // the persona is. Nothing typed is lost: the dialog stays open with every
  // field as it was, on both tabs.
  const refuse = (found: Problem, form: HTMLFormElement | null) => {
    setProblem(found);
    const row = rows.find((each) => each.key === found.row);
    flushSync(() => {
      if (found.field === undefined) {
        setPart("facts");
        search.reveal(row === undefined ? found.add : sectionOf(row), row?.key);
      } else {
        setPart("profile");
      }
    });
    const target =
      found.field === undefined
        ? form?.querySelector(
            `#${CSS.escape(
              row === undefined
                ? idOf(`add-${found.add ?? ""}`)
                : idOf(`${row.guide === null ? "topic" : "fact"}-${row.key}`)
            )}`
          )
        : form?.elements.namedItem(found.field);
    if (target instanceof HTMLElement) {
      target.focus();
    }
  };
  const save = async (form: HTMLFormElement) => {
    const facts = factsOf(rows);
    if ("problem" in facts) {
      refuse(facts.problem, form);
      return;
    }
    const { kept, ...chosen } = facts;
    const input = personaInputSchema.safeParse({
      ...Object.fromEntries(new FormData(form)),
      ...chosen,
    });
    if (!input.success) {
      refuse(problemOf(input.error.issues, kept), form);
      return;
    }
    setProblem(null);
    setBusy(true);
    const result = await requestLab({
      action: "savePersona",
      id: persona?.id ?? newId,
      version: persona?.version,
      persona: input.data,
    });
    setBusy(false);
    if (result.type === "error") {
      setProblem({ words: result.message });
      return;
    }
    setOpen(false);
    saved(persona?.id);
  };
  const sections: Section[] = [
    ...(rows.some((row) => row.guide === null) ? (["none"] as const) : []),
    ...personaTopics,
  ];
  // Each section's facts, numbered in it, and those the search shows: while
  // searching, only the sections holding a fact it found.
  const { found } = search;
  const listed = sections.flatMap((section) => {
    const all = rows
      .filter((row) => sectionOf(row) === section)
      .map((row, index) => ({ row, place: index + 1 }));
    const shown =
      found === null ? all : all.filter(({ row }) => found.includes(row.key));
    // A topic a search hides keeps showing while the way to put back its removed fact is in it.
    return found !== null && shown.length === 0 && removed?.section !== section
      ? []
      : [{ section, all, shown }];
  });
  const matched = listed.reduce((sum, each) => sum + each.shown.length, 0);
  const unfiled = rows.filter((row) => row.guide === null).length;
  const problemId = idOf("problem");
  // The field or fact refused, marked as wrong until the next try.
  const wrong = (field: string) =>
    problem?.field === field
      ? {
          "aria-invalid": true as const,
          "aria-describedby": problemId,
        }
      : {};
  const full = rows.length >= maxPersonaFacts;
  return (
    <Dialog open={open} dismissible={!busy && !dirty} onOpenChange={change}>
      <DialogTrigger asChild>
        {persona === undefined ? (
          <Button>
            <Icon icon={PlusIcon} />
            New persona
          </Button>
        ) : (
          <Button variant="outline" size="sm">
            <Icon icon={PencilIcon} />
            Edit persona
          </Button>
        )}
      </DialogTrigger>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {persona === undefined ? "New persona" : `Edit ${persona.name}`}
          </DialogTitle>
          <DialogDescription>
            {persona === undefined
              ? "A fictional person participants can play, the same in its Open, Reserved, and Distracted variants."
              : `Saves as revision ${persona.version + 1}. Existing interviews keep their original revision.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Form
            id={formId}
            aria-label={
              persona === undefined ? "New persona" : `Edit ${persona.name}`
            }
            autoComplete="off"
            // The persona's own check says what to fix, on whichever tab it is.
            noValidate
            onInput={(event) => {
              // Searching changes nothing of the persona.
              if (!(
                event.target instanceof HTMLInputElement &&
                event.target.type === "search"
              )) {
                setDirty(true);
              }
            }}
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) {
                void save(event.currentTarget);
              }
            }}
          >
            <Tabs
              keepMounted
              value={part}
              onValueChange={(next) => {
                setPart(next === "facts" ? "facts" : "profile");
              }}
            >
              <TabsList aria-label="Persona" fullWidth>
                <TabsTrigger value="profile">Profile</TabsTrigger>
                <TabsTrigger value="facts" id={idOf("facts-tab")}>
                  {`Facts · ${rows.length}`}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="profile">
                <FieldGroup>
                  <div {...stylex.props(styles.pair)}>
                    <Field>
                      <FieldLabel>Name</FieldLabel>
                      <Input
                        name="name"
                        required
                        maxLength={80}
                        defaultValue={persona?.name}
                        {...wrong("name")}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Job title</FieldLabel>
                      <Input
                        name="title"
                        maxLength={80}
                        defaultValue={persona?.title}
                        {...wrong("title")}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Company</FieldLabel>
                      <Input
                        name="company"
                        maxLength={80}
                        defaultValue={persona?.company}
                        {...wrong("company")}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Team</FieldLabel>
                      <Input
                        name="team"
                        maxLength={80}
                        defaultValue={persona?.team}
                        {...wrong("team")}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Interview focus</FieldLabel>
                      <Choice
                        label="Interview focus"
                        name="kind"
                        items={kindItems}
                        defaultValue={persona?.kind ?? "own"}
                        onValueChange={() => {
                          setDirty(true);
                        }}
                      />
                      <FieldDescription>
                        Whether they talk about their own work or lead a team.
                      </FieldDescription>
                    </Field>
                  </div>
                  <Field>
                    <FieldLabel>Background</FieldLabel>
                    <Textarea
                      name="background"
                      required
                      rows={4}
                      maxLength={4000}
                      defaultValue={persona?.background}
                      {...wrong("background")}
                    />
                    <FieldDescription>
                      Context the participant needs to stay in character.
                      Stephen never sees this.
                    </FieldDescription>
                  </Field>
                </FieldGroup>
              </TabsContent>
              <TabsContent value="facts">
                <div {...stylex.props(styles.panel)}>
                  <Collapsible variant="plain" fitContent>
                    <CollapsibleTrigger>
                      Score weights by depth (1× to 3×)
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <ul {...stylex.props(styles.depths)}>
                        <li>
                          {`Up to ${maxPersonaFacts} clear, standalone facts, by topic. A fact’s depth sets its weight in the score.`}
                        </li>
                        {factDepths.map((depth) => (
                          <li key={depth}>
                            {`${depthWords(depth)}: ${depthHints[depth]}`}
                          </li>
                        ))}
                        <li>
                          Each topic starts its facts at its usual depth. Change
                          it, or the fact’s topic, from the button beside the
                          fact.
                        </li>
                      </ul>
                    </CollapsibleContent>
                  </Collapsible>
                  <FactTools
                    search={search}
                    facts={rows.map((row) => ({
                      key: row.key,
                      section: sectionOf(row),
                      text: row.text,
                    }))}
                    sections={listed.map(({ section }) => section)}
                  />
                  {found === null ? null : (
                    <FactSearchStatus
                      search={search}
                      found={matched}
                      total={rows.length}
                    />
                  )}
                  {full ? (
                    <Text size="sm" color="muted">
                      {`All ${maxPersonaFacts} facts used. Remove one to add another.`}
                    </Text>
                  ) : null}
                  <Accordion multiple value={opened} onValueChange={setOpened}>
                    {listed.map(({ section, all, shown }) => {
                      const name = sectionWords(section);
                      let count = "";
                      if (found !== null) {
                        count = ` · ${shown.length} of ${all.length}`;
                      } else if (all.length > 0) {
                        count = ` · ${all.length}`;
                      }
                      const gone =
                        removed?.section === section ? removed : null;
                      return (
                        <AccordionItem key={section} value={section}>
                          <AccordionTrigger>{`${name}${count}`}</AccordionTrigger>
                          <AccordionContent>
                            <div {...stylex.props(styles.facts)}>
                              {section === "none" ? (
                                <Text size="xs" color="muted">
                                  Facts from an earlier revision. Give each one
                                  a topic, or leave them all without one.
                                </Text>
                              ) : null}
                              {/* What a topic holds, while it holds nothing yet. */}
                              {section !== "none" && all.length === 0 ? (
                                <Text size="xs" color="muted">
                                  {topicHints[section]}
                                </Text>
                              ) : null}
                              {section === "none" && unfiled > 1 ? (
                                <Combobox
                                  aria-label={`Topic for all ${unfiled} facts without one`}
                                  triggerLabel={`Show the topics for all ${unfiled} facts without one`}
                                  placeholder={`File all ${unfiled} under…`}
                                  items={topicItems}
                                  value={null}
                                  style={styles.add}
                                  onValueChange={(value) => {
                                    const topic = personaTopics.find(
                                      (each) => each === value
                                    );
                                    if (topic !== undefined) {
                                      fileAll(topic);
                                    }
                                  }}
                                />
                              ) : null}
                              {shown.map(({ row, place }) => (
                                <FactLine
                                  key={row.key}
                                  row={row}
                                  name={factName(section, place)}
                                  idOf={idOf}
                                  invalid={problem?.row === row.key}
                                  problemId={problemId}
                                  onText={(text) => {
                                    edit(row.key, { text });
                                  }}
                                  onEnter={() => {
                                    onward(
                                      row,
                                      shown.map((each) => each.row)
                                    );
                                  }}
                                  onDepth={(depth) => {
                                    if (row.guide !== null) {
                                      edit(row.key, {
                                        guide: { ...row.guide, depth },
                                      });
                                    }
                                  }}
                                  onMove={(topic) => {
                                    move(row, topic);
                                  }}
                                  onRemove={() => {
                                    remove(row);
                                  }}
                                />
                              ))}
                              {gone === null ? null : (
                                <div {...stylex.props(styles.undo)}>
                                  <span
                                    id={idOf("removed")}
                                    {...stylex.props(styles.gone)}
                                  >
                                    {`Removed “${gone.row.text.trim()}”`}
                                  </span>
                                  <Button
                                    type="button"
                                    id={idOf("undo")}
                                    variant="ghost"
                                    size="sm"
                                    aria-describedby={idOf("removed")}
                                    disabled={full}
                                    onClick={() => {
                                      restore(gone);
                                    }}
                                  >
                                    <Icon icon={UndoIcon} />
                                    Undo
                                  </Button>
                                </div>
                              )}
                              {section === "none" ? null : (
                                <Button
                                  type="button"
                                  id={idOf(`add-${section}`)}
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`Add fact to ${topicWords[section]}`}
                                  disabled={full}
                                  style={styles.add}
                                  onClick={() => {
                                    add(section);
                                  }}
                                >
                                  <Icon icon={PlusIcon} />
                                  Add fact
                                </Button>
                              )}
                            </div>
                          </AccordionContent>
                        </AccordionItem>
                      );
                    })}
                  </Accordion>
                </div>
              </TabsContent>
            </Tabs>
          </Form>
        </DialogBody>
        {problem === null ? null : (
          <Alert variant="destructive" id={problemId} style={styles.problem}>
            <AlertTitle>{problem.words}</AlertTitle>
          </Alert>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              change(false);
            }}
          >
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={busy}>
            {persona === undefined
              ? "Create persona"
              : `Save revision ${persona.version + 1}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
