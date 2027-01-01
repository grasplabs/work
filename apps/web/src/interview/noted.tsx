import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { windowTitle } from "../onboarding/room-windows.ts";
import { leaveNoteOut, notesBeside } from "./deck.ts";
import type { DeckCard } from "./deck.ts";
import { useProgress } from "./kept.ts";

// What Stephen wrote down that is on none of the cards: a quiet way to it
// under the last question's button, since they agree to all of it with their last
// press. Each can still be left out.

const styles = stylex.create({
  notes: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  note: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
  },
});

/** The way to the rest of what he noted, while there is any. */
export const Noted = ({ cards }: { cards: DeckCard[] }) => {
  const { t } = useLingui();
  const { facts } = useProgress();
  const notes = notesBeside(facts, cards);
  const count = notes.length;
  if (count === 0) {
    return null;
  }
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm" variant="link">
          {plural(count, {
            one: "See # more note",
            other: "See # more notes",
          })}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <span
              {...stylex.props(windowTitle.serif)}
            >{t`What else I noted`}</span>
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <ul {...stylex.props(styles.notes)}>
            {notes.map(({ id, text }) => (
              <li key={id} {...stylex.props(styles.note)}>
                <Text as="span">{text}</Text>
                <Button
                  aria-label={t`Leave out: ${text}`}
                  onClick={() => {
                    leaveNoteOut(id);
                  }}
                  size="icon-sm"
                  tooltip={t`Leave out`}
                  variant="ghost"
                >
                  <Icon icon={XIcon} />
                </Button>
              </li>
            ))}
          </ul>
        </DialogBody>
        <DialogFooter>
          <DialogClose variant="default">{t`Done`}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
