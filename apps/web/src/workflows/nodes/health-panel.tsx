import {
  SidePanel,
  SidePanelContent,
} from "@grasp-os/ui/components/side-panel";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { StepHead } from "./step-head.tsx";

// The node studio (concept/workflow-nodes only): the Health panel every step
// shares, the agent step's layout that set the bar. A one-line head with the
// step's state, then four tabs: how it has gone, how it is set up, what the
// last run did there, and its settings. Each step fills the four.

const styles = stylex.create({
  view: { display: "contents" },
});

export const HealthPanel = ({
  mark,
  name,
  line,
  state,
  onClose,
  overview,
  setup,
  runs,
  settings,
}: {
  /** The step's mark: its app's logo, or its kind's icon on a tile. */
  mark: ReactNode;
  name: string;
  /** One line under the name ("Wait · two days"). */
  line: string;
  /** Its state, as a Badge. */
  state: ReactNode;
  onClose: () => void;
  overview: ReactNode;
  setup: ReactNode;
  runs: ReactNode;
  settings: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Tabs defaultValue="overview">
        <SidePanelContent>
          <StepHead
            line={line}
            mark={mark}
            name={name}
            onClose={onClose}
            state={state}
          />
          <TabsList aria-label={t`Step`} fullWidth>
            <TabsTrigger value="overview">{t`Overview`}</TabsTrigger>
            <TabsTrigger value="setup">{t`Setup`}</TabsTrigger>
            <TabsTrigger value="runs">{t`Runs`}</TabsTrigger>
            <TabsTrigger value="settings">{t`Settings`}</TabsTrigger>
          </TabsList>
          <TabsContent style={styles.view} value="overview">
            {overview}
          </TabsContent>
          <TabsContent style={styles.view} value="setup">
            {setup}
          </TabsContent>
          <TabsContent style={styles.view} value="runs">
            {runs}
          </TabsContent>
          <TabsContent style={styles.view} value="settings">
            {settings}
          </TabsContent>
        </SidePanelContent>
      </Tabs>
    </SidePanel>
  );
};
