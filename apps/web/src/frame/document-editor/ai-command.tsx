import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  GlobeIcon,
  Icon,
  SparklesIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { Editor } from "@tiptap/react";
import { useId, useState } from "react";

import { aiKey } from "./ai-plugin.ts";
import { aiStyles } from "./ai-styles.ts";
import type { AiRequest } from "./ai-writer.ts";
import { floatAt } from "./floating.ts";

// The prompt: a card under the passage chosen (or the caret's empty line)
// asking what Grasp should write. Words of the person's own (Enter asks
// for them), or one press on a quick action: for a passage Improve,
// Shorter, Fix grammar, Professional, Bullets and Translate (into English,
// Dutch, German, French or Spanish); for an empty line Continue writing,
// Summarize above, Action items and Draft a table. ↑ and ↓ move through
// them, Enter asks, → opens Translate's languages and ← or Escape leaves
// them; Escape closes the prompt, the passage chosen as it was.

/** One row of the prompt: what it says, its drawing, and what it asks. */
interface Action {
  key: string;
  label: string;
  icon: IconData;
  request?: AiRequest;
  /** It opens the languages rather than asking. */
  languages?: true;
}

/** The languages a translation offers, by the name the model is given. */
const languages = ["English", "Dutch", "German", "French", "Spanish"] as const;

/** The quick actions, for a passage or for an empty line. */
const useActions = (drafting: boolean): Action[] => {
  const { t } = useLingui();
  if (drafting) {
    return [
      {
        key: "continue",
        label: t`Continue writing`,
        icon: SparklesIcon,
        request: { preset: "continue" },
      },
      {
        key: "summarize",
        label: t`Summarize above`,
        icon: SparklesIcon,
        request: {
          instruction:
            "Summarize the text before this point in one short paragraph.",
        },
      },
      {
        key: "actions",
        label: t`Action items`,
        icon: SparklesIcon,
        request: {
          instruction:
            "List the action items in the text before this point as a Markdown checklist (- [ ] …), each with its owner when the text names one.",
        },
      },
      {
        key: "table",
        label: t`Draft a table`,
        icon: SparklesIcon,
        request: {
          instruction:
            "Draft a Markdown table that fits the text before this point, with a header row.",
        },
      },
    ];
  }
  return [
    {
      key: "improve",
      label: t`Improve`,
      icon: SparklesIcon,
      request: { preset: "improve" },
    },
    {
      key: "shorter",
      label: t`Shorter`,
      icon: SparklesIcon,
      request: { preset: "shorter" },
    },
    {
      key: "grammar",
      label: t`Fix grammar`,
      icon: SparklesIcon,
      request: { preset: "fix_grammar" },
    },
    {
      key: "professional",
      label: t`Professional`,
      icon: SparklesIcon,
      request: { preset: "tone_professional" },
    },
    {
      key: "bullets",
      label: t`Bullets`,
      icon: SparklesIcon,
      request: { preset: "bullets" },
    },
    { key: "translate", label: t`Translate`, icon: GlobeIcon, languages: true },
  ];
};

/** The languages, each a translation into it, in the page's language. */
const useLanguages = (): Action[] => {
  const { t } = useLingui();
  const names: Record<(typeof languages)[number], string> = {
    English: t`English`,
    Dutch: t`Dutch`,
    German: t`German`,
    French: t`French`,
    Spanish: t`Spanish`,
  };
  return languages.map((language) => ({
    key: language,
    label: names[language],
    icon: GlobeIcon,
    request: { preset: "translate", targetLanguage: language },
  }));
};

/** A row's id in the list, for the field's `aria-activedescendant`. */
const rowId = (list: string, index: number) => `${list}-${String(index)}`;

/** The prompt under the passage (see the file's head). */
export const AiCommandBar = ({
  editor,
  drafting,
  onRun,
  onClose,
}: {
  editor: Editor;
  /** On an empty line: the drafting actions, else the passage's. */
  drafting: boolean;
  onRun: (request: AiRequest) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const list = useId();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [translating, setTranslating] = useState(false);
  const actions = useActions(drafting);
  const languageRows = useLanguages();
  const wanted = query.trim().toLocaleLowerCase();
  const shown = (translating ? languageRows : actions).filter(
    ({ label }) => wanted === "" || label.toLocaleLowerCase().includes(wanted)
  );
  // Words of their own come first: Enter asks for them.
  const instruction = query.trim();
  const rows: Action[] =
    instruction === ""
      ? shown
      : [
          {
            key: "ask",
            label: t`Ask Grasp: “${instruction}”`,
            icon: SparklesIcon,
            request: { instruction },
          },
          ...shown,
        ];
  const chosen = Math.min(index, Math.max(0, rows.length - 1));
  const choose = (row: Action | undefined) => {
    if (row === undefined) {
      return;
    }
    if (row.languages === true) {
      setTranslating(true);
      setQuery("");
      setIndex(0);
      return;
    }
    if (row.request !== undefined) {
      onRun(row.request);
    }
  };
  const back = () => {
    setTranslating(false);
    setIndex(0);
  };
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- it hears focus leave it, to close
    <div
      aria-label={t`Ask Grasp to write`}
      data-slot="document-editor-ai-prompt"
      onBlur={(event) => {
        if (!(
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )) {
          onClose();
        }
      }}
      popover="manual"
      ref={floatAt(
        editor,
        () => aiKey.getState(editor.state) ?? editor.state.selection
      )}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a popover in the top layer, placed against the words it is about; <dialog> can't stand there
      role="dialog"
      {...stylex.props(aiStyles.card, aiStyles.prompt)}
    >
      <div {...stylex.props(aiStyles.ask)}>
        <Icon icon={SparklesIcon} />
        {}
        <Input
          aria-activedescendant={
            rows.length === 0 ? undefined : rowId(list, chosen)
          }
          aria-autocomplete="list"
          aria-controls={list}
          aria-expanded="true"
          aria-label={t`Ask Grasp to write or edit`}
          autoFocus
          onKeyDown={(event) => {
            const keys: Record<string, (() => void) | undefined> = {
              ArrowDown: () => {
                setIndex((chosen + 1) % Math.max(1, rows.length));
              },
              ArrowUp: () => {
                setIndex(
                  (chosen - 1 + Math.max(1, rows.length)) %
                    Math.max(1, rows.length)
                );
              },
              ArrowRight: () => {
                const row = rows[chosen];
                if (row?.languages === true && query === "") {
                  choose(row);
                }
              },
              ArrowLeft: () => {
                if (translating && query === "") {
                  back();
                }
              },
              Enter: () => {
                choose(rows[chosen]);
              },
              Escape: () => {
                if (translating) {
                  back();
                } else {
                  onClose();
                }
              },
            };
            const act = keys[event.key];
            if (act !== undefined && !event.nativeEvent.isComposing) {
              if (
                (event.key === "ArrowRight" || event.key === "ArrowLeft") &&
                query !== ""
              ) {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              act();
            }
          }}
          onValueChange={(value) => {
            setQuery(value);
            setIndex(0);
          }}
          placeholder={t`Ask Grasp to write or edit…`}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Damsko's Input is an input; the role makes it the prompt's combobox
          role="combobox"
          size="sm"
          style={aiStyles.askField}
          value={query}
        />
      </div>
      {translating ? (
        <Button
          onClick={back}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          size="xs"
          style={aiStyles.start}
          variant="ghost"
        >
          <Icon icon={ArrowLeftIcon} />
          {t`Translate into`}
        </Button>
      ) : null}
      {rows.length === 0 ? null : (
        <ul
          aria-label={translating ? t`Languages` : t`Quick actions`}
          id={list}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/no-noninteractive-element-to-interactive-role -- the prompt's popup list: focus stays in its field, which names the chosen row
          role="listbox"
          {...stylex.props(aiStyles.list)}
        >
          {rows.map((row, at) => (
            // The keys live in the field (aria-activedescendant names the row).
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events
            <li
              aria-selected={at === chosen}
              id={rowId(list, at)}
              key={row.key}
              onClick={() => {
                choose(row);
              }}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/no-noninteractive-element-to-interactive-role -- as above
              role="option"
              {...stylex.props(aiStyles.row, at === chosen && aiStyles.chosen)}
            >
              <span aria-hidden="true" {...stylex.props(aiStyles.rowIcon)}>
                <Icon icon={row.icon} />
              </span>
              {row.label}
              {row.languages === true ? (
                <span aria-hidden="true" {...stylex.props(aiStyles.rowEnd)}>
                  <Icon icon={ChevronRightIcon} />
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
