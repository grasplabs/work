import {
  playbookFilledIn,
  playbookRead,
} from "@grasp-os/shared/playbook-parts";
import type { Profile, TeammatesApi } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { Why } from "../../components/why-tooltip.tsx";
import { formatList } from "../../format.ts";
import { mailTime } from "../../home/mail/mail-words.ts";
import { useMinute } from "../../hooks/use-minute.ts";
import { look } from "../look-styles.ts";
import { usePages } from "../pages.tsx";
import type { Listed } from "../pages.tsx";
import { Failed } from "../parts.tsx";
import { Lines, wordsButton } from "../plain-parts.tsx";
import type { Line } from "../plain-parts.tsx";
import { PlaybookWords } from "../playbook-words.tsx";
import { ofTeammate, useKept } from "../unsent-drafts.ts";
import { useChange } from "../use-change.ts";
import { section } from "./section-styles.ts";
import { useListed } from "./use-listed.ts";

const styles = stylex.create({
  book: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  // As far from what follows as its other parts are from each other.
  rules: { paddingBlockEnd: space["3"] },
  versions: { gap: space["4"], paddingBlockStart: space["3"] },
  version: { alignItems: "flex-start", gap: space["2"] },
});

/** What its notes in `playbook` leave open, each as it is called there. */
const stillEmpty = (playbook: string): string[] => {
  const filled = new Set(
    playbookRead(playbookFilledIn(playbook)).notes.split("\n")
  );
  return playbookRead(playbook)
    .notes.split("\n")
    .filter((line) => line.trim() !== "" && !filled.has(line))
    .map((line) =>
      line
        .replace(/^\s*[-*]\s/u, "")
        .trim()
        .replace(/:$/u, "")
    );
};

/** How it works as it reads: what always counts, what it knows and what its first chat opens with. Its skills stand under what it can do. */
const Reads = ({
  playbook,
  onFill,
}: {
  playbook: string;
  /** For who can fill in what is still empty: each reply is written without it. */
  onFill?: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const { rules } = playbookRead(playbook);
  const { notes } = playbookRead(playbookFilledIn(playbook));
  const { start } = playbookRead(playbook);
  const empty = onFill === undefined ? [] : stillEmpty(playbook);
  const lines: Line[] = [
    { id: "notes", name: t`Good to know`, words: notes },
    { id: "start", name: t`First chat`, words: start },
  ]
    .filter(({ words }) => words !== "")
    .map(({ id, name, words }) => ({
      id,
      name,
      about: <PlaybookWords size="message">{words}</PlaybookWords>,
    }));
  const what = formatList(empty);
  return (
    <>
      {rules === "" ? null : (
        <div {...stylex.props(look.muted, styles.rules)}>
          <PlaybookWords size="message">{rules}</PlaybookWords>
        </div>
      )}
      <Lines lines={lines} />
      {empty.length === 0 ? null : (
        <span {...stylex.props(look.small, look.muted)}>
          <Trans>
            Still empty: {what}.{" "}
            <button
              onClick={onFill}
              type="button"
              {...stylex.props(wordsButton)}
            >
              Fill in what you know.
            </button>
          </Trans>
        </span>
      )}
    </>
  );
};

/** The pages of how it works, the newest first. */
type Book = Awaited<ReturnType<TeammatesApi["playbook"]>>["items"][number];
type Books = Listed<Book>;

/** How it works, in its own words: one text, saved over the version the person had in front of them. */
const Written = ({
  teammate,
  playbook,
  books,
}: {
  teammate: Profile;
  /** What the page has of it, for where `books` couldn't be read. */
  playbook: string | undefined;
  books: Books;
}) => {
  const { t } = useLingui();
  const now = useMinute();
  const { busy, failure, change } = useChange();
  const { teammateId, generation, name, rights } = teammate;
  const writes = rights.includes("savePlaybook");
  const pages = usePages(
    books,
    ({ version }) => String(version),
    async ({ teammates }, cursor) =>
      await teammates.playbook({ teammateId, generation, cursor })
  );
  /** What the person wrote, and the version they began from. */
  const [begun, setBegun] = useKept<Pick<Book, "body" | "version">>(
    ofTeammate(teammateId, "how")
  );
  const [editing, setEditing] = useState(begun !== undefined);
  const [current, ...earlier] = pages.items;
  if (current === undefined) {
    return pages.unread ? (
      <div {...stylex.props(look.stack, section.box)}>
        {playbook === undefined ? null : <Reads playbook={playbook} />}
        {pages.button}
      </div>
    ) : null;
  }
  const edit = () => {
    setEditing(true);
  };
  const text = begun?.body ?? current.body;
  const same = text.trim() === current.body.trim();
  /** Another was saved since; not while the person's own is on its way, which is read before it is done. */
  const moved =
    !busy && !same && begun !== undefined && begun.version !== current.version;
  const save = async (body: string) => {
    const saved = await change(
      async (session) =>
        await session.teammates.savePlaybook({
          teammateId,
          generation,
          version: current.version,
          body,
        })
    );
    if (saved !== undefined) {
      setBegun(undefined);
      setEditing(false);
    }
  };
  return (
    <div {...stylex.props(look.stack, section.box)}>
      {editing ? (
        <>
          <Textarea
            aria-label={t`How ${name} works`}
            autoFocus
            onValueChange={(next) => {
              setBegun(
                next === current.body
                  ? undefined
                  : {
                      body: next,
                      // Text core has already begins again from there.
                      version:
                        begun === undefined || same
                          ? current.version
                          : begun.version,
                    }
              );
            }}
            readOnly={busy}
            rows={12}
            value={text}
          />
          {moved ? (
            <output {...stylex.props(look.small, look.muted)}>
              <Trans>
                This changed since you began. Saving puts your text in its
                place, and keeps the other under Earlier versions.
              </Trans>
            </output>
          ) : null}
          <div {...stylex.props(look.row)}>
            <Why why={same ? t`You haven’t changed anything yet.` : undefined}>
              <Button
                disabled={same || text.trim() === "" || busy}
                focusableWhenDisabled
                onClick={() => {
                  void save(text);
                }}
                size="sm"
                status={busy ? "loading" : "idle"}
              >
                <Trans>Save</Trans>
              </Button>
            </Why>
            <Button
              disabled={busy}
              onClick={() => {
                setBegun(undefined);
                setEditing(false);
              }}
              size="sm"
              variant="ghost"
            >
              <Trans>Cancel</Trans>
            </Button>
          </div>
        </>
      ) : (
        <>
          <Reads playbook={current.body} onFill={writes ? edit : undefined} />
          {writes ? (
            <span>
              <Button
                aria-label={t`Change how ${name} works`}
                onClick={edit}
                size="sm"
                variant="outline"
              >
                <Trans>Edit</Trans>
              </Button>
            </span>
          ) : null}
        </>
      )}
      <Failed why={failure} />
      {earlier.length === 0 ? null : (
        <Collapsible fitContent variant="plain">
          <CollapsibleTrigger weight="normal">
            <Trans>Earlier versions</Trans>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ol
              // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
              role="list"
              {...stylex.props(look.list, styles.versions)}
            >
              {earlier.map(({ version, body, createdAt }: Book) => (
                <li key={version} {...stylex.props(look.stack, styles.version)}>
                  <span {...stylex.props(look.tiny, look.muted)}>
                    {mailTime(createdAt, now)}
                  </span>
                  <span {...stylex.props(look.small, styles.book)}>{body}</span>
                  {writes ? (
                    <Button
                      disabled={busy}
                      onClick={() => {
                        void save(body);
                      }}
                      size="xs"
                      variant="outline"
                    >
                      <Trans>Use this again</Trans>
                    </Button>
                  ) : null}
                </li>
              ))}
            </ol>
            {pages.button}
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
};

/** How it works: as the page has it, until its versions are read too. */
export const Playbook = ({
  teammate,
  playbook,
  open,
}: {
  teammate: Profile;
  playbook: string | undefined;
  open: boolean;
}) => {
  const { teammateId, generation } = teammate;
  const books = useListed(
    teammate,
    open,
    async (api) => await api.playbook({ teammateId, generation })
  );
  if (books !== undefined) {
    return <Written books={books} playbook={playbook} teammate={teammate} />;
  }
  return playbook === undefined ? null : <Reads playbook={playbook} />;
};
