import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { BudgetSection } from "./basis-budget.tsx";
import { CardsSection, RepliesSection } from "./basis-clean.tsx";
import { ClearSection } from "./basis-clear.tsx";
import { basisDayFor } from "./basis-data.ts";
import { DoneSection, MainActionSection } from "./basis-done.tsx";
import { FlowsSection } from "./basis-flows.tsx";
import { HoversSection } from "./basis-hovers.tsx";
import { PeeksSection } from "./basis-peeks.tsx";
import { PillsSection } from "./basis-pills.tsx";
import { RowsSection } from "./basis-rows.tsx";
import { StacksSection } from "./basis-stacks.tsx";
import { DraftsSection } from "./draft-parity.tsx";
import { labDayFor } from "./lab-day.ts";
import { toolDayFor } from "./tools-day.ts";

// The Basis board (`/inbox?v=basis`): the foundation under the clean
// card, tried many ways before it goes everywhere. Stacked sources, hover
// cards that show what a source holds, pills round two, every row
// measured, and how many pills a card may carry. Each section is found by
// its id (`#basis-stacks`, `#basis-hovers`, `#basis-source-hovers`, `#basis-pills`, `#basis-rows`,
// `#basis-budget`, `#basis-drafts`, `#basis-replies`, `#basis-cards`, `#basis-flows`, `#basis-done`, `#basis-clear`, `#basis-main`). A temporary page, as the Directions board.

const styles = stylex.create({
  board: { display: "flex", flexDirection: "column", gap: space["16"] },
});

/** The Basis board. */
export const BasisBoard = () => {
  const { i18n } = useLingui();
  const day = basisDayFor(i18n.locale);
  const lab = labDayFor(i18n.locale);
  return (
    <div {...stylex.props(styles.board)}>
      <StacksSection day={day} />
      <PeeksSection day={lab} />
      <HoversSection day={day} meeting={lab.meeting} />
      <PillsSection day={day} />
      <RowsSection day={lab} />
      <BudgetSection day={lab} />
      <DraftsSection />
      <RepliesSection day={lab} />
      <CardsSection day={lab} tools={toolDayFor(i18n.locale)} />
      <FlowsSection day={lab} tools={toolDayFor(i18n.locale)} />
      <DoneSection />
      <ClearSection />
      <MainActionSection day={lab} tools={toolDayFor(i18n.locale)} />
    </div>
  );
};
