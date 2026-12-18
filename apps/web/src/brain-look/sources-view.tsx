import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronRightIcon, Icon, UploadIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useRef } from "react";

import { useToday } from "../use-minute.ts";
import type { Fact, Source } from "./fixtures.ts";
import type { Leave } from "./leave.ts";
import { layout, prose, surface } from "./look-styles.ts";
import {
  OnlyYou,
  Row,
  RowGroup,
  Section,
  SourceMark,
  TrayHead,
} from "./parts.tsx";
import {
  countSays,
  daySays,
  learnedFrom,
  readersSay,
  sourceKeeps,
  syncedSays,
  topicOf,
} from "./reading.ts";

// Where the Brain learns from: every connected app, uploaded file and
// interview, and for the one open first what Grasp learned from it, then
// the thing itself.

const styles = stylex.create({
  list: { display: "flex", flexDirection: "column", gap: space["4"] },
  import: { display: "flex" },
  file: { display: "none" },
  learned: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    margin: 0,
    borderWidth: 0,
    paddingBlock: space["3"],
    textAlign: "start",
    font: "inherit",
    color: colors.mutedForeground,
    cursor: "pointer",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": {
        default: null,
        [media.hover]: `color-mix(in oklab, ${colors.foreground} 3%, transparent)`,
      },
    },
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  block: { paddingBlock: space["4"] },
  fact: {
    display: "flex",
    alignItems: "baseline",
    gap: space["3"],
    paddingBlock: space["3"],
  },
  day: { flexShrink: 0, width: "5rem" },
});

/** A picked file as a source Grasp has just begun to read. It stays in this browser. */
const sourceFrom = (file: File, index: number): Source => ({
  id: `import-${Date.now()}-${index}`,
  app: "upload",
  name: file.name,
  kind: "Uploaded file",
  holds: `${Math.max(Math.round(file.size / 1024), 1)} KB`,
  syncedMinutesAgo: 0,
  readers: "you",
  preview: "",
  versions: [{ daysAgo: 0, what: "Uploaded by you" }],
});

/** The one accent of the view: picks files, which then stand first in the list. */
const ImportFiles = ({
  onImport,
}: {
  onImport: (sources: Source[]) => void;
}) => {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div {...stylex.props(styles.import)}>
      <input
        aria-label="Files to import"
        multiple
        onChange={({ currentTarget }) => {
          const picked = [...(currentTarget.files ?? [])];
          // The same file can then be picked again.
          currentTarget.value = "";
          if (picked.length > 0) {
            onImport(picked.map(sourceFrom));
          }
        }}
        ref={input}
        tabIndex={-1}
        type="file"
        {...stylex.props(styles.file)}
      />
      <Button
        onClick={() => {
          input.current?.click();
        }}
        size="sm"
      >
        <Icon icon={UploadIcon} />
        Import files
      </Button>
    </div>
  );
};

export const SourceList = ({
  sources,
  query,
  selected,
  onChoose,
  onImport,
}: {
  sources: readonly Source[];
  query: string;
  selected: string | undefined;
  onChoose: (id: string) => void;
  onImport: (sources: Source[]) => void;
}) => {
  const today = useToday();
  const shown = sources.filter((source) => sourceKeeps(query, source));
  return (
    <div {...stylex.props(styles.list)}>
      <RowGroup label="Sources">
        {shown.map((source) => (
          <Row
            key={source.id}
            line={`${source.holds} · ${syncedSays(source.syncedMinutesAgo, today)}`}
            mark={<SourceMark app={source.app} />}
            onChoose={() => {
              onChoose(source.id);
            }}
            selected={source.id === selected}
            title={source.name}
          />
        ))}
      </RowGroup>
      {shown.length === 0 ? (
        <Text color="muted" size="sm">
          No source is called that.
        </Text>
      ) : null}
      <ImportFiles onImport={onImport} />
    </div>
  );
};

/** One thing learned from a source, which leads to it on its topic. */
const LearnedRow = ({
  fact,
  onFact,
}: {
  fact: Fact;
  onFact: (fact: Fact) => void;
}) => (
  <li {...stylex.props(surface.ruled)}>
    <button
      onClick={() => {
        onFact(fact);
      }}
      type="button"
      {...stylex.props(styles.learned, layout.edge, focusRing)}
    >
      <span {...stylex.props(layout.grow)}>
        <Text as="span" color="default" size="sm" style={layout.inline}>
          {fact.text}
        </Text>
        <Text as="span" color="muted" size="xs" style={layout.inline}>
          {topicOf(fact.topic)?.name}
        </Text>
      </span>
      {fact.onlyYou === true ? <OnlyYou /> : null}
      <Icon icon={ChevronRightIcon} />
    </button>
  </li>
);

export const SourceTray = ({
  source,
  leave,
  onFact,
}: {
  source: Source;
  leave: Leave;
  onFact: (fact: Fact) => void;
}) => {
  const today = useToday();
  const learned = learnedFrom(source.id);
  return (
    <article aria-label={source.name} {...stylex.props(surface.tray)}>
      <TrayHead
        about={source.kind}
        mark={<SourceMark app={source.app} />}
        name={source.name}
        readers={source.readers}
      />
      <Section
        end={learned.length === 0 ? null : countSays(learned.length, "fact")}
        name="What Grasp learned from this"
      >
        {learned.length === 0 ? (
          <div {...stylex.props(styles.block, layout.edge)}>
            <Text color="muted" size="sm">
              Grasp is still reading this. What it learns appears here.
            </Text>
          </div>
        ) : (
          <ul {...stylex.props(layout.list)}>
            {learned.map((fact) => (
              <LearnedRow fact={fact} key={fact.id} onFact={onFact} />
            ))}
          </ul>
        )}
      </Section>
      {source.preview === "" ? null : (
        <Section end={source.holds} name="Preview">
          <div {...stylex.props(styles.block, layout.edge)}>
            <p {...stylex.props(prose.text)}>{source.preview}</p>
          </div>
        </Section>
      )}
      <Section
        end={`Read ${syncedSays(source.syncedMinutesAgo, today)}`}
        name="Versions"
      >
        <ul {...stylex.props(layout.list)}>
          {source.versions.map(({ daysAgo, what }) => (
            <li
              key={`${daysAgo}-${what}`}
              {...stylex.props(styles.fact, layout.edge, surface.ruled)}
            >
              <span {...stylex.props(styles.day)}>
                <Text as="span" color="muted" size="xs">
                  {daySays(daysAgo, today)}
                </Text>
              </span>
              <Text as="span" color="default" size="sm">
                {what}
              </Text>
            </li>
          ))}
        </ul>
      </Section>
      <Section name="Who can read it">
        <div {...stylex.props(styles.block, layout.edge)}>
          <Text color="default" size="sm">
            {readersSay(source.readers)}
          </Text>
          <Text color="muted" size="xs">
            {source.readers === "you"
              ? "What Grasp learns from it stays yours, also on topics others read."
              : "What Grasp learns from it is read by the same people."}
          </Text>
        </div>
      </Section>
      <div {...stylex.props(layout.foot)}>
        <Button
          onClick={() => {
            leave.ask(`What's new in ${source.name}?`);
          }}
          size="sm"
          variant="outline"
        >
          Ask about this
        </Button>
      </div>
    </article>
  );
};
