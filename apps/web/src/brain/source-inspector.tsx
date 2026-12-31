import { firstLineOf } from "@grasp-os/shared/brain-sources";
import type {
  BrainSourceRef,
  BrainSourceText,
  BrainSourceVersionPage,
  BrainUpload,
} from "@grasp-os/shared/brain-sources";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { useCore } from "../core/use-core.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { formatDate } from "../format.ts";
import { connectionOfSource } from "./connection-feeds.tsx";
import { LearnedSection } from "./learned-section.tsx";
import { useProducerLabel } from "./producer-label.ts";
import { RunBookmarkAction } from "./run-bookmark.tsx";
import { ShelfInspector } from "./shelf-parts.tsx";
import type { PanelPart } from "./shelf-parts.tsx";
import { keyOf, readFrom } from "./source-calls.ts";
import type { Read } from "./source-calls.ts";
import { UploadActions } from "./source-upload.tsx";
import type { UploadTeam } from "./upload-files-dialog.tsx";

// One kept source open beside the shelf: its text, its versions, what the
// Brain learned from it, and what the person may do to it. Texts are shown
// as text, never markup.

const styles = stylex.create({
  versions: { display: "flex", flexDirection: "column", gap: space["1"] },
  start: { alignSelf: "flex-start" },
  // What a section of the inspector holds, other than its rows and its
  // text: at the panel's own inset, as the text is.
  cardBody: {
    paddingBlock: space["3"],
    paddingInline: space.sidePanelPadding,
  },
  // Texts are shown as text, with their own line breaks.
  plain: { whiteSpace: "pre-wrap" },
});

/**
 * Where and when a kept read was read (a `connected` source): its
 * system's name, when known, and its version's time.
 */
const ReadFrom = ({
  connectionId,
  read,
  names,
}: {
  connectionId: string;
  read: BrainSourceText;
  names: ReadonlyMap<string, string>;
}) => {
  const name = names.get(connectionId);
  const readOn = formatDate(read.addedAt);
  return name === undefined ? (
    <Trans>Read from a shared connection on {readOn}</Trans>
  ) : (
    <Trans>
      Read from {name} on {readOn}
    </Trans>
  );
};

/** A source's versions, newest first, the one shown marked. */
const VersionList = ({
  page,
  shown,
  source,
  onChoose,
  onMore,
}: {
  page: BrainSourceVersionPage;
  shown: number | undefined;
  source: BrainSourceRef;
  onChoose: (version: number) => void;
  onMore: (page: BrainSourceVersionPage) => void;
}) => {
  const core = useCore();
  const [more, setMore] = useState<Read<BrainSourceVersionPage>>();
  const { before } = page;
  return (
    <div {...stylex.props(styles.versions)}>
      <ItemGroup>
        {page.versions.map(({ version, addedAt }) => {
          const added = formatDate(addedAt);
          return (
            <Item active={version === shown} asChild key={version} size="xs">
              {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the version and its date are its words, as the Item's children */}
              <button
                aria-pressed={version === shown}
                onClick={() => {
                  onChoose(version);
                }}
                type="button"
              >
                <ItemContent>
                  <ItemTitle>
                    <Trans>
                      Version {version}, added {added}
                    </Trans>
                  </ItemTitle>
                </ItemContent>
              </button>
            </Item>
          );
        })}
      </ItemGroup>
      {more?.state === "refused" || before !== null ? (
        <div {...stylex.props(styles.versions, styles.cardBody)}>
          {more?.state === "refused" ? (
            <ErrorText>{more.message}</ErrorText>
          ) : null}
          {before === null ? null : (
            <Button
              status={more?.state === "loading" ? "loading" : "idle"}
              style={styles.start}
              onClick={() => {
                setMore({ state: "loading" });
                void (async () => {
                  const answer = await readFrom(
                    core,
                    async (sources) => await sources.versions(source, before)
                  );
                  setMore(answer.state === "refused" ? answer : undefined);
                  if (answer.state === "ready") {
                    onMore(answer.data);
                  }
                })();
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Trans>Older versions</Trans>
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
};

/** What the panel says of a source it can't show, under its name: nothing for one it can. */
const aboutOf = (versions: Read<BrainSourceVersionPage>): ReactNode => {
  if (versions.state === "refused") {
    return <ErrorText>{versions.message}</ErrorText>;
  }
  return undefined;
};

/**
 * Whether core answered that no version of a source is the person's to
 * read: alike for one it hasn't and one they may not read.
 */
const noneReadable = (versions: Read<BrainSourceVersionPage>): boolean =>
  versions.state === "ready" && versions.data.versions.length === 0;

/** The version's text for its section, a placeholder while it is read, or why it isn't there. */
const saidOf = (
  text: Read<BrainSourceText | null>
): { text?: ReactNode; content?: ReactNode } => {
  if (text.state === "refused") {
    return {
      content: (
        <div {...stylex.props(styles.cardBody)}>
          <ErrorText>{text.message}</ErrorText>
        </div>
      ),
    };
  }
  if (text.state === "loading") {
    return {
      content: (
        <div {...stylex.props(styles.cardBody)}>
          <Skeleton />
        </div>
      ),
    };
  }
  return text.data === null
    ? {
        content: (
          <div {...stylex.props(styles.cardBody)}>
            <Text size="sm" color="muted">
              <Trans>You can&apos;t read this version.</Trans>
            </Text>
          </div>
        ),
      }
    : {
        text: <span {...stylex.props(styles.plain)}>{text.data.text}</span>,
      };
};

/**
 * What the person may do to an upload, as core says, as the panel's
 * section: none for any other source, or an upload they may not change.
 */
const useUploadSection = (
  source: BrainSourceRef,
  {
    teams,
    onChanged,
    onDeleted,
  }: {
    teams: UploadTeam[];
    onChanged: (source: BrainSourceRef) => void;
    onDeleted: (source: BrainSourceRef) => void;
  }
): PanelPart[] => {
  const core = useCore();
  const producerLabel = useProducerLabel();
  const { producer, id } = source;
  const [upload, setUpload] = useState<Read<BrainUpload | null>>({
    state: "loading",
  });
  useEffect(() => {
    let left = false;
    const read = async (): Promise<void> => {
      const answer = await readFrom(
        core,
        async (sources) => await sources.uploadOf(id)
      );
      if (!left) {
        setUpload(answer);
      }
    };
    if (producer === "upload") {
      void read();
    }
    return () => {
      left = true;
    };
  }, [core, producer, id]);
  if (upload.state === "refused") {
    return [
      {
        id: "upload",
        label: producerLabel("upload"),
        content: (
          <div {...stylex.props(styles.cardBody)}>
            <ErrorText>{upload.message}</ErrorText>
          </div>
        ),
      },
    ];
  }
  if (upload.state === "loading" || upload.data === null) {
    return [];
  }
  return [
    {
      id: "upload",
      label: producerLabel("upload"),
      content: (
        <UploadActions
          onChanged={onChanged}
          onDeleted={onDeleted}
          source={source}
          teams={teams}
          upload={upload.data}
        />
      ),
    },
  ];
};

const bookmarkSection = (
  { producer, id }: BrainSourceRef,
  version: number | undefined,
  onBookmarkChange: () => void
): PanelPart[] => {
  if (producer === "run" && version !== undefined) {
    return [
      {
        id: "bookmark",
        label: i18n._(msg`Private bookmark`),
        content: (
          <div {...stylex.props(styles.cardBody)}>
            <RunBookmarkAction
              key={version}
              runId={id}
              version={version}
              onChanged={onBookmarkChange}
            />
          </div>
        ),
      },
    ];
  }
  return [];
};

/**
 * One source, in an inspector: its first line, its versions the person may
 * read, the text of the one the address names (else the newest), and what
 * they may do to an upload. Choosing a version changes the address, so the
 * address and the panel never disagree. A source with no version the
 * person may read closes the panel: a link to one opens the shelf.
 */
export const SourcePanel = ({
  source,
  version: asked,
  onBookmarkChange,
  teams,
  connectedNames,
  onChoose,
  onChanged,
  onDeleted,
  onClose,
  onGone,
}: {
  source: BrainSourceRef;
  onBookmarkChange: () => void;
  /** The version the address names: the newest they may read when left out. */
  version: number | undefined;
  /** Shows another of its versions. */
  onChoose: (version: number) => void;
  /** None of its versions is theirs to read, or core has no such source. */
  onGone: () => void;
  teams: UploadTeam[];
  /** The names of the shared connections whose kept reads they may read, by ID. */
  connectedNames: ReadonlyMap<string, string>;
  /** A new version of it was added. */
  onChanged: (source: BrainSourceRef) => void;
  /** It was deleted. */
  onDeleted: (source: BrainSourceRef) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const producerLabel = useProducerLabel();
  // Read by its producer and id: the address gives an equal source anew
  // on each step, such as choosing a version.
  const { producer, id } = source;
  const [versions, setVersions] = useState<Read<BrainSourceVersionPage>>({
    state: "loading",
  });
  // Each read is kept with the version it is of, so a version picked
  // after it shows as loading, never under the text of the one before.
  const [readOf, setReadOf] = useState<{
    version: number;
    answer: Read<BrainSourceText | null>;
  }>();
  const uploadSection = useUploadSection(source, {
    teams,
    onChanged,
    onDeleted,
  });
  useEffect(() => {
    let left = false;
    const read = async (): Promise<void> => {
      const answer = await readFrom(
        core,
        async (sources) => await sources.versions({ producer, id })
      );
      if (!left) {
        setVersions(answer);
      }
    };
    void read();
    return () => {
      left = true;
    };
  }, [core, producer, id]);
  const newest =
    versions.state === "ready" ? versions.data.versions[0]?.version : undefined;
  const shown = asked ?? newest;
  const gone = noneReadable(versions);
  useEffect(() => {
    if (gone) {
      onGone();
    }
  }, [gone, onGone]);
  useEffect(() => {
    let left = false;
    const read = async (version: number): Promise<void> => {
      const answer = await readFrom(
        core,
        async (sources) => await sources.read({ producer, id }, version)
      );
      if (!left) {
        setReadOf({ version, answer });
      }
    };
    if (shown !== undefined) {
      void read(shown);
    }
    return () => {
      left = true;
    };
  }, [core, producer, id, shown]);

  const text: Read<BrainSourceText | null> =
    readOf !== undefined && readOf.version === shown
      ? readOf.answer
      : { state: "loading" };
  const read =
    text.state === "ready" && text.data !== null ? text.data : undefined;
  const version = read?.version;
  const connectionId = connectionOfSource(source);
  const said = saidOf(text);
  const sections: PanelPart[] = [];
  if (shown !== undefined) {
    sections.push({
      id: "text",
      label: t({ message: "Text", context: "a version of a source's text" }),
      ...said,
    });
  }
  sections.push(...bookmarkSection(source, version, onBookmarkChange));
  if (versions.state === "ready" && versions.data.versions.length > 0) {
    sections.push({
      id: "versions",
      label: t`Versions`,
      content: (
        <VersionList
          onChoose={onChoose}
          page={versions.data}
          shown={shown}
          source={source}
          onMore={(page) => {
            setVersions({
              state: "ready",
              data: {
                versions: [...versions.data.versions, ...page.versions],
                before: page.before,
              },
            });
          }}
        />
      ),
    });
  }
  // A source whose versions core refused shows only why.
  if (versions.state !== "refused") {
    sections.push(...uploadSection);
  }
  const title =
    read === undefined
      ? producerLabel(source.producer)
      : firstLineOf(read.text) || t`No first line`;
  return (
    <ShelfInspector
      description={aboutOf(versions)}
      foot={
        read === undefined ? undefined : (
          <LearnedSection
            key={`${keyOf(source)}#${read.version}`}
            source={source}
            version={read.version}
          />
        )
      }
      loading={
        versions.state === "loading" ||
        (shown !== undefined && text.state === "loading")
      }
      meta={
        read === undefined
          ? undefined
          : [
              t`Version ${version}`,
              ...(connectionId === undefined
                ? []
                : [
                    <ReadFrom
                      connectionId={connectionId}
                      key="read"
                      names={connectedNames}
                      read={read}
                    />,
                  ]),
            ]
      }
      onClose={onClose}
      sections={sections}
      title={title}
    />
  );
};
