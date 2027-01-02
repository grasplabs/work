import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Input } from "@grasp-os/ui/components/input";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  Icon,
  SearchIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";

import { highlights, isAside, matchesIn } from "./find.ts";
import { AroundViewer } from "./viewers/viewer-parts.tsx";

// A file open, filling its room. One quiet bar: the file's mark and its
// name, which is the way to the other files there are where there are more;
// at its end what the page has for it (its versions, the viewer's own
// controls), find (⌘F), how it is saved, and the way out. Under it, what
// the page draws: `viewer`, a viewer of its own (viewers/) from edge to
// edge, which scrolls and zooms itself, else a page to read. Over its foot,
// what the page lets float there (`over`), which covers so much of it
// (`AroundViewer`). Find marks its matches with the browser's highlights.
// On a phone what the page has stands on a line of its own under the name.

/** The highlights find draws, by their names in the canvas's styles. */
const MATCHES = "artifact-workspace-match";
const CURRENT = "artifact-workspace-match-current";

/** The bar's height. */
const BAR = "60px";

const styles = stylex.create({
  root: {
    display: "grid",
    gridTemplateRows: "auto minmax(0, 1fr)",
    gridTemplateColumns: "minmax(0, 1fr)",
    width: "100%",
    height: "100%",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    outline: "none",
  },
  // Only tells its keys from the file's (viewers/viewer-parts.tsx).
  over: { display: "contents" },
  bar: {
    display: "flex",
    flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["2"],
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: BAR,
    paddingBlockStart: `max(${space["2"]}, env(safe-area-inset-top))`,
    paddingBlockEnd: space["2"],
    // The file's mark and the last button's cross stand as far in.
    paddingLeft: `max(${space["5"]}, env(safe-area-inset-left))`,
    paddingRight: `max(${space["3"]}, env(safe-area-inset-right))`,
    backgroundColor: colors.sidebar,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: {
      default: colors.border,
      [media.forcedColors]: "CanvasText",
    },
  },
  // What changed in the file, in one quiet line under the bar.
  notice: {
    margin: 0,
    paddingBlock: space["2"],
    paddingInline: { default: space["6"], [media.maxSm]: space["4"] },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    backgroundColor: colors.sidebar,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  // The file, by its mark and its name, which ends in an ellipsis.
  file: {
    display: "flex",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
  },
  title: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    paddingBlock: space["1"],
    paddingInline: space["1"],
    fontFamily: font.sans,
    fontSize: size.messageText,
    lineHeight: size.messageTextLine,
    color: colors.foreground,
  },
  others: {
    borderWidth: 0,
    borderRadius: radius.md,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
      ":is([data-open])": colors.accent,
    },
    cursor: "pointer",
    textAlign: "start",
  },
  mark: { display: "flex", flexShrink: 0 },
  quiet: {
    display: "flex",
    flexShrink: 0,
    color: colors.mutedForeground,
    [iconVars.size]: size.iconSm,
  },
  name: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // On a phone a line of their own, under the name.
  tools: {
    display: "flex",
    flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
    alignItems: "center",
    gap: space["2"],
    flexShrink: 0,
    order: { default: 0, [media.maxSm]: 1 },
    width: { default: "auto", [media.maxSm]: "100%" },
    ":empty": { display: "none" },
  },
  controls: { display: "flex", ":empty": { display: "none" } },
  words: {
    paddingInline: space["1"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  find: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
    flexShrink: 1,
  },
  findField: { width: "14rem", minWidth: "6rem", flexShrink: 1 },
  ground: { position: "relative", minWidth: 0, minHeight: 0 },
  canvas: {
    position: "absolute",
    inset: 0,
    // What a viewer stacks, such as the grid's layers, stays under what floats over it.
    isolation: "isolate",
    overflow: "auto",
    overscrollBehavior: "contain",
    boxSizing: "border-box",
    backgroundColor: colors.sidebar,
    outline: "none",
    "::highlight(artifact-workspace-match)": {
      backgroundColor: colors.warningSubtle,
      color: "inherit",
    },
    "::highlight(artifact-workspace-match-current)": {
      backgroundColor: `color-mix(in oklch, ${colors.warning} 40%, transparent)`,
      color: "inherit",
    },
  },
  viewer: {
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
});

/** One of the files there are, as the bar names it. */
export interface ArtifactFile {
  /** Which file it is. */
  id: string;
  /** Its file's name. */
  name: string;
  icon: ReactNode;
}

/**
 * Marks `ranges` as find's matches, `current` the one shown, and brings it
 * into view; clears them when find closes or the workspace goes.
 */
const useMarks = (ranges: readonly Range[], current: number): void => {
  useEffect(() => {
    const registry = highlights();
    const shown = ranges[current];
    if (registry !== undefined) {
      registry.set(MATCHES, new Highlight(...ranges));
      registry.set(
        CURRENT,
        shown === undefined ? new Highlight() : new Highlight(shown)
      );
    }
    shown?.startContainer.parentElement?.scrollIntoView({ block: "center" });
    return () => {
      registry?.delete(MATCHES);
      registry?.delete(CURRENT);
    };
  }, [ranges, current]);
};

/** Find, in the bar's end: the words, which match of how many, the way between them, and close. */
const FindBar = ({
  value,
  count,
  current,
  field,
  onChange,
  onMove,
  onClose,
}: {
  value: string;
  count: number;
  current: number;
  field: RefObject<HTMLInputElement | null>;
  onChange: (value: string) => void;
  onMove: (direction: 1 | -1) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const shown = current + 1;
  let counted = "";
  if (value.trim() !== "") {
    counted = count === 0 ? t`No matches` : t`${shown} / ${count}`;
  }
  return (
    <div {...stylex.props(styles.find)}>
      <Input
        aria-label={t`Find in the file`}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onMove(event.shiftKey ? -1 : 1);
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        onValueChange={onChange}
        placeholder={t`Find in the file`}
        ref={field}
        size="sm"
        style={styles.findField}
        type="search"
        value={value}
      />
      <output aria-live="polite" {...stylex.props(styles.words)}>
        {counted}
      </output>
      <Button
        aria-label={t`Previous match`}
        disabled={count === 0}
        focusableWhenDisabled
        onClick={() => {
          onMove(-1);
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={ChevronUpIcon} />
      </Button>
      <Button
        aria-label={t`Next match`}
        disabled={count === 0}
        focusableWhenDisabled
        onClick={() => {
          onMove(1);
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={ChevronDownIcon} />
      </Button>
      <Button
        aria-label={t`Close find`}
        onClick={onClose}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </div>
  );
};

/** The file shown, which is the way to the others where there are more. */
const FileName = ({
  files,
  shown,
  onFile,
}: {
  files: readonly ArtifactFile[];
  shown: string;
  onFile: (id: string) => void;
}) => {
  const file = files.find(({ id }) => id === shown);
  if (file === undefined) {
    return null;
  }
  const said = (
    <>
      <span {...stylex.props(styles.mark)}>{file.icon}</span>
      <span title={file.name} {...stylex.props(styles.name)}>
        {file.name}
      </span>
    </>
  );
  if (files.length === 1) {
    return <p {...stylex.props(styles.title)}>{said}</p>;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          {...stylex.props(styles.title, styles.others, focusRing)}
        >
          {said}
          <span {...stylex.props(styles.quiet)}>
            <Icon icon={ChevronDownIcon} />
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup onValueChange={onFile} value={shown}>
          {files.map(({ id, name }) => (
            <DropdownMenuRadioItem closeOnSelect key={id} value={id}>
              {name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** A file open, filling its room (see the file's head). */
export const ArtifactWorkspace = ({
  start,
  files,
  shown,
  onFile,
  onClose,
  tools,
  actions,
  notice,
  searchable = false,
  viewer = false,
  over,
  children,
}: {
  /** Before the file's name: the way to the sidebar, where that is folded. */
  start?: ReactNode;
  /** The files there are, and the `id` of the one shown. */
  files: readonly ArtifactFile[];
  shown: string;
  onFile: (id: string) => void;
  onClose: () => void;
  /** What the page has for the file: its versions, its views. */
  tools?: ReactNode;
  /** How it is saved. */
  actions: ReactNode;
  /** One plain line about the file, under the bar. */
  notice?: string | undefined;
  /** Find in the canvas's words (⌘F). */
  searchable?: boolean;
  /** The canvas is a viewer, edge to edge, which scrolls and zooms itself. */
  viewer?: boolean;
  /** What floats over the middle of the canvas's foot, and how high and wide it covers that at rest, in CSS pixels. */
  over?: { covers: number; wide: number; drawn: ReactNode } | undefined;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const [findAsked, setFindAsked] = useState(false);
  const [find, setFind] = useState("");
  const [current, setCurrent] = useState(0);
  const [ranges, setRanges] = useState<Range[]>([]);
  const field = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [controls, setControls] = useState<HTMLElement | null>(null);
  const findOpen = searchable && findAsked;
  useMarks(ranges, current);
  // The matches, found again whenever the words or what is drawn change
  // (another version, another view): watched while find is open.
  useEffect(() => {
    const where = findOpen ? canvas.current : null;
    const again = () => {
      setRanges(where === null ? [] : matchesIn(where, find));
      setCurrent(0);
    };
    again();
    const watcher = new MutationObserver((changes) => {
      // The viewer's own controls change as it zooms: the words stay.
      if (changes.some(({ target }) => !isAside(target))) {
        again();
      }
    });
    if (where !== null) {
      watcher.observe(where, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
    return () => {
      watcher.disconnect();
    };
  }, [find, findOpen]);
  // Focus goes to find as it opens.
  useEffect(() => {
    if (findOpen) {
      field.current?.select();
    }
  }, [findOpen]);
  const openFind = () => {
    setFindAsked(true);
    field.current?.select();
  };
  const closeFind = () => {
    setFindAsked(false);
    setFind("");
    root.current?.focus({ preventScroll: true });
  };
  const moveMatch = (direction: 1 | -1) => {
    if (ranges.length > 0) {
      setCurrent(
        (before) => (before + direction + ranges.length) % ranges.length
      );
    }
  };
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (
      searchable &&
      !event.defaultPrevented &&
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault();
      openFind();
    }
  };
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the key is the bar's own, also a control
    <div
      data-slot="artifact-workspace"
      onKeyDown={onKey}
      ref={root}
      tabIndex={-1}
      {...stylex.props(styles.root)}
    >
      <div>
        <div {...stylex.props(styles.bar)}>
          {start}
          <div {...stylex.props(styles.file)}>
            <FileName files={files} onFile={onFile} shown={shown} />
          </div>
          <div {...stylex.props(styles.tools)}>
            {findOpen ? (
              <FindBar
                count={ranges.length}
                current={current}
                field={field}
                onChange={setFind}
                onClose={closeFind}
                onMove={moveMatch}
                value={find}
              />
            ) : null}
            {tools}
            <div ref={setControls} {...stylex.props(styles.controls)} />
          </div>
          {searchable && !findOpen ? (
            <Button
              aria-label={t`Find in the file`}
              onClick={openFind}
              size="icon"
              variant="ghost"
            >
              <Icon icon={SearchIcon} />
            </Button>
          ) : null}
          {actions}
          <Button
            aria-label={t`Close`}
            onClick={onClose}
            size="icon"
            variant="ghost"
          >
            <Icon icon={XIcon} />
          </Button>
        </div>
        {notice === undefined ? null : (
          <p {...stylex.props(styles.notice)}>{notice}</p>
        )}
      </div>
      <div {...stylex.props(styles.ground)}>
        <div
          ref={canvas}
          {...stylex.props(styles.canvas, viewer && styles.viewer)}
        >
          <AroundViewer
            value={{
              controls,
              covered: over?.covers ?? 0,
              coveredWide: over?.wide ?? 0,
            }}
          >
            {children}
          </AroundViewer>
        </div>
        {over === undefined ? null : (
          <div data-over-file {...stylex.props(styles.over)}>
            {over.drawn}
          </div>
        )}
      </div>
    </div>
  );
};
