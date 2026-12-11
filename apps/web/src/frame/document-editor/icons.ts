import type { IconData } from "@grasp-os/ui/lib/icons";

// The drawings the document editor's bars need that Damsko's `lib/icons`
// lacks: Hugeicons' free strikethrough, highlighter, numbered list and
// block quote (MIT, @hugeicons/core-free-icons 4.4.0), the set Damsko
// draws its icons from, written out here as the web app doesn't depend on
// the set itself (as inbox/icons.ts). Each goes once Damsko has it.

const line = {
  stroke: "currentColor",
  strokeLinecap: "round",
  strokeLinejoin: "round",
  strokeWidth: "1.5",
} as const;

/** Strikethrough: Hugeicons' `TextStrikethroughIcon`. */
export const StrikethroughIcon: IconData = [
  ["path", { d: "M4 12H20", ...line, key: "0" }],
  [
    "path",
    {
      d: "M17.5 7.66667C17.5 5.08934 15.0376 3 12 3C8.96243 3 6.5 5.08934 6.5 7.66667C6.5 8.15279 6.55336 8.59783 6.6668 9M6 16.3333C6 18.9107 8.68629 21 12 21C15.3137 21 18 19.6667 18 16.3333C18 13.9404 16.9693 12.5782 14.9079 12",
      ...line,
      key: "1",
    },
  ],
];

/** Highlight: Hugeicons' `HighlighterIcon`. */
export const HighlighterIcon: IconData = [
  [
    "path",
    {
      d: "M6.6777 16.2071L8.79289 18.3223M6.6777 16.2071L2.5 20.5H6.5L8.79289 18.3223M6.6777 16.2071C6.28717 15.8166 6.29534 15.1872 6.63537 14.752C7.42742 13.7383 7.71531 12.8216 7.79924 12.1382C7.89158 11.3863 8.07366 10.5734 8.60933 10.0377L9.50122 9.14828M8.79289 18.3223C9.18342 18.7128 9.81278 18.7047 10.248 18.3646C11.2617 17.5726 12.1784 17.2847 12.8618 17.2008C13.6137 17.1084 14.4266 16.9263 14.9623 16.3907L15.8517 15.4988M15.8517 15.4988L9.50122 9.14828M15.8517 15.4988C16.2422 15.8893 16.8754 15.8893 17.2659 15.4988L21.5 11.2647M9.50122 9.14828C9.1107 8.75776 9.1107 8.12459 9.50122 7.73407L13.7353 3.5",
      ...line,
      key: "0",
    },
  ],
];

/** A numbered list: Hugeicons' `LeftToRightListNumberIcon`. */
export const NumberedListIcon: IconData = [
  ["path", { d: "M11 6L21 6", ...line, key: "0" }],
  ["path", { d: "M11 12L21 12", ...line, key: "1" }],
  ["path", { d: "M11 18L21 18", ...line, key: "2" }],
  [
    "path",
    {
      d: "M3 15H4.5C4.77879 15 4.91819 15 5.03411 15.0231C5.51014 15.1177 5.88225 15.4899 5.97694 15.9659C6 16.0818 6 16.2212 6 16.5C6 16.7788 6 16.9182 5.97694 17.0341C5.88225 17.5101 5.51014 17.8823 5.03411 17.9769C4.91819 18 4.77879 18 4.5 18C4.22121 18 4.08181 18 3.96589 18.0231C3.48986 18.1177 3.11775 18.4899 3.02306 18.9659C3 19.0818 3 19.2212 3 19.5V20.4C3 20.6828 3 20.8243 3.08787 20.9121C3.17574 21 3.31716 21 3.6 21H6",
      ...line,
      key: "3",
    },
  ],
  [
    "path",
    {
      d: "M3 3H4.2C4.36569 3 4.5 3.13431 4.5 3.3V9M4.5 9H3M4.5 9H6",
      ...line,
      key: "4",
    },
  ],
];

/** A quote: Hugeicons' `LeftToRightBlockQuoteIcon`. */
export const QuoteIcon: IconData = [
  ["path", { d: "M9 6L17 6", ...line, key: "0" }],
  ["path", { d: "M9 12L19 12", ...line, key: "1" }],
  ["path", { d: "M9 18L17 18", ...line, key: "2" }],
  ["path", { d: "M5 3L5 21", ...line, key: "3" }],
];
