import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  BoldIcon,
  ChevronDownIcon,
  HashIcon,
  Icon,
  ItalicIcon,
  RedoIcon,
  TextAlignCenterIcon,
  TextAlignEndIcon,
  TextAlignStartIcon,
  UnderlineIcon,
  UndoIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { StrikethroughIcon } from "../document-editor/icons.ts";
import { editorStyles } from "../document-editor/styles.ts";
import { Divider, keepSelection, Mark } from "../document-editor/toolbar.tsx";
import {
  BordersIcon,
  FillIcon,
  FreezeIcon,
  MergeIcon,
  WrapIcon,
} from "./sheet-icons.ts";
import type {
  SheetControls,
  SheetFormat,
  ViewerHandle,
} from "./viewers/viewer-handle.ts";

// The spreadsheet's ribbon: the document's calm row of 36px (its styles,
// marks and hairlines, document-editor/ribbon.tsx), docked flush under the
// page's bar while the person may write the workbook. Left to right:
// Undo and Redo; the number format (General, Number, Currency, Percent,
// Date); bold, italic, underline and strike; the fill and the borders;
// the alignment and wrapping; merging; freezing rows and columns; and at
// its end whether it is saved. Each acts on the cells chosen in the grid,
// through the page's handle (viewers/viewer-handle.ts), and shows their
// look pressed; a press keeps the grid's focus.
//
//   <SheetRibbon handle={handle} status={saved} />

/** The fills offered: a spreadsheet's usual light grounds, as the file keeps them. */
const fills = [
  { color: "#FFF2CC", label: "yellow" },
  { color: "#E2F0D9", label: "green" },
  { color: "#DDEBF7", label: "blue" },
  { color: "#FCE4D6", label: "red" },
  { color: "#EDEDED", label: "grey" },
] as const;

/** A choice in one of the ribbon's menus. */
interface Choice {
  label: string;
  onSelect: () => void;
}

/** A menu of the ribbon: its button, named `label`, and its choices. */
const RibbonMenu = ({
  icon,
  label,
  choices,
}: {
  icon: IconData;
  label: string;
  choices: readonly Choice[];
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button aria-label={label} size="xs" variant="ghost">
        <Icon icon={icon} />
        <Icon icon={ChevronDownIcon} />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" finalFocus="none">
      {choices.map((choice) => (
        <DropdownMenuItem
          key={choice.label}
          onSelect={() => {
            choice.onSelect();
          }}
        >
          {choice.label}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

/** Undo and Redo, and the number format. */
const HistoryAndNumbers = ({ sheet }: { sheet: SheetControls }) => {
  const { t } = useLingui();
  return (
    <>
      <span {...stylex.props(editorStyles.ribbonGroup)}>
        <Button
          aria-keyshortcuts="Meta+Z Control+Z"
          aria-label={t`Undo`}
          onClick={() => {
            sheet.undo();
          }}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={UndoIcon} />
        </Button>
        <Button
          aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z"
          aria-label={t`Redo`}
          onClick={() => {
            sheet.redo();
          }}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={RedoIcon} />
        </Button>
      </span>
      <Divider />
      <RibbonMenu
        choices={[
          {
            label: t({ message: "General", context: "a number format" }),
            onSelect: () => {
              sheet.numberFormat("general");
            },
          },
          {
            label: t({ message: "Number", context: "a number format" }),
            onSelect: () => {
              sheet.numberFormat("number");
            },
          },
          {
            label: t({ message: "Currency", context: "a number format" }),
            onSelect: () => {
              sheet.numberFormat("currency");
            },
          },
          {
            label: t({ message: "Percent", context: "a number format" }),
            onSelect: () => {
              sheet.numberFormat("percent");
            },
          },
          {
            label: t({ message: "Date", context: "a number format" }),
            onSelect: () => {
              sheet.numberFormat("date");
            },
          },
        ]}
        icon={HashIcon}
        label={t`Number format`}
      />
    </>
  );
};

/** Bold, italic, underline and strike; the fill and the borders. */
const Looks = ({
  sheet,
  format,
}: {
  sheet: SheetControls;
  format: SheetFormat;
}) => {
  const { t } = useLingui();
  const colourNames = {
    yellow: t({ message: "Yellow", context: "a cell's fill" }),
    green: t({ message: "Green", context: "a cell's fill" }),
    blue: t({ message: "Blue", context: "a cell's fill" }),
    red: t({ message: "Red", context: "a cell's fill" }),
    grey: t({ message: "Grey", context: "a cell's fill" }),
  };
  return (
    <>
      <span {...stylex.props(editorStyles.ribbonGroup)}>
        <Mark
          icon={BoldIcon}
          label={t`Bold`}
          onPress={() => {
            sheet.toggle("bold");
          }}
          pressed={format.bold}
        />
        <Mark
          icon={ItalicIcon}
          label={t`Italic`}
          onPress={() => {
            sheet.toggle("italic");
          }}
          pressed={format.italic}
        />
        <Mark
          icon={UnderlineIcon}
          label={t`Underline`}
          onPress={() => {
            sheet.toggle("underline");
          }}
          pressed={format.underline}
        />
        <Mark
          icon={StrikethroughIcon}
          label={t`Strikethrough`}
          onPress={() => {
            sheet.toggle("strike");
          }}
          pressed={format.strike}
        />
      </span>
      <Divider />
      <span {...stylex.props(editorStyles.ribbonGroup)}>
        <RibbonMenu
          choices={[
            {
              label: t`No fill`,
              onSelect: () => {
                sheet.fill(null);
              },
            },
            ...fills.map(({ color, label }) => ({
              label: colourNames[label],
              onSelect: () => {
                sheet.fill(color);
              },
            })),
          ]}
          icon={FillIcon}
          label={t`Fill colour`}
        />
        <RibbonMenu
          choices={[
            {
              label: t`All borders`,
              onSelect: () => {
                sheet.borders("all");
              },
            },
            {
              label: t`Outside borders`,
              onSelect: () => {
                sheet.borders("outside");
              },
            },
            {
              label: t`No borders`,
              onSelect: () => {
                sheet.borders("none");
              },
            },
          ]}
          icon={BordersIcon}
          label={t`Borders`}
        />
      </span>
    </>
  );
};

/** The alignment and wrapping; merging; freezing. */
const Layout = ({
  sheet,
  format,
}: {
  sheet: SheetControls;
  format: SheetFormat;
}) => {
  const { t } = useLingui();
  return (
    <>
      <span {...stylex.props(editorStyles.ribbonGroup)}>
        <Mark
          icon={TextAlignStartIcon}
          label={t`Align left`}
          onPress={() => {
            sheet.align("left");
          }}
          pressed={format.align === "left"}
        />
        <Mark
          icon={TextAlignCenterIcon}
          label={t`Align centre`}
          onPress={() => {
            sheet.align("center");
          }}
          pressed={format.align === "center"}
        />
        <Mark
          icon={TextAlignEndIcon}
          label={t`Align right`}
          onPress={() => {
            sheet.align("right");
          }}
          pressed={format.align === "right"}
        />
        <Mark
          icon={WrapIcon}
          label={t`Wrap text`}
          onPress={() => {
            sheet.toggleWrap();
          }}
          pressed={format.wrap}
        />
      </span>
      <Divider />
      <span {...stylex.props(editorStyles.ribbonGroup)}>
        <Mark
          icon={MergeIcon}
          label={t`Merge cells`}
          onPress={() => {
            sheet.toggleMerge();
          }}
          pressed={format.merged}
        />
        <RibbonMenu
          choices={[
            {
              label: t`Freeze the top row`,
              onSelect: () => {
                sheet.freeze("topRow");
              },
            },
            {
              label: t`Freeze the first column`,
              onSelect: () => {
                sheet.freeze("firstColumn");
              },
            },
            {
              label: t`Freeze up to the selection`,
              onSelect: () => {
                sheet.freeze("selection");
              },
            },
            ...(format.frozen
              ? [
                  {
                    label: t`Unfreeze`,
                    onSelect: () => {
                      sheet.freeze("none");
                    },
                  },
                ]
              : []),
          ]}
          icon={FreezeIcon}
          label={t`Freeze`}
        />
      </span>
    </>
  );
};

/** The spreadsheet's ribbon (see the file's head): its row, its controls once the grid is drawn. */
export const SheetRibbon = ({
  handle,
  status,
}: {
  /** How the page acts on its viewer. */
  handle: ViewerHandle;
  /** Whether it is saved, in a few quiet words ("Saved", "Saving…"). */
  status?: ReactNode;
}) => {
  const { t } = useLingui();
  const sheet = useSyncExternalStore(
    handle.subscribe,
    () => handle.actions.sheet
  );
  const format = useSyncExternalStore(
    handle.subscribe,
    () => handle.format,
    () => handle.format
  );
  return (
    <div
      aria-label={t`Formatting`}
      data-slot="sheet-ribbon"
      onMouseDown={keepSelection}
      role="toolbar"
      tabIndex={-1}
      {...stylex.props(editorStyles.ribbon)}
    >
      {sheet === undefined ? null : (
        <>
          <HistoryAndNumbers sheet={sheet} />
          <Divider />
          <Looks format={format} sheet={sheet} />
          <Divider />
          <Layout format={format} sheet={sheet} />
        </>
      )}
      <span {...stylex.props(editorStyles.ribbonGroup, editorStyles.ribbonEnd)}>
        {status}
      </span>
    </div>
  );
};
