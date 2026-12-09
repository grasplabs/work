import { Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { KeyboardEvent } from "react";

import type { Atlas, RegionId } from "./brain-atlas.ts";
import type { Brain } from "./brain.ts";

interface SearchHit {
  key: string;
  title: string;
  context: string;
  to:
    | { kind: "region"; region: RegionId }
    | { kind: "note"; noteId: string }
    | { kind: "tools" }
    | { kind: "sources" };
}

const MAX_RESULTS = 8;

const styles = stylex.create({
  wrap: {
    position: "relative",
    paddingInline: space["2"],
    paddingBlockEnd: space["2"],
  },
  field: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    height: size.controlSm,
    paddingInline: space["2"],
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    color: colors.mutedForeground,
    transitionProperty: "box-shadow",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  fieldOpen: {
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.foreground}`,
  },
  input: {
    flex: 1,
    minWidth: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    outline: "none",
    "::placeholder": {
      color: colors.mutedForeground,
    },
  },
  clear: {
    borderWidth: 0,
    padding: 0,
    backgroundColor: "transparent",
    color: colors.mutedForeground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: 1,
    cursor: "pointer",
  },
  panel: {
    position: "absolute",
    insetInline: space["2"],
    insetBlockStart: `calc(${size.controlSm} + ${space["1"]})`,
    zIndex: 30,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    margin: 0,
    padding: space["1"],
    listStyle: "none",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.popover,
    boxShadow: shadow.menuShadow,
    maxHeight: "280px",
    overflowY: "auto",
  },
  hit: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    width: "100%",
    paddingBlock: space["1"],
    paddingInline: space["2"],
    borderWidth: 0,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.muted },
    },
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    textAlign: "start",
    cursor: "pointer",
  },
  hitActive: {
    backgroundColor: colors.muted,
  },
  hitTitle: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: font.weightMedium,
  },
  hitContext: {
    flexShrink: 0,
    maxWidth: "42%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: colors.mutedForeground,
    fontSize: "11px",
  },
  empty: {
    paddingBlock: space["2"],
    paddingInline: space["2"],
    color: colors.mutedForeground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
});

const noteContext = (
  kind: Brain["notes"][number]["kind"],
  home: RegionId | undefined,
  regionName: ReadonlyMap<RegionId, string>,
  labels: { space: string; tools: string; sources: string }
): string => {
  if (kind === "tool" || kind === "app") {
    return labels.tools;
  }
  if (kind === "source") {
    return labels.sources;
  }
  if (home !== undefined) {
    return regionName.get(home) ?? labels.space;
  }
  return labels.space;
};

const spaceHits = (
  needle: string,
  atlas: Atlas,
  labels: { space: string; tools: string; sources: string }
): SearchHit[] => {
  const hits: SearchHit[] = [];
  for (const region of atlas.regions) {
    if (region.id === "stem" || region.name === "") {
      continue;
    }
    if (
      region.name.toLocaleLowerCase().includes(needle) ||
      region.does.toLocaleLowerCase().includes(needle)
    ) {
      hits.push({
        key: `space:${region.id}`,
        title: region.name,
        context: labels.space,
        to: { kind: "region", region: region.id },
      });
    }
  }
  if (labels.tools.toLocaleLowerCase().includes(needle)) {
    hits.push({
      key: "space:tools",
      title: labels.tools,
      context: labels.space,
      to: { kind: "tools" },
    });
  }
  if (labels.sources.toLocaleLowerCase().includes(needle)) {
    hits.push({
      key: "space:sources",
      title: labels.sources,
      context: labels.space,
      to: { kind: "sources" },
    });
  }
  return hits;
};

const findHits = (
  query: string,
  atlas: Atlas,
  brain: Brain,
  labels: { space: string; tools: string; sources: string }
): SearchHit[] => {
  const needle = query.trim().toLocaleLowerCase();
  if (needle === "") {
    return [];
  }
  const regionName = new Map(atlas.regions.map((r) => [r.id, r.name]));
  const hits = spaceHits(needle, atlas, labels);

  for (const note of brain.notes) {
    if (
      note.kind === "gap" ||
      note.kind === "channel" ||
      note.kind === "company"
    ) {
      continue;
    }
    const matches =
      note.title.toLocaleLowerCase().includes(needle) ||
      note.summary.toLocaleLowerCase().includes(needle);
    if (!matches) {
      continue;
    }
    hits.push({
      key: `note:${note.id}`,
      title: note.title,
      context: noteContext(
        note.kind,
        atlas.home.get(note.id),
        regionName,
        labels
      ),
      to: { kind: "note", noteId: note.id },
    });
    if (hits.length >= MAX_RESULTS) {
      break;
    }
  }

  return hits.slice(0, MAX_RESULTS);
};

/** Compact instant search field sitting at the top of the Brain sidebar. */
export const BrainSidebarSearch = ({
  atlas,
  brain,
}: {
  atlas: Atlas;
  brain: Brain;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const hits = findHits(query, atlas, brain, {
    space: t`Space`,
    tools: t`Tools & Systems`,
    sources: t`Sources`,
  });
  const showResults = focused && query.trim().length > 0;
  const clampedIndex =
    hits.length === 0 ? 0 : Math.min(activeIndex, hits.length - 1);

  const openHit = (hit: SearchHit) => {
    setQuery("");
    setFocused(false);
    inputRef.current?.blur();
    if (hit.to.kind === "region") {
      void navigate({ to: "/brain", search: { region: hit.to.region } });
      return;
    }
    if (hit.to.kind === "tools") {
      void navigate({
        to: "/brain/sections/$sectionId",
        params: { sectionId: "tools" },
      });
      return;
    }
    if (hit.to.kind === "sources") {
      void navigate({ to: "/brain/sources" });
      return;
    }
    void navigate({
      to: "/brain/$noteId",
      params: { noteId: hit.to.noteId },
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      setQuery("");
      setFocused(false);
      inputRef.current?.blur();
      return;
    }
    if (event.key === "ArrowDown" && hits.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % hits.length);
      return;
    }
    if (event.key === "ArrowUp" && hits.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + hits.length) % hits.length);
      return;
    }
    if (event.key === "Enter" && hits.length > 0) {
      const hit = hits[clampedIndex];
      if (hit !== undefined) {
        event.preventDefault();
        openHit(hit);
      }
    }
  };

  return (
    <div {...stylex.props(styles.wrap)}>
      <div {...stylex.props(styles.field, focused && styles.fieldOpen)}>
        <Icon icon={SearchIcon} />
        <input
          aria-label={t`Search Brain`}
          onBlur={() => {
            setFocused(false);
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onFocus={() => {
            setFocused(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder={t`Search Brain…`}
          ref={inputRef}
          type="search"
          value={query}
          {...stylex.props(styles.input)}
        />
        {query.length > 0 ? (
          <button
            aria-label={t`Clear search`}
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            type="button"
            {...stylex.props(styles.clear, focusRing)}
          >
            ×
          </button>
        ) : null}
      </div>
      {showResults ? (
        <ul aria-label={t`Search results`} {...stylex.props(styles.panel)}>
          {hits.length === 0 ? (
            <li {...stylex.props(styles.empty)}>{t`No matching pages`}</li>
          ) : (
            hits.map((hit, index) => (
              <li key={hit.key}>
                <button
                  onClick={() => {
                    openHit(hit);
                  }}
                  onMouseDown={(event) => {
                    event.preventDefault();
                  }}
                  onMouseEnter={() => {
                    setActiveIndex(index);
                  }}
                  type="button"
                  {...stylex.props(
                    styles.hit,
                    index === clampedIndex && styles.hitActive,
                    focusRing
                  )}
                >
                  <span {...stylex.props(styles.hitTitle)}>{hit.title}</span>
                  <span {...stylex.props(styles.hitContext)}>
                    {hit.context}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
};
