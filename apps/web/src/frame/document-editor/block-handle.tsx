import { Button } from "@grasp-os/ui/components/button";
import { GripVerticalIcon, Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { NodeSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { useEffect, useState } from "react";
import type { DragEvent, RefObject } from "react";

import { aiStyles } from "./ai-styles.ts";

// The block handle, in the gutter left of the block under the pointer: +
// starts a new block under it with the slash menu open, and the grip
// drags the block elsewhere in the document (ProseMirror's own drop moves
// it, as one step Undo takes back); a press on the grip selects the
// block. Quiet until pointed at. Written on ProseMirror directly:
// Tiptap's drag handle needs its collaboration packages (Yjs) beside it,
// which a document written by one person at a time has no use for.

/** The top-level block under the pointer: where it starts in the document, and its top on the frame. */
interface Hovered {
  pos: number;
  top: number;
}

/** Whether `target` is in the block handle. */
const onHandle = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest('[data-slot="document-editor-handle"]') !== null;

/** The top-level block at the pointer's height, by its position in the document. */
const blockAt = (editor: Editor, x: number, y: number): number | undefined => {
  const found = editor.view.posAtCoords({ left: x, top: y });
  if (found === null) {
    return undefined;
  }
  const $pos = editor.state.doc.resolve(
    found.inside >= 0 ? found.inside : found.pos
  );
  if ($pos.depth === 0) {
    return found.inside >= 0 ? found.inside : undefined;
  }
  return $pos.before(1);
};

/**
 * Starts dragging the block at `pos`, as ProseMirror's own drag of a
 * selected node does, so its drop moves it. Outside the component: the
 * React Compiler keeps a component from writing to the editor it is given.
 */
const startDrag = (editor: Editor, pos: number, data: DataTransfer) => {
  const { view } = editor;
  const node = view.state.doc.nodeAt(pos);
  if (node === null) {
    return;
  }
  const selection = NodeSelection.create(view.state.doc, pos);
  const drawn = view.nodeDOM(pos);
  data.effectAllowed = "move";
  data.setData("text/plain", node.textContent);
  if (drawn instanceof HTMLElement) {
    data.setDragImage(drawn, 0, 0);
  }
  view.dragging = { slice: selection.content(), move: true };
};

/** The block handle (see the file's head), placed against the editor's frame. */
export const BlockHandle = ({
  editor,
  frame,
}: {
  editor: Editor;
  frame: RefObject<HTMLElement | null>;
}) => {
  const { t } = useLingui();
  const [hovered, setHovered] = useState<Hovered>();
  // The pointer over the frame picks the block it is beside.
  useEffect(() => {
    const element = frame.current;
    if (element === null) {
      return () => {
        // Nothing was watched.
      };
    }
    const follow = (event: MouseEvent) => {
      if (onHandle(event.target)) {
        return;
      }
      const content = editor.view.dom.getBoundingClientRect();
      const pos = blockAt(editor, content.left + 4, event.clientY);
      const drawn = pos === undefined ? null : editor.view.nodeDOM(pos);
      if (pos === undefined || !(drawn instanceof HTMLElement)) {
        return;
      }
      const top =
        drawn.getBoundingClientRect().top - element.getBoundingClientRect().top;
      setHovered((before) =>
        before?.pos === pos && before.top === top ? before : { pos, top }
      );
    };
    // Out of the frame onto the handle in its gutter keeps the handle.
    const leave = (event: MouseEvent) => {
      if (!onHandle(event.relatedTarget)) {
        setHovered(undefined);
      }
    };
    element.addEventListener("mousemove", follow);
    element.addEventListener("mouseleave", leave);
    return () => {
      element.removeEventListener("mousemove", follow);
      element.removeEventListener("mouseleave", leave);
    };
  }, [editor, frame]);
  if (hovered === undefined || hovered.pos > editor.state.doc.content.size) {
    return null;
  }
  const { pos } = hovered;
  const node = editor.state.doc.nodeAt(pos);
  if (node === null) {
    return null;
  }
  const select = () => {
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos))
    );
    editor.view.focus();
  };
  const add = () => {
    const below = pos + node.nodeSize;
    editor
      .chain()
      .focus()
      .insertContentAt(below, {
        type: "paragraph",
        content: [{ type: "text", text: "/" }],
      })
      .setTextSelection(below + 2)
      .run();
  };
  const drag = (event: DragEvent<HTMLElement>) => {
    select();
    startDrag(editor, pos, event.dataTransfer);
  };
  return (
    <div
      data-slot="document-editor-handle"
      {...stylex.props(aiStyles.handle, aiStyles.handleAt(hovered.top))}
    >
      <Button
        aria-label={t`Add a block below`}
        onClick={add}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={PlusIcon} />
      </Button>
      <Button
        aria-label={t`Select the block, or drag it to move it`}
        draggable
        onClick={select}
        onDragEnd={() => {
          setHovered(undefined);
        }}
        onDragStart={drag}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={GripVerticalIcon} />
      </Button>
    </div>
  );
};
