import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEditorState } from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import { useEffect, useState } from "react";

import { aiStyles } from "./ai-styles.ts";

// The document's outline on the page's right edge, as Notion keeps one: a
// thin tick for each heading, longer the higher the heading, the one read
// now in evergreen. Pointing at the ticks, or tabbing into them, shows the
// headings in a calm card beside them; a press on one goes to it. Only
// for a document of two headings or more, and only where the page is
// wide enough for it beside the column; no sidebar of its own.

/** A heading of the document: its level, words and position. */
interface Heading {
  level: number;
  text: string;
  pos: number;
}

const headingsOf = ({ editor }: { editor: Editor }): Heading[] => {
  const found: Heading[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "heading") {
      const level: unknown = node.attrs.level;
      found.push({
        level: typeof level === "number" ? level : 1,
        text: node.textContent,
        pos,
      });
      return false;
    }
    return node.isBlock && !node.isTextblock;
  });
  return found;
};

/** Whether two outlines hold the same headings, so typing in a paragraph changes none. */
const sameHeadings = (
  left: readonly Heading[],
  right: readonly Heading[] | null
): boolean =>
  right !== null &&
  left.length === right.length &&
  left.every(
    (heading, index) =>
      heading.pos === right[index]?.pos &&
      heading.level === right[index].level &&
      heading.text === right[index].text
  );

/** How far down the window a heading counts as being read. */
const readLine = 120;

/** The heading read now: the last whose top has passed the reading line. */
const readNow = (editor: Editor, headings: readonly Heading[]): number => {
  let found = 0;
  for (const [index, { pos }] of headings.entries()) {
    const drawn = editor.view.nodeDOM(pos);
    if (
      drawn instanceof HTMLElement &&
      drawn.getBoundingClientRect().top <= readLine
    ) {
      found = index;
    }
  }
  return found;
};

const tickLevels = [
  aiStyles.tickLevel1,
  aiStyles.tickLevel2,
  aiStyles.tickLevel3,
] as const;

/** The outline on the page's right edge (see the file's head). */
export const FloatingOutline = ({ editor }: { editor: Editor }) => {
  const { t } = useLingui();
  const headings = useEditorState({
    editor,
    selector: headingsOf,
    equalityFn: sameHeadings,
  });
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  // The heading read now follows the page as it scrolls, whatever scrolls it.
  useEffect(() => {
    const follow = () => {
      setActive(readNow(editor, headings));
    };
    follow();
    document.addEventListener("scroll", follow, {
      capture: true,
      passive: true,
    });
    return () => {
      document.removeEventListener("scroll", follow, { capture: true });
    };
  }, [editor, headings]);
  if (headings.length < 2) {
    return null;
  }
  const jump = (heading: Heading) => {
    editor
      .chain()
      .focus()
      .setTextSelection(heading.pos + 1)
      .run();
    const drawn = editor.view.nodeDOM(heading.pos);
    if (drawn instanceof HTMLElement) {
      drawn.scrollIntoView({ block: "start", behavior: "smooth" });
    }
    setActive(headings.indexOf(heading));
  };
  return (
    <div {...stylex.props(aiStyles.outlineRail)}>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the outline hears focus leave it, to fold its contents away */}
      <nav
        aria-label={t`Outline`}
        data-slot="document-editor-outline"
        onBlur={(event) => {
          if (!(
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )) {
            setOpen(false);
          }
        }}
        onFocus={() => {
          setOpen(true);
        }}
        onMouseEnter={() => {
          setOpen(true);
        }}
        onMouseLeave={() => {
          setOpen(false);
        }}
        {...stylex.props(aiStyles.outline)}
      >
        <ul aria-hidden="true" {...stylex.props(aiStyles.ticks)}>
          {headings.map((heading, index) => (
            <li key={heading.pos}>
              <span
                {...stylex.props(
                  aiStyles.tick,
                  tickLevels[Math.min(3, Math.max(1, heading.level)) - 1],
                  index === active && aiStyles.tickActive
                )}
              />
            </li>
          ))}
        </ul>
        <div
          {...stylex.props(aiStyles.contents, open && aiStyles.contentsShown)}
        >
          <ul {...stylex.props(aiStyles.contentsList)}>
            {headings.map((heading, index) => (
              <li key={heading.pos}>
                <button
                  aria-current={index === active ? "location" : undefined}
                  onClick={() => {
                    jump(heading);
                  }}
                  type="button"
                  {...stylex.props(
                    aiStyles.heading,
                    aiStyles.headingLevel(heading.level),
                    index === active && aiStyles.headingActive
                  )}
                >
                  {heading.text === "" ? t`Untitled heading` : heading.text}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </nav>
    </div>
  );
};
