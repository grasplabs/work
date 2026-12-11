import {
  documentCheckMaxLength,
  documentTitleMaxLength,
} from "@grasp-os/shared/document-ai";
import type {
  DocumentCheckCategory,
  DocumentCheckInput,
  DocumentCheckSuggestion,
} from "@grasp-os/shared/document-ai";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { toast } from "@grasp-os/ui/components/toast";
import {
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Icon,
} from "@grasp-os/ui/lib/icons";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEditorState } from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import { useEffect, useState } from "react";

import { changeFailureText } from "../../core-dropped-error.ts";
import { aiStyles } from "./ai-styles.ts";
import { checkKey, mapMarks, marksOf, setMarks } from "./check-plugin.ts";
import type { CheckHolder, CheckMarks, Marked } from "./check-plugin.ts";
import type { DocumentAi } from "./editor-handle.ts";
import { floatAt } from "./floating.ts";
import { markdownOf } from "./markdown.ts";
import { plainOf, rangesOf } from "./text-ranges.ts";

// Check writing (⇧⌘K, or the page's button): the document goes to Grasp,
// which answers what to change (spelling and grammar, clarity and tone,
// the document contradicting itself, a claim the company's Brain says
// otherwise). Each suggestion is underlined where its words are
// (check-plugin.ts); a press on them opens it, with Apply (one step Undo
// takes back, then on to the next) and Ignore. A quiet bar at the page's
// foot counts them, fixes every spelling and grammar mistake at once,
// steps through them (↑ ↓) and ends the check (Done).

/** A check's answer, or why there is none in the person's words. */
type Answer =
  | { ok: true; suggestions: DocumentCheckSuggestion[] }
  | { ok: false; message: string };

/** Asks for a check. Outside the hook: the React Compiler doesn't compile `try`. */
const checkWith = async (
  ai: DocumentAi,
  input: DocumentCheckInput
): Promise<Answer> => {
  try {
    const { suggestions } = await ai.check(input);
    return { ok: true, suggestions };
  } catch (error) {
    return { ok: false, message: changeFailureText(error) };
  }
};

/** The marks without `id`, the one after it chosen. */
const without = (marks: CheckMarks, id: string): CheckMarks => {
  const at = marks.marked.findIndex((one) => one.id === id);
  const marked = marks.marked.filter((one) => one.id !== id);
  return {
    marked,
    chosen: marked[Math.max(0, at)]?.id ?? marked[0]?.id ?? null,
  };
};

/** Brings the words of `mark` into view. */
const reveal = (editor: Editor, mark: Marked | undefined) => {
  if (mark === undefined) {
    return;
  }
  const { node } = editor.view.domAtPos(mark.from);
  const element = node instanceof Element ? node : node.parentElement;
  element?.scrollIntoView({ block: "center", behavior: "smooth" });
};

/**
 * Checking the writing of `editor` through `ai` (see the file's head):
 * whether it is being checked, the suggestions shown, and what may be done
 * with them. `holder` is how a press on underlined words chooses one.
 */
export const useChecker = ({
  editor,
  ai,
  title,
  holder,
}: {
  editor: Editor | null;
  ai: DocumentAi | undefined;
  title: string;
  holder: CheckHolder;
}) => {
  const { t } = useLingui();
  const [checking, setChecking] = useState(false);
  const [suggestions, setSuggestions] = useState<DocumentCheckSuggestion[]>([]);
  const marks = useEditorState({
    editor,
    selector: ({ editor: shown }) =>
      shown === null ? { marked: [], chosen: null } : marksOf(shown.state),
  }) ?? { marked: [], chosen: null };
  const put = (next: CheckMarks) => {
    if (editor !== null) {
      editor.view.dispatch(setMarks(editor.state, next));
    }
  };
  const choose = (id: string | null) => {
    put({ ...marks, chosen: id });
    if (editor !== null) {
      reveal(
        editor,
        marks.marked.find((one) => one.id === id)
      );
    }
  };
  const run = async () => {
    if (editor === null || ai === undefined || checking) {
      return;
    }
    const markdown = markdownOf(editor);
    if (markdown.trim() === "") {
      toast(t`Write something first, then check it.`);
      return;
    }
    setChecking(true);
    put({ marked: [], chosen: null });
    const answer = await checkWith(ai, {
      documentTitle: title.slice(0, documentTitleMaxLength),
      markdown: markdown.slice(0, documentCheckMaxLength),
      checkBrain: true,
    });
    setChecking(false);
    if (!answer.ok) {
      toast.error(answer.message);
      return;
    }
    const ranges = rangesOf(
      editor.state.doc,
      answer.suggestions.map(({ quote }) => quote)
    );
    const marked = answer.suggestions
      .flatMap(({ id, category }, index) => {
        const range = ranges[index];
        return range === undefined ? [] : [{ id, category, ...range }];
      })
      .toSorted((left, right) => left.from - right.from);
    if (marked.length === 0) {
      setSuggestions([]);
      toast.success(t`Looking great — no issues found`);
      return;
    }
    setSuggestions(answer.suggestions);
    put({ marked, chosen: null });
  };
  /** Puts a suggestion's words in place, as one step Undo takes back, and goes on to the next. */
  const apply = (id: string) => {
    const mark = marks.marked.find((one) => one.id === id);
    const suggestion = suggestions.find((one) => one.id === id);
    if (editor === null || mark === undefined || suggestion === undefined) {
      return;
    }
    const before = marksOf(editor.state);
    // Its words and its mark go in the one step: no moment shows it stale.
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        tr.insertText(plainOf(suggestion.replacement), mark.from, mark.to);
        tr.setMeta(checkKey, without(mapMarks(tr, before), id));
        return true;
      })
      .run();
    const left = marksOf(editor.state);
    reveal(
      editor,
      left.marked.find((one) => one.id === left.chosen)
    );
  };
  const ignore = (id: string) => {
    put(without(marks, id));
  };
  /** Fixes every spelling and grammar suggestion, as one step Undo takes back. */
  const fixGrammar = () => {
    if (editor === null) {
      return;
    }
    const before = marksOf(editor.state);
    const grammar = before.marked
      .filter(({ category }) => category === "spelling_grammar")
      .flatMap((mark) => {
        const suggestion = suggestions.find(({ id }) => id === mark.id);
        return suggestion === undefined ? [] : [{ mark, suggestion }];
      })
      .toSorted((left, right) => left.mark.from - right.mark.from);
    // Of fixes whose words overlap, the first: the later ones are about
    // words it rewrites. Applied from the end, so each range still holds.
    const fixes: typeof grammar = [];
    for (const fix of grammar) {
      if (fix.mark.from >= (fixes.at(-1)?.mark.to ?? 0)) {
        fixes.push(fix);
      }
    }
    fixes.reverse();
    if (fixes.length === 0) {
      return;
    }
    // Every grammar mark goes with its words, in the same step.
    const gone = new Set(grammar.map(({ mark }) => mark.id));
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        for (const { mark, suggestion } of fixes) {
          tr.insertText(plainOf(suggestion.replacement), mark.from, mark.to);
        }
        const mapped = mapMarks(tr, before);
        const marked = mapped.marked.filter(({ id }) => !gone.has(id));
        tr.setMeta(checkKey, {
          marked,
          chosen: marked.some(({ id }) => id === mapped.chosen)
            ? mapped.chosen
            : null,
        });
        return true;
      })
      .run();
    const count = fixes.length;
    toast.success(
      plural(count, { one: "Fixed # mistake", other: "Fixed # mistakes" })
    );
  };
  /** Chooses the suggestion `by` steps from the one chosen. */
  const step = (by: 1 | -1) => {
    const { marked, chosen } = marks;
    if (marked.length === 0) {
      return;
    }
    const at = marked.findIndex(({ id }) => id === chosen);
    // None chosen yet: forward starts at the first, back at the last.
    let from = at;
    if (at === -1) {
      from = by > 0 ? -1 : 0;
    }
    const next = marked[(from + by + marked.length) % marked.length];
    choose(next?.id ?? null);
  };
  const done = () => {
    put({ marked: [], chosen: null });
    setSuggestions([]);
  };
  // A press on underlined words chooses its suggestion.
  useEffect(() => {
    holder.setChoose((id) => {
      if (editor !== null) {
        editor.view.dispatch(
          setMarks(editor.state, { ...marksOf(editor.state), chosen: id })
        );
      }
    });
  });
  const shown = marks.marked.flatMap((mark) => {
    const suggestion = suggestions.find(({ id }) => id === mark.id);
    return suggestion === undefined ? [] : [{ mark, suggestion }];
  });
  return {
    checking,
    shown,
    chosen: shown.find(({ mark }) => mark.id === marks.chosen),
    handleRun: () => {
      void run();
    },
    handleApply: apply,
    handleIgnore: ignore,
    handleFixGrammar: fixGrammar,
    handleStep: step,
    handleClose: () => {
      choose(null);
    },
    handleDone: done,
  };
};

/** What each kind of suggestion is called. */
const useCategoryWords = (): Record<DocumentCheckCategory, string> => {
  const { t } = useLingui();
  return {
    spelling_grammar: t`Spelling & grammar`,
    clarity_tone: t`Clarity & tone`,
    consistency: t`Consistency`,
    brain_fact: t`Company Brain`,
  };
};

/** Each kind's pill. */
const pillOf: Record<
  DocumentCheckCategory,
  "destructive" | "warning" | "success"
> = {
  spelling_grammar: "destructive",
  clarity_tone: "warning",
  consistency: "warning",
  brain_fact: "success",
};

/** The suggestion chosen, under its words: what it is, the change, why, its source, Apply and Ignore. */
export const SuggestionPopover = ({
  editor,
  mark,
  suggestion,
  onApply,
  onIgnore,
  onClose,
}: {
  editor: Editor;
  mark: Marked;
  suggestion: DocumentCheckSuggestion;
  onApply: () => void;
  onIgnore: () => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const categories = useCategoryWords();
  const replacement = plainOf(suggestion.replacement);
  const quoted = plainOf(suggestion.quote);
  const source = suggestion.citation?.title ?? "";
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- it hears Escape, to close
    <div
      aria-label={categories[suggestion.category]}
      data-slot="document-editor-suggestion"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
          editor.commands.focus();
        }
      }}
      popover="manual"
      ref={floatAt(editor, () => {
        const now = marksOf(editor.state).marked.find(
          ({ id }) => id === mark.id
        );
        return now ?? mark;
      })}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a popover in the top layer, placed against the words it is about; <dialog> can't stand there
      role="dialog"
      {...stylex.props(aiStyles.card, aiStyles.popover)}
    >
      <Badge size="sm" variant={pillOf[suggestion.category]}>
        {categories[suggestion.category]}
      </Badge>
      <p {...stylex.props(aiStyles.change)}>
        <del {...stylex.props(aiStyles.removed)}>{quoted}</del>
        <span aria-hidden="true" {...stylex.props(aiStyles.arrow)}>
          →
        </span>
        <ins {...stylex.props(aiStyles.added)}>
          {replacement === "" ? t`(remove)` : replacement}
        </ins>
      </p>
      <p {...stylex.props(aiStyles.reason)}>{suggestion.reason}</p>
      {suggestion.citation === undefined ? null : (
        <span
          title={suggestion.citation.title}
          {...stylex.props(aiStyles.citation)}
        >
          <Icon icon={BrainIcon} />
          {t`From your Brain: ${source}`}
        </span>
      )}
      <div {...stylex.props(aiStyles.actions)}>
        <Button autoFocus onClick={onApply} size="xs">
          <Icon icon={CheckIcon} />
          {t`Apply`}
        </Button>
        <Button onClick={onIgnore} size="xs" variant="ghost">
          {t`Ignore`}
        </Button>
      </div>
    </div>
  );
};

/** The check's bar at the page's foot: checking, or how many suggestions and what to do with them. */
export const CheckBar = ({
  checking,
  count,
  grammar,
  onFixGrammar,
  onStep,
  onDone,
}: {
  checking: boolean;
  count: number;
  /** How many are spelling or grammar mistakes. */
  grammar: number;
  onFixGrammar: () => void;
  onStep: (by: 1 | -1) => void;
  onDone: () => void;
}) => {
  const { t } = useLingui();
  if (checking) {
    return (
      <div
        aria-live="polite"
        data-slot="document-editor-check-bar"
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- not every screen reader treats <output> as a live region
        role="status"
        {...stylex.props(aiStyles.checkBar)}
      >
        <Shimmer>{t`Checking…`}</Shimmer>
      </div>
    );
  }
  if (count === 0) {
    return null;
  }
  return (
    <div
      aria-label={t`Writing check`}
      data-slot="document-editor-check-bar"
      role="toolbar"
      {...stylex.props(aiStyles.checkBar)}
    >
      <span aria-live="polite">
        {plural(count, { one: "# suggestion", other: "# suggestions" })}
      </span>
      {grammar === 0 ? null : (
        <>
          <span aria-hidden="true" {...stylex.props(aiStyles.dot)}>
            ·
          </span>
          <Button onClick={onFixGrammar} size="xs" variant="ghost">
            {t`Fix all grammar`}
          </Button>
        </>
      )}
      <span aria-hidden="true" {...stylex.props(aiStyles.dot)}>
        ·
      </span>
      <Button
        aria-label={t`Previous suggestion`}
        onClick={() => {
          onStep(-1);
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={ChevronUpIcon} />
      </Button>
      <Button
        aria-label={t`Next suggestion`}
        onClick={() => {
          onStep(1);
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={ChevronDownIcon} />
      </Button>
      <Button onClick={onDone} size="xs" variant="ghost">
        {t`Done`}
      </Button>
    </div>
  );
};
