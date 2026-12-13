import { ItemContent } from "@grasp-os/ui/components/item";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { colors, font } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

const lineStyles = stylex.create({
  content: { flexBasis: 0 },
  line: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  detail: { color: colors.mutedForeground },
});

/** A row's full wording is available on focus as well as hover. */
export const AgentLine = ({
  children,
  detail,
  muted = false,
}: {
  children: ReactNode;
  detail?: ReactNode;
  muted?: boolean;
}) => {
  const words = (
    <>
      {children}
      {detail === undefined ? null : (
        <span {...stylex.props(lineStyles.detail)}> · {detail}</span>
      )}
    </>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild tabIndex={0}>
        <span
          {...stylex.props(
            lineStyles.line,
            muted && lineStyles.detail,
            focusRingText
          )}
        >
          {words}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {children}
        {detail === undefined ? null : <> · {detail}</>}
      </TooltipContent>
    </Tooltip>
  );
};

/** Give the controls their space before shortening the words. */
export const AgentItemLine = ({
  children,
  detail,
}: {
  children: ReactNode;
  detail: ReactNode;
}) => (
  <ItemContent style={lineStyles.content}>
    <AgentLine detail={detail}>{children}</AgentLine>
  </ItemContent>
);
