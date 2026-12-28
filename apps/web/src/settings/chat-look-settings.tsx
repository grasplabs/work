import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@grasp-os/ui/components/prompt-input";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { BackdropWash } from "../chat/backdrop/backdrop.tsx";
import {
  chooseComposerLight,
  composerLights,
  useComposerLight,
} from "../chat/composer/composer-light.ts";
import type { ComposerLight } from "../chat/composer/composer-light.ts";
import { useOwnBackdrop } from "../chat/own-backdrop.ts";
import { BackdropChoices } from "./backdrop-settings.tsx";
import { ColourDots } from "./colour-dots.tsx";
import { SettingsGroup } from "./section.tsx";

// Settings › Appearance: how Chat looks for this person. One small live
// picture of it, the box at work on the background they chose, then the
// backgrounds (backdrop-settings.tsx). The colour of the box's working light
// (chat/composer/composer-light.ts) is three dots in the picture's corner, over
// the background. Each choice shows as it is pressed, and
// is kept as it is made.

const styles = stylex.create({
  // The picture and the backgrounds under it.
  top: {
    display: "grid",
    gap: space["3"],
    padding: space["3"],
  },
  look: { position: "relative" },
  // The working light's dots, in the picture's corner over its background,
  // on the card's own ground so each colour reads on any of them.
  lights: {
    position: "absolute",
    top: space["2"],
    insetInlineEnd: space["2"],
    padding: `calc(${space["1"]} / 2)`,
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: size.borderStrong,
  },
  stage: {
    position: "relative",
    isolation: "isolate",
    display: "grid",
    alignItems: "center",
    justifyItems: "center",
    boxSizing: "border-box",
    height: "9.5rem",
    margin: 0,
    paddingInline: space["6"],
    overflow: "hidden",
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: colors.background,
  },
  // Only to look at, never to type in.
  box: {
    width: "100%",
    maxWidth: "28rem",
    pointerEvents: "none",
  },
});

// Each light as the box draws it: Grasp's own three greens, or the one colour.
const lights = stylex.create({
  default: {
    backgroundImage: `linear-gradient(135deg, ${colors.brandLime}, ${colors.brandMint} 50%, ${colors.brandSea})`,
  },
  mint: { backgroundColor: colors.mint },
  lavender: { backgroundColor: colors.lavender },
});

const noStop = () => {
  // Only to look at.
};

/** How the person's Chat looks: one live picture, its background, and its working light. */
export const ChatLookSettings = ({ userId }: { userId: string }) => {
  const { t } = useLingui();
  const backdrop = useOwnBackdrop();
  const light = useComposerLight(userId);
  const names: Record<ComposerLight, string> = {
    default: t`Grasp's working light`,
    mint: t`Mint working light`,
    lavender: t`Lavender working light`,
  };
  return (
    <SettingsGroup flush title={t`Chat`}>
      <div {...stylex.props(styles.top)}>
        <div {...stylex.props(styles.look)}>
          <figure
            aria-label={t`Preview of your chat`}
            data-backdrop={backdrop}
            data-slot="chat-look-preview"
            {...stylex.props(styles.stage)}
          >
            <BackdropWash backdrop={backdrop} />
            <div aria-hidden="true" inert {...stylex.props(styles.box)}>
              <PromptInput
                accent={light}
                aria-label={t`Chat box`}
                compact
                status="streaming"
              >
                <PromptInputBody>
                  <PromptInputTextarea
                    aria-label={t`Chat box`}
                    placeholder={t`Ask Grasp`}
                  />
                </PromptInputBody>
                <PromptInputFooter>
                  <PromptInputTools align="end">
                    <PromptInputSubmit onStop={noStop} />
                  </PromptInputTools>
                </PromptInputFooter>
              </PromptInput>
            </div>
          </figure>
          <div {...stylex.props(styles.lights)}>
            <ColourDots
              aria-label={t`Working light`}
              chosen={light}
              dots={composerLights.map((each) => ({
                value: each,
                name: names[each],
                fill: lights[each],
              }))}
              onChoose={(chosen) => {
                chooseComposerLight(userId, chosen);
              }}
            />
          </div>
        </div>
        <BackdropChoices chosen={backdrop} />
      </div>
    </SettingsGroup>
  );
};
