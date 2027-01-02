import { featuredModels } from "@grasp-os/shared/ai-providers";
import type {
  AiProviderAdded,
  AiProviderTest,
  AiProvidersListing,
  OrganizationProviderId,
} from "@grasp-os/shared/ai-providers";
import { errorCodeOf } from "@grasp-os/shared/errors";
import { stephen } from "@grasp-os/souls/design";
import { ConnectApiKey } from "@grasp-os/ui/blocks/connect-api-key-01/connect-api-key-01";
import type { ConnectApiKeyProvider } from "@grasp-os/ui/blocks/connect-api-key-01/connect-api-key-01";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@grasp-os/ui/components/radio-group";
import { Icon, KeyIcon } from "@grasp-os/ui/lib/icons";
import { duration, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { failureMessage } from "../chat/thread/failure.ts";
import { aiProviderLogos } from "../connections/brands.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { TopError } from "../frame/top-error.tsx";
import { submitOnPaste } from "../settings/paste-key.tsx";
import { PlainHead } from "../souls/plain-head.tsx";
import { pane } from "./pane.ts";
import type { AiReadiness } from "./setup.ts";

// The AI step's one question: our own system (Grasp's AI, on Grasp's key,
// where this deployment offers it) or a key of the organization's own.
// Two tiles, ours first and chosen, so an admin with no key and no idea
// what one is just presses Continue (Ruben: "so they are not getting
// stuck"). Choosing their own key opens Damsko's Connect API key block
// under the tiles, which tests the key on Connect and says a refusal
// under it in the provider's words. The model is the provider's first
// featured one: choosing another is for Settings › AI providers.

const styles = stylex.create({
  // Takes no box of its own: it only hears a paste.
  contents: { display: "contents" },
  stack: { display: "grid", width: "100%" },
  // The key's providers open under the tiles by their height while they fade in, and close the
  // same way back: the page moves with them, never jumps. Still, with reduced motion.
  reveal: {
    display: "grid",
    gridTemplateRows: "0fr",
    opacity: 0,
    transitionProperty: {
      default: "grid-template-rows, opacity",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.easeInOut,
  },
  shown: { gridTemplateRows: "1fr", opacity: 1 },
  // Hidden while it opens or closes; open, its fields' focus rings may stand past its edge.
  inner: {
    minHeight: 0,
    overflow: "hidden",
  },
  // The room above it is inside what closes, so none is left when it has.
  room: { paddingTop: space[4] },
  innerShown: { overflow: "clip", overflowClipMargin: space[2] },
  // The whole tile is its radio's label: a press anywhere on it chooses it.
  way: { cursor: "pointer", touchAction: "manipulation" },
  // The whole row, which holds the radio too: the row's own columns and its room above and below
  // are for a radio beside its words.
  whole: { gridColumn: "1 / -1", marginBlock: "-12px" },
  // His own small head says it is his.
  his: { width: "28px", height: "28px" },
  // The radio itself is the tile's ring to see, and stays what the keyboard and a screen reader meet.
  radio: { marginInlineStart: "auto" },
});

/** The model to start on: the provider's first featured one it offers. */
const firstModel = (
  offered: AiProvidersListing["offered"][number]
): string | undefined =>
  featuredModels[offered.provider].find((model) =>
    offered.models.some((each) => each.model === model)
  );

/** An endpoint of the organization's own names its model, which the block does not ask for. */
const keyed = (provider: OrganizationProviderId) =>
  provider !== "openai-compatible";

/** Where it runs, from the provider's own words ("Mistral AI, European Union (France)"). */
const regionOf = (whereItRuns: string): string | undefined => {
  const [, region] = whereItRuns.split(", ");
  return region;
};

/**
 * Core checks the key and keeps it in one call. The setup then asks it one
 * tiny question before anything runs on it: a key without credit passes the
 * check. A model that answers is the one chosen here, as the admin picked
 * this provider to think with. Where none answers, a key this save created
 * is taken back: kept, it would let them through setup after a reload. A
 * key that was there before is never removed.
 */
const useConnect = (listing: AiProvidersListing | undefined) => {
  const { t } = useLingui();
  const { run } = useCoreAction();
  return async ({
    provider: id,
    key,
  }: {
    provider: string;
    key: string;
  }): Promise<void> => {
    const offered = listing?.offered.find((each) => each.provider === id);
    if (offered === undefined || !keyed(offered.provider)) {
      throw new Error(t`Choose a provider.`);
    }
    const { provider, label } = offered;
    let failure: string | undefined;
    // The key is in, only its model isn't: saved again, it sets one.
    let unfinished = false;
    let takenBack = false;
    const tested = await run(
      async (session): Promise<AiProviderTest> => {
        let added: AiProviderAdded;
        try {
          added = await session.aiProviders.add({ provider, key });
        } catch (error) {
          unfinished = errorCodeOf(error) === "ai_provider.model_setup_failed";
          throw error;
        }
        const model = added.addedModel?.model ?? firstModel(offered);
        const takeBack = async (): Promise<void> => {
          // Equal times: this save created the key, so none was there before.
          if (added.addedAt !== added.updatedAt) {
            return;
          }
          try {
            await session.aiProviders.remove(added.id, added.revision);
            takenBack = true;
          } catch {
            // Still saved, and said to be.
          }
        };
        let answer: AiProviderTest;
        try {
          answer = await session.aiProviders.test(added.id, model);
        } catch (error) {
          await takeBack();
          throw error;
        }
        if (!answer.ok) {
          await takeBack();
          return answer;
        }
        // Core chose it already where nothing was chosen.
        const current = listing?.choice?.defaultModel;
        if (
          added.addedModel === null &&
          model !== undefined &&
          current?.startsWith(`${provider}/`) !== true
        ) {
          await session.aiProviders.setModels({
            defaultModel: model,
            fallbacks: listing?.choice?.fallbacks ?? [],
          });
        }
        if (listing?.source === "grasp") {
          await session.aiProviders.setSource("own");
        }
        return answer;
      },
      (reason) => {
        failure = reason;
      }
    );
    if (tested === undefined) {
      throw new Error(
        unfinished
          ? t`The key was saved, but no model was set. Paste it again to finish.`
          : (failure ?? t`That didn’t go through. Try again.`)
      );
    }
    if (!tested.ok) {
      const reason =
        tested.code === "model.provider_key_failed"
          ? t`${label} refused that key. Check it in your provider’s console and paste it again.`
          : failureMessage(tested.code);
      throw new Error(
        takenBack
          ? t`That key can’t answer yet, so it wasn’t kept. ${reason}`
          : t`The key was saved, but it can’t answer yet. ${reason}`
      );
    }
  };
};

/** The id of the key's form, which the step's Continue sends. */
export const aiKeyForm = "ai-key";

/** The step's two ways: our own system (Grasp's AI, on Grasp's key) or a key of their own. */
export type AiWay = "grasp" | "own";

/** The way to show chosen first: the one in use once a model answers, else ours where it's offered. */
export const firstWay = (ai: AiReadiness | null): AiWay => {
  if (ai === null) {
    return "own";
  }
  if (ai.ready) {
    return ai.listing.source;
  }
  return ai.listing.grasp.available ? "grasp" : "own";
};

/**
 * Our own system chosen in core: admin-only, audited, and refused where
 * this deployment has no key of Grasp's for it (core's
 * models/ai-providers.ts setSource).
 * True once it's set and the page has read it again.
 */
export const useChooseGrasp = () => {
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  const choose = async (): Promise<boolean> => {
    if (busy) {
      return false;
    }
    const set = await run(async (session) => {
      await session.aiProviders.setSource("grasp");
      return true;
    });
    if (set !== true) {
      return false;
    }
    await router.invalidate({ sync: true });
    return true;
  };
  return { busy, failure, choose };
};

/** The key of their own that is in use now, by its provider: null while none is, or none answers. */
export const keyInUse = (
  ai: AiReadiness | null
): { provider: OrganizationProviderId; name: string; last: string } | null => {
  if (ai?.ready !== true || ai.listing.source !== "own") {
    return null;
  }
  const [own] = ai.listing.providers;
  return own === undefined
    ? null
    : {
        provider: own.provider,
        name:
          ai.listing.offered.find((each) => each.provider === own.provider)
            ?.label ?? own.provider,
        last: own.mask.replace("…", ""),
      };
};

/**
 * Which AI Grasp thinks with: our own system where this deployment offers
 * it, or a key of their own. The step's Continue takes our own; a key goes
 * in through the block, and `onReady` once a model answers.
 */
export const AiChoice = ({
  ai,
  way,
  onWay,
  onReady,
  onConnecting,
  replacing,
  onReplaced,
}: {
  ai: AiReadiness | null;
  way: AiWay;
  onWay: (way: AiWay) => void;
  onReady: () => void;
  /** While a key is tested: the step's Continue, which sent it, shows it. */
  onConnecting: (connecting: boolean) => void;
  /** The key in use is being replaced: the step's own button beside Continue asks for it. */
  replacing: boolean;
  onReplaced: () => void;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { run } = useCoreAction();
  const listing = ai?.listing;
  const connect = useConnect(listing);
  // A refused key is said in the bar at the top, as every error in the setup is.
  const [refusal, setRefusal] = useState<string | null>(null);
  if (listing === undefined || !listing.access.organization) {
    return null;
  }
  const providers: ConnectApiKeyProvider[] = listing.offered
    .filter((each) => keyed(each.provider))
    .map((each) => {
      const region = regionOf(each.whereItRuns);
      const logo = aiProviderLogos[each.provider];
      return {
        id: each.provider,
        name: each.label,
        ...(logo === undefined ? {} : { logo }),
        ...(region === undefined
          ? {}
          : { region: { icon: null, label: region } }),
      };
    });
  const own = listing.source === "own" ? listing.providers[0] : undefined;
  const connected = keyInUse(ai);
  const keyBlock = (
    <>
      <TopError>{refusal}</TopError>
      {/* On the page, no card: the step's own title and line already say what a card's would. A pasted key connects at once. */}
      <div onPaste={submitOnPaste} {...stylex.props(styles.contents)}>
        <ConnectApiKey
          aria-label={t`Your own key`}
          // Two and two: the four providers stand as a square, not three and one.
          columns={2}
          connected={connected}
          onReplaced={onReplaced}
          replacing={replacing}
          // Sent by the step's own Continue in the foot, not a Connect of the block's.
          formId={aiKeyForm}
          labels={{
            change: t({ context: "button", message: "Change" }),
            connect: t({ context: "setup", message: "Connect" }),
            connectName: (name) => t`Connect ${name}`,
            connected: t({ context: "setup", message: "Connected" }),
            connecting: t({ context: "setup", message: "Connecting…" }),
            disconnect: t`Disconnect`,
            disconnectTitle: (name) => t`Disconnect ${name}?`,
            disconnecting: t`Disconnecting`,
            keep: t`Keep it`,
            key: t`Key`,
            keyLine: (last, region) =>
              region === undefined
                ? t`API key …${last}`
                : t`API key …${last} · ${region}`,
            keyMissing: t`Paste the key.`,
            keyNote: t`Stored encrypted. Only the last four characters remain visible.`,
            notConnected: t({ context: "setup", message: "Not connected" }),
            notDisconnected: t`Couldn’t disconnect`,
            replaceKey: t`Replace key`,
          }}
          disconnectDetail={t`Grasp stops using it and its key is removed. You can choose another way right after.`}
          onConnect={async (choice) => {
            setRefusal(null);
            onConnecting(true);
            // The block says a refusal in the provider's words: thrown on, once Continue is free again.
            const failed = await connect(choice)
              .then(() => null)
              .catch((error: unknown) =>
                error instanceof Error ? error : new Error(String(error))
              );
            // Read again either way: a failure may leave the key saved.
            await router.invalidate({ sync: true });
            onConnecting(false);
            if (failed !== null) {
              throw failed;
            }
            onReady();
          }}
          // Removed, they choose again: another provider, or our own system above.
          onDisconnect={async () => {
            if (own === undefined) {
              return;
            }
            const removed = await run(async (session) => {
              await session.aiProviders.remove(own.provider);
              return true;
            });
            if (removed !== true) {
              throw new Error(t`Couldn’t disconnect`);
            }
            await router.invalidate({ sync: true });
          }}
          onRefused={setRefusal}
          providers={providers}
        />
      </div>
    </>
  );
  // Without ours on this deployment, a key is the one way: no choice to make.
  if (!listing.grasp.available) {
    return keyBlock;
  }
  const ways: {
    value: AiWay;
    label: string;
    description: string;
    mark: ReactNode;
  }[] = [
    {
      value: "grasp",
      label: t`Grasp AI`,
      description: t`We arrange it, and it works right away`,
      mark: (
        <span {...stylex.props(styles.his)}>
          <PlainHead colours={stephen.colours} />
        </span>
      ),
    },
    {
      value: "own",
      label: t`Your own key`,
      description: t`Through your company’s own account with an AI provider`,
      mark: <Icon icon={KeyIcon} />,
    },
  ];
  return (
    <div {...stylex.props(styles.stack)}>
      <RadioGroup
        aria-label={t`Which AI to use`}
        onValueChange={(value) => {
          if (value === "grasp" || value === "own") {
            onWay(value);
          }
        }}
        value={way}
      >
        <div {...stylex.props(pane.list)}>
          {ways.map(({ value, label, description, mark }) => (
            <Field key={value} orientation="horizontal">
              <FieldLabel style={styles.whole}>
                <span
                  {...stylex.props(
                    pane.tile,
                    styles.way,
                    way === value && pane.chosen
                  )}
                >
                  <span aria-hidden="true" {...stylex.props(pane.mark)}>
                    {mark}
                  </span>
                  <span {...stylex.props(pane.words)}>
                    <span>{label}</span>
                    <span {...stylex.props(pane.small)}>{description}</span>
                  </span>
                  <RadioGroupItem style={styles.radio} value={value} />
                </span>
              </FieldLabel>
            </Field>
          ))}
        </div>
      </RadioGroup>
      {/* Kept while closed, so it can close as it opened; out of reach of Tab and touch. */}
      <div
        {...stylex.props(styles.reveal, way === "own" && styles.shown)}
        inert={way !== "own"}
      >
        <div
          {...stylex.props(styles.inner, way === "own" && styles.innerShown)}
        >
          <div {...stylex.props(styles.room)}>{keyBlock}</div>
        </div>
      </div>
    </div>
  );
};
