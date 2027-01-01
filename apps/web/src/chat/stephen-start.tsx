import { stephen } from "@grasp-os/souls/design";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { chatColumn, Foot, Hello, Standing } from "./chat-body.tsx";
import { tintOf } from "./chat-soul.ts";
import { Composer } from "./composer/composer.tsx";
import { unavailableText } from "./composer/models-unavailable.tsx";
import { useBoxDraft } from "./composer/use-ask.ts";
import { OverLog } from "./over-log.tsx";
import { readingStyles } from "./reading.stylex.ts";
import { StephenBar } from "./stephen-bar.tsx";
import { useNewChat } from "./use-new-chat.ts";
import { stephenThere } from "./with-stephen.ts";

// Where a chat with Stephen begins, from his place among the Souls: he says
// hello as any Soul does in its chat, over the box to ask him in. What is
// asked opens a chat of its own (use-new-chat.ts).

const styles = stylex.create({
  // As a chat's own page (chat-page.tsx).
  page: {
    containerName: "chat-page",
    containerType: "inline-size",
    position: "relative",
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    overflow: "clip",
  },
  box: { maxWidth: "none" },
});

export const StephenStart = () => {
  const { t } = useLingui();
  const { composer, modelsUnavailable, retry } = useNewChat("stephen");
  const draft = useBoxDraft(composer);
  const unavailable = unavailableText(modelsUnavailable);
  return (
    <div
      data-app-shell-self-clip=""
      {...stylex.props(styles.page, tintOf(stephen))}
    >
      <StephenBar />
      <section
        aria-label="Stephen"
        {...stylex.props(chatColumn.canvas, readingStyles.underPill)}
      >
        <OverLog
          foot={
            <Foot>
              <Composer
                onRetry={retry}
                personalUnavailable={modelsUnavailable?.why === "personal"}
                placeholder={t`Message Stephen…`}
                style={styles.box}
                {...(unavailable === undefined ? {} : { unavailable })}
                {...draft}
              />
            </Foot>
          }
        >
          <Standing>
            <Hello soul={stephenThere} />
          </Standing>
        </OverLog>
      </section>
    </div>
  );
};
