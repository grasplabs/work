import { stands } from "@grasp-os/shared/playbook";
import type { Input, NoteProposal } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { CircleAlertIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

import { useHeldCoreRead } from "../../apps/use-core-read.ts";
import { notLoadedText } from "../../core/load-from-core.tsx";
import { useCoreAction } from "../../core/use-core-action.ts";
import { FailureLine } from "../failure-line.tsx";
import { ChatNote } from "../note.tsx";
import { CardFoot, ChatCard } from "./chat-card.tsx";

// What a Soul proposes to keep for its replies (`proposeNote`), in its
// chat: the exact words, whom they are about, what goes for them, and what
// the person said that it rests on. The yes sends those words, so nothing else can be kept. What is kept about
// one person is read as the card shows, never from the chat, which would
// hold it on once it is forgotten; each can be forgotten here. The chat it was
// said in is its person's own and keeps it, which the card says.

const styles = stylex.create({
  words: { margin: 0, overflowWrap: "anywhere" },
  kept: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    minWidth: 0,
  },
});

type Tell = Pick<Input<"tell">, "replaces" | "says">;

/** Does what the person says to `note`, one at a time. */
const useTell = ({ teammateId, about }: NoteProposal, onDone: () => void) => {
  const { busy, failure, run } = useCoreAction();
  return {
    busy,
    failure,
    tell: async (change: Tell): Promise<void> => {
      await run(
        async ({ teammates }) => {
          await teammates.tell({ teammateId, about, ...change });
        },
        undefined,
        { repeatable: true }
      );
      onDone();
    },
  };
};

/** What is kept about one person, each with the way to forget it. */
const Kept = ({
  facts,
  busy,
  tell,
}: {
  facts: readonly string[];
  busy: boolean;
  tell: (change: Tell) => Promise<void>;
}) => {
  const id = useId();
  return (
    <>
      <Text color="muted" size="sm">
        {facts.length === 0 ? (
          <Trans>Nothing is kept about them yet.</Trans>
        ) : (
          <Trans>Kept about them</Trans>
        )}
      </Text>
      {facts.map((fact, at) => (
        <div key={fact} {...stylex.props(styles.kept)}>
          <Text id={`${id}${at}`} size="sm" wrap="anywhere">
            {fact}
          </Text>
          <Button
            aria-describedby={`${id}${at}`}
            disabled={busy}
            focusableWhenDisabled
            onClick={() => {
              void tell({ says: null, replaces: fact });
            }}
            size="sm"
            variant="outline"
          >
            <Trans>Forget</Trans>
          </Button>
        </div>
      ))}
      {/* The chat it was said in still gives it to the model: said before the press. */}
      {facts.length === 0 ? null : (
        <Text color="muted" size="sm">
          <Trans>
            What was said in a chat stays, and can still be used. Deleting that
            chat removes it there.
          </Trans>
        </Text>
      )}
    </>
  );
};

/** What is said to it, and whether that goes now. */
const Answer = ({
  note: { name, about, says, replaces },
  goes,
  busy,
  tell,
}: {
  note: NoteProposal;
  goes: boolean;
  busy: boolean;
  tell: (change: Tell) => Promise<void>;
}) => (
  <CardFoot>
    {goes ? (
      <output>
        <Text as="span" color="muted" size="sm">
          <Trans>{name} keeps to this from now on.</Trans>
        </Text>
      </output>
    ) : (
      <Button
        disabled={busy}
        focusableWhenDisabled
        onClick={() => {
          void tell({ says, replaces });
        }}
        size="sm"
        status={busy ? "loading" : "idle"}
      >
        {says === null ? (
          <Trans>Yes, take it out</Trans>
        ) : (
          <Trans>Yes, keep it</Trans>
        )}
      </Button>
    )}
    {goes && about === null ? (
      <Button
        disabled={busy}
        focusableWhenDisabled
        onClick={() => {
          void tell({ says: replaces, replaces: says });
        }}
        size="sm"
        variant="outline"
      >
        <Trans>Undo</Trans>
      </Button>
    ) : null}
  </CardFoot>
);

export const NoteCard = ({ note }: { note: NoteProposal }) => {
  const { i18n, t } = useLingui();
  const { name, teammateId, about, says, replaces: replaced, quote } = note;
  const { loaded, again } = useHeldCoreRead(
    `${teammateId} ${about ?? ""}`,
    async ({ teammates }) => {
      if (about !== null) {
        return await teammates.facts({ teammateId, about });
      }
      const { generation } = await teammates.get({ teammateId });
      const { items } = await teammates.playbook({
        teammateId,
        generation,
        limit: 1,
      });
      return items.map(({ body }) => body);
    }
  );
  const { busy, failure, tell } = useTell(note, again);
  // Read, never remembered: it may have been told or forgotten elsewhere.
  const now = loaded?.state === "ready" ? loaded.data : undefined;
  const titleAbout = (address: string) =>
    says === null
      ? t`What ${name} keeps about ${address}`
      : t`${name} can use this in replies to ${address}`;
  const title =
    about === null ? t`For all of ${name}’s replies` : titleAbout(about);
  const proposes = says !== null || replaced !== null;
  return (
    <ChatCard label={title}>
      <Text color="muted" size="sm" wrap="anywhere">
        {title}
      </Text>
      {says === null ? null : <p {...stylex.props(styles.words)}>{says}</p>}
      {replaced === null ? null : (
        <Text color="muted" size="sm" wrap="anywhere">
          {says === null
            ? t`No longer: ${replaced}`
            : t`In place of: ${replaced}`}
        </Text>
      )}
      {about === null || now === undefined ? null : (
        <Kept busy={busy} facts={now} tell={tell} />
      )}
      {proposes ? (
        <Text color="muted" size="sm" wrap="anywhere">
          <Trans>You said: {quote}</Trans>
        </Text>
      ) : null}
      {/* Nothing to say yes to before it is known what goes now. */}
      {proposes && now !== undefined ? (
        <Answer
          busy={busy}
          goes={
            about === null
              ? now.some((playbook) => stands(playbook, note))
              : says !== null && now.includes(says)
          }
          note={note}
          tell={tell}
        />
      ) : null}
      {loaded === undefined || loaded.state === "ready" ? null : (
        <ChatNote
          action={
            <Button onClick={again} size="xs" variant="ghost">
              <Trans>Try again</Trans>
            </Button>
          }
          icon={CircleAlertIcon}
          problem
        >
          {notLoadedText(loaded, i18n)}
        </ChatNote>
      )}
      <FailureLine>{failure}</FailureLine>
    </ChatCard>
  );
};
