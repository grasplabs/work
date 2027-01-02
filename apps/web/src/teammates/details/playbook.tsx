import type { Profile, TeammatesApi } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { Why } from "../../components/why-tooltip.tsx";
import { LoadingLines } from "../../frame/page-states.tsx";
import { mailTime } from "../../home/mail/mail-words.ts";
import { useMinute } from "../../hooks/use-minute.ts";
import { look } from "../look-styles.ts";
import { usePages } from "../pages.tsx";
import type { Listed } from "../pages.tsx";
import { Failed } from "../parts.tsx";
import { OwnWords } from "../plain-parts.tsx";
import { ofTeammate, useKept } from "../unsent-drafts.ts";
import { useChange } from "../use-change.ts";
import { section } from "./section-styles.ts";
import { useListed } from "./use-listed.ts";

const styles = stylex.create({
  book: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  versions: { gap: space["4"], paddingBlockStart: space["3"] },
  version: { alignItems: "flex-start", gap: space["2"] },
});

/** The pages of how it works, the newest first. */
type Book = Awaited<ReturnType<TeammatesApi["playbook"]>>["items"][number];
type Books = Listed<Book>;

/** How it works, in its own words: one text, saved over the version the person had in front of them. */
const Written = ({ teammate, books }: { teammate: Profile; books: Books }) => {
  const { t } = useLingui();
  const now = useMinute();
  const { busy, failure, change } = useChange();
  const { teammateId, generation, name } = teammate;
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
  const [current, ...before] = pages.items;
  // One made with just a name starts with nothing written: there is nothing in that to use again.
  const earlier = before.filter(({ body }) => body.trim() !== "");
  if (current === undefined) {
    return pages.unread ? (
      <SidePanelSection title={t`How it works`}>
        <div {...stylex.props(look.stack, section.box)}>{pages.button}</div>
      </SidePanelSection>
    ) : null;
  }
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
    <SidePanelSection
      action={
        editing ? undefined : (
          <Button
            aria-label={t`Change how ${name} works`}
            onClick={() => {
              setEditing(true);
            }}
            size="xs"
            variant="ghost"
          >
            <Trans>Edit</Trans>
          </Button>
        )
      }
      title={t`How it works`}
    >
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
              rows={6}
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
              <Why
                why={same ? t`You haven’t changed anything yet.` : undefined}
              >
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
          <OwnWords small>{current.body}</OwnWords>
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
                  <li
                    key={version}
                    {...stylex.props(look.stack, styles.version)}
                  >
                    <span {...stylex.props(look.tiny, look.muted)}>
                      {mailTime(createdAt, now)}
                    </span>
                    <span {...stylex.props(look.small, styles.book)}>
                      {body}
                    </span>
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
                  </li>
                ))}
              </ol>
              {pages.button}
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </SidePanelSection>
  );
};

/** How it works, once it is read. */
export const Playbook = ({
  teammate,
  open,
}: {
  teammate: Profile;
  open: boolean;
}) => {
  const { t } = useLingui();
  const { teammateId, generation } = teammate;
  const books = useListed(
    teammate,
    open,
    async (api) => await api.playbook({ teammateId, generation })
  );
  return books === undefined ? (
    <SidePanelSection title={t`How it works`}>
      <div {...stylex.props(look.stack, section.box)}>
        <LoadingLines />
      </div>
    </SidePanelSection>
  ) : (
    <Written books={books} teammate={teammate} />
  );
};
