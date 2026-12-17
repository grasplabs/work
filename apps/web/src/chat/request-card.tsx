import {
  Collapsible,
  CollapsibleContent,
} from "@grasp-os/ui/components/collapsible";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { DraftHead } from "./call-head.tsx";
import { CardShell } from "./chat-card.tsx";

const styles = stylex.create({
  body: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
    padding: space["4"],
    containerType: "inline-size",
  },
});

export const RequestCard = ({
  label,
  mark,
  lead,
  rest,
  warning = false,
  defaultOpen = false,
  children,
}: {
  label: string;
  mark: ReactNode;
  lead: string;
  rest?: string | undefined;
  warning?: boolean;
  defaultOpen?: boolean;
  children: ReactNode;
}) => {
  const [open, setOpen] = useState(warning || defaultOpen);
  return (
    <CardShell draft label={label}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <DraftHead
          open={open}
          mark={mark}
          lead={lead}
          rest={rest}
          warning={warning}
        />
        <CollapsibleContent>
          <div {...stylex.props(styles.body)}>{children}</div>
        </CollapsibleContent>
      </Collapsible>
    </CardShell>
  );
};

/** Distinguish requests for the same account or App in a list of controls. */
export const useRequestNames = () => {
  const { t } = useLingui();
  return <T,>(requests: readonly T[], nameOf: (request: T) => string) => {
    const total = requests.length;
    return requests.map((request, index) => {
      const what = nameOf(request);
      const place = index + 1;
      const name = requests.some(
        (other) => other !== request && nameOf(other) === what
      )
        ? t`${what}, ${place} of ${total}`
        : what;
      return { request, name };
    });
  };
};
