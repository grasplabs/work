import type { AiProviderListed } from "@grasp-os/shared/ai-providers";
import { errorCodeOf } from "@grasp-os/shared/errors";
import type { PersonalAiApi } from "@grasp-os/shared/personal-ai";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { changeThenRefresh } from "../core/change-then-refresh.ts";
import { changeFailureText } from "../core/core-dropped-error.ts";
import type { Session } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { useCore } from "../core/use-core.ts";
import { submitProviderAdd } from "./ai-provider-list.tsx";
import type {
  ConnectProviderFn,
  ProviderRowActions,
  SavedKeyOutcome,
} from "./ai-provider-list.tsx";

/** What keys are kept through: the organization's, or the person's own. */
type ProviderKeysApi = Pick<
  PersonalAiApi,
  "add" | "update" | "test" | "remove"
> & {
  list: () => Promise<{ providers: AiProviderListed[] }>;
};

type Change = (session: Session) => Promise<unknown>;

/**
 * Changes to the AI provider keys `keysOf` names, each with the page read
 * again after it: what Settings › AI providers and Settings › My AI share.
 */
export const useProviderKeys = ({
  keysOf,
  keptWords,
  answers = true,
}: {
  keysOf: (session: Session) => ProviderKeysApi;
  /** Why the key named `label` wasn't deleted: it was saved again since the page read it. */
  keptWords: (label: string) => string;
  /** Whether these keys answer now: the model a new one adds is said only then. */
  answers?: boolean;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const core = useCore();
  const { busy, failure, run } = useCoreAction();
  const [notice, setNotice] = useState<string>();

  const changeOn = async (session: Session, action: Change): Promise<void> => {
    await changeThenRefresh(
      async () => {
        await action(session);
      },
      async () => {
        await router.invalidate({ sync: true });
      }
    );
  };

  /** Makes a change of the page's own; whether it went through, `failure` why not. */
  const change = async (action: Change): Promise<boolean> => {
    setNotice(undefined);
    const done = await run(async (session) => {
      await changeOn(session, action);
      return true;
    });
    return done === true;
  };

  /** Makes a change whose dialog says why it failed. */
  const changeOrThrow = async (action: Change): Promise<void> => {
    setNotice(undefined);
    await core.withSession(async (session) => {
      await changeOn(session, action);
    });
  };

  const connect: ConnectProviderFn = async (input) => {
    const set: SavedKeyOutcome = { model: null, caveat: false };
    await changeOrThrow(async (session) => {
      try {
        const added = await submitProviderAdd(
          async (request) => await keysOf(session).add(request),
          input
        );
        set.model = answers ? (added.addedModel?.name ?? null) : null;
        if (!added.checked) {
          set.caveat = true;
          setNotice(t`The key was saved without a check.`);
        }
      } catch (error) {
        if (errorCodeOf(error) !== "ai_provider.model_setup_failed") {
          throw error;
        }
        set.caveat = true;
        setNotice(changeFailureText(error));
      }
    });
    return set;
  };

  /** What the row of `provider` does. */
  const actionsOf = (provider: AiProviderListed): ProviderRowActions => ({
    onDelete: async () => {
      await changeOrThrow(async (session) => {
        const keys = keysOf(session);
        await keys.remove(provider.id, provider.revision);
        const now = await keys.list();
        if (now.providers.some((each) => each.id === provider.id)) {
          throw new Error(keptWords(provider.label));
        }
      });
    },
    onReplace: async (key, label, outputLimit) =>
      await connect({
        provider: provider.provider,
        id: provider.id,
        revision: provider.revision,
        label,
        key,
        baseUrl: provider.baseUrl ?? "",
        outputLimit,
      }),
    onTest: async (model) => {
      const outcome = await core.withSession(
        async (session) => await keysOf(session).test(provider.id, model)
      );
      // Core keeps how the key stands: its row says so once read again.
      void router.invalidate();
      return outcome;
    },
    onUpdate: async (update) => {
      await changeOrThrow(async (session) => {
        await keysOf(session).update(update);
      });
    },
  });

  return {
    busy,
    failure,
    notice,
    change,
    changeOrThrow,
    connect,
    actionsOf,
  };
};
