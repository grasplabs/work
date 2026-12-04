import { Button } from "@grasp-os/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverFooter,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Icon, MessageCircleIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { MouseEvent } from "react";

// Comments pinned to the canvas (concept/workflow-canvas only): with the
// comment tool on, a press on the drawing places a pin there and opens
// it to write in; posted, the pin keeps its place in the drawing's own
// pixels, so it moves and zooms with the workflow. A pin opens to read,
// to resolve or to delete. A real canvas keeps comments with the
// workflow's draft object; here they live in the page's state.

/** A comment on the canvas: where it stands in the drawing, and what it says. */
export interface CanvasComment {
  id: string;
  x: number;
  y: number;
  text: string;
  author: string;
}

const at = stylex.create({
  pin: (x: number, y: number) => ({ left: x, top: y }),
});

const styles = stylex.create({
  // The pin stands with its foot on the place pressed.
  pin: {
    position: "absolute",
    zIndex: 3,
    transform: "translate(-50%, -100%)",
  },
  // While commenting, the drawing takes every press as a place for a pin.
  layer: { position: "absolute", inset: 0, zIndex: 3, cursor: "crosshair" },
});

/** Where a press on `layer` stands in the drawing's own pixels, at any zoom. */
const placeOf = (event: MouseEvent<HTMLDivElement>) => {
  const layer = event.currentTarget;
  const box = layer.getBoundingClientRect();
  const scale = layer.offsetWidth === 0 ? 1 : box.width / layer.offsetWidth;
  return {
    x: (event.clientX - box.left) / scale,
    y: (event.clientY - box.top) / scale,
  };
};

/** One pin: posted, it opens to read, resolve or delete; new, it opens to write in. */
const Pin = ({
  comment,
  onSave,
  onRemove,
}: {
  comment: CanvasComment;
  onSave: (text: string) => void;
  onRemove: () => void;
}) => {
  const { t } = useLingui();
  const fresh = comment.text === "";
  const [open, setOpen] = useState(fresh);
  const [draft, setDraft] = useState(comment.text);
  const { author, text } = comment;
  return (
    <span {...stylex.props(styles.pin, at.pin(comment.x, comment.y))}>
      <Popover
        onOpenChange={(next) => {
          setOpen(next);
          // A new pin closed with nothing written leaves nothing behind.
          if (!next && fresh && draft.trim() === "") {
            onRemove();
          }
        }}
        open={open}
      >
        <PopoverTrigger asChild>
          <Button
            aria-label={
              fresh ? t`New comment` : t`Comment by ${author}: ${text}`
            }
            size="icon-sm"
            variant={fresh ? "default" : "outline"}
          >
            <Icon icon={MessageCircleIcon} />
          </Button>
        </PopoverTrigger>
        <PopoverContent>
          <PopoverHeader>
            <PopoverTitle>{fresh ? t`New comment` : author}</PopoverTitle>
            {fresh ? null : (
              <PopoverDescription>{comment.text}</PopoverDescription>
            )}
          </PopoverHeader>
          {fresh ? (
            <Textarea
              aria-label={t`Comment`}
              onChange={(event) => {
                setDraft(event.target.value);
              }}
              placeholder={t`Say what should change here`}
              value={draft}
            />
          ) : null}
          <PopoverFooter>
            {fresh ? (
              <Button
                disabled={draft.trim() === ""}
                onClick={() => {
                  onSave(draft.trim());
                  setOpen(false);
                }}
                size="sm"
              >
                {t`Post`}
              </Button>
            ) : (
              <>
                <Button onClick={onRemove} size="sm" variant="ghost">
                  {t`Delete`}
                </Button>
                <Button onClick={onRemove} size="sm" variant="outline">
                  {t`Resolve`}
                </Button>
              </>
            )}
          </PopoverFooter>
        </PopoverContent>
      </Popover>
    </span>
  );
};

/** The canvas's pins, and while commenting the layer that places a new one. */
export const CommentPins = ({
  comments,
  commenting,
  author,
  onChange,
}: {
  comments: readonly CanvasComment[];
  commenting: boolean;
  author: string;
  onChange: (comments: CanvasComment[]) => void;
}) => {
  const [made, setMade] = useState(0);
  return (
    <>
      {commenting ? (
        <div
          aria-hidden="true"
          onClick={(event) => {
            const place = placeOf(event);
            onChange([
              ...comments,
              { id: `c${String(made)}`, ...place, text: "", author },
            ]);
            setMade(made + 1);
          }}
          {...stylex.props(styles.layer)}
        />
      ) : null}
      {comments.map((comment) => (
        <Pin
          comment={comment}
          key={comment.id}
          onRemove={() => {
            onChange(comments.filter((each) => each.id !== comment.id));
          }}
          onSave={(text) => {
            onChange(
              comments.map((each) =>
                each.id === comment.id ? { ...each, text } : each
              )
            );
          }}
        />
      ))}
    </>
  );
};
