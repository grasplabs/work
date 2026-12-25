import { canBuild } from "@grasp-os/shared/roles";
import { stephen } from "@grasp-os/souls/design";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouteContext } from "@tanstack/react-router";

import { chatColumn, Foot, Hello, openers, Standing } from "./chat-body.tsx";
import { tintOf } from "./chat-soul.ts";
import { Composer } from "./composer.tsx";
import { returningStarters } from "./home-starters.ts";
import { unavailableText } from "./models-unavailable.tsx";
import { chatPage, threadTop } from "./reading.stylex.ts";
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
  // Its first words clear of the bar.
  talk: {
    [threadTop.room]: {
      default: space["20"],
      [chatPage.wide]: `calc(${size.appShellBar} + ${space["4"]})`,
    },
  },
  box: { maxWidth: "none" },
});

export const StephenStart = () => {
  const { t, i18n } = useLingui();
  const { composer, modelsUnavailable, retry, start } = useNewChat("stephen");
  const { identity } = useRouteContext({ from: "/_shell" });
  const unavailable = unavailableText(modelsUnavailable);
  return (
    <div
      data-app-shell-self-clip=""
      {...stylex.props(styles.page, tintOf(stephen))}
    >
      <StephenBar />
      <section
        aria-label="Stephen"
        {...stylex.props(chatColumn.canvas, styles.talk)}
      >
        <Standing>
          <Hello soul={stephenThere} />
          <div {...stylex.props(openers.row)}>
            {returningStarters(canBuild(identity.role)).map((starter) =>
              starter.kind === "prompt" ? (
                <button
                  disabled={start.send === undefined}
                  key={starter.key}
                  onClick={() => {
                    start.send?.(i18n._(starter.prompt), starter.make);
                  }}
                  type="button"
                  {...stylex.props(openers.one, focusRing)}
                >
                  {i18n._(starter.title)}
                </button>
              ) : null
            )}
          </div>
        </Standing>
        <Foot>
          <Composer
            onRetry={retry}
            personalUnavailable={modelsUnavailable?.why === "personal"}
            placeholder={t`Message Stephen…`}
            style={styles.box}
            {...(unavailable === undefined ? {} : { unavailable })}
            {...composer}
          />
        </Foot>
      </section>
    </div>
  );
};
