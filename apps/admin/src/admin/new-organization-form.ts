/**
 * The state of the New organization form, kept apart from how it is
 * drawn so the concept's directions (src/routes/new-organization-concept.tsx)
 * share one set of rules with the page: the web address made from the
 * name, how its people sign in found from its first domain, its first
 * admin filled from that domain, and what creating it sends.
 */
import type { FlowPreset } from "@grasp-os/shared/onboarding-flow";
import { rootRouteId, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import type { OrganizationHosting } from "../hosting/organization.ts";
import { clientIdProblem } from "../provision/client-id.ts";
import {
  checkClientIdFn,
  detectSignInFn,
  startClient,
} from "../provision/functions.ts";
import type { DetectedSignIn } from "../provision/sign-in-detect.ts";
import { useProvisionAction } from "../provision/use-action.ts";
import { InvalidFieldError } from "../use-action.ts";
import { domainOfEmail, slugOf } from "./new-organization.ts";

const lookupPauseMs = 400;

export type SignInChoice =
  | { by: "detected"; found: DetectedSignIn }
  | { by: "hand"; provider: "google" | "microsoft"; value: string };

export type SignInLookup = DetectedSignIn | { provider: null; failed: true };

const lookupFailed: SignInLookup = { provider: null, failed: true };

export const providerWords = {
  google: "Google Workspace",
  microsoft: "Microsoft 365",
} as const;

export const onboardingWords: Record<
  FlowPreset,
  { name: string; about: string }
> = {
  full: {
    name: "Full",
    about: "Every step, the interviews, and Grasp’s own steps before them.",
  },
  short: {
    name: "Short",
    about: "Who’s who, the team leads and the interviews.",
  },
  setup: {
    name: "Setup only",
    about: "Its admin sets Grasp up; nobody is interviewed.",
  },
  none: {
    name: "No onboarding",
    about: "Everyone signs in straight to the platform.",
  },
};

const usePausedLookup = <T>(
  key: string,
  enabled: boolean,
  lookup: (key: string) => Promise<T>,
  failed: T
): T | undefined => {
  const [found, setFound] = useState<{ key: string; value: T } | null>(null);
  useEffect(() => {
    let current = true;
    const ask = async () => {
      let value = failed;
      try {
        value = await lookup(key);
      } catch {
        // Answered all the same, as failed.
      }
      if (current) {
        setFound({ key, value });
      }
    };
    const timer = enabled
      ? setTimeout(() => {
          void ask();
        }, lookupPauseMs)
      : undefined;
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key, enabled, lookup, failed]);
  return found?.key === key ? found.value : undefined;
};

const addressTaken = async (clientId: string): Promise<string | null> => {
  const { problem } = await checkClientIdFn({ data: { clientId } });
  return problem;
};

const signInFound = async (key: string): Promise<SignInLookup> =>
  await detectSignInFn({ data: { domain: key.slice(key.indexOf(" ") + 1) } });

const signInOf = (
  domains: readonly string[],
  admin: string,
  detected: SignInLookup | null,
  choice: SignInChoice | null
) => {
  const base = { domains: [...domains], admins: [admin.trim().toLowerCase()] };
  if (choice?.by === "hand") {
    if (choice.value.trim() === "") {
      throw new InvalidFieldError(
        choice.provider === "google"
          ? "Give its Google Workspace primary domain."
          : "Give its Microsoft Entra tenant id."
      );
    }
    return choice.provider === "google"
      ? { ...base, googleHostedDomain: choice.value.trim().toLowerCase() }
      : { ...base, entraTenantId: choice.value.trim().toLowerCase() };
  }
  if (detected?.provider === "google") {
    return { ...base, googleHostedDomain: detected.googleHostedDomain };
  }
  if (detected?.provider === "microsoft") {
    return { ...base, entraTenantId: detected.entraTenantId };
  }
  throw new InvalidFieldError("Choose how its people sign in.");
};

/** How its people sign in, as the page says it: found, being found, or to be chosen. */
export type SignInState =
  | { kind: "none" }
  | { kind: "finding" }
  | { kind: "found"; provider: "google" | "microsoft" }
  | {
      kind: "choose";
      provider: "google" | "microsoft";
      value: string;
      failed: boolean;
    };

/** Everything the form holds and does, for any drawing of it. */
export const useNewOrganizationForm = () => {
  const router = useRouter();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [address, setAddress] = useState<string | null>(null);
  const [domains, setDomains] = useState<string[]>([""]);
  const [admin, setAdmin] = useState<string | null>(null);
  const [hosting, setHosting] = useState<OrganizationHosting>({
    hosting: "grasp_cloud",
    jurisdiction: "eu",
  });
  const [choice, setChoice] = useState<SignInChoice | null>(null);
  const [onboarding, setOnboarding] = useState<FlowPreset>("full");
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const clientId = address ?? slugOf(name);
  const firstDomain = (domains[0] ?? "").trim().toLowerCase();
  const adminEmail = admin ?? (firstDomain === "" ? "" : `@${firstDomain}`);
  const local = clientId === "" ? null : clientIdProblem(clientId);
  const taken = usePausedLookup(
    clientId,
    clientId !== "" && local === null,
    addressTaken,
    null
  );
  const addressProblem = local ?? taken ?? null;
  const detected =
    usePausedLookup(
      `${lookupAttempt} ${firstDomain}`,
      firstDomain.includes("."),
      signInFound,
      lookupFailed
    ) ?? null;
  const { busy, failure, run } = useProvisionAction();

  let signIn: SignInState = { kind: "none" };
  if (choice?.by === "hand") {
    signIn = {
      kind: "choose",
      provider: choice.provider,
      value: choice.value,
      failed: detected !== null && "failed" in detected,
    };
  } else if (firstDomain === "") {
    signIn = { kind: "none" };
  } else if (detected === null) {
    signIn = { kind: "finding" };
  } else if (detected.provider === null) {
    signIn = {
      kind: "choose",
      provider: "google",
      value: "",
      failed: "failed" in detected,
    };
  } else {
    signIn = { kind: "found", provider: detected.provider };
  }

  const create = () => {
    void run(async () => {
      const problem = clientIdProblem(clientId);
      if (problem !== null) {
        throw new InvalidFieldError(problem);
      }
      const typed = domains
        .map((domain) => domain.trim().toLowerCase())
        .filter((domain) => domain !== "");
      if (!typed.includes(domainOfEmail(adminEmail))) {
        throw new InvalidFieldError(
          "Its first admin's email must be at one of its email domains."
        );
      }
      const result = await startClient({
        data: {
          clientId,
          name: name.trim(),
          ...hosting,
          ...(hosting.hosting === "grasp_cloud" ? { onboarding } : {}),
          signIn: signInOf(typed, adminEmail, detected, choice),
        },
      });
      if (result.clientId !== null) {
        await router.invalidate({
          filter: (match) => match.routeId === rootRouteId,
          sync: true,
        });
        await navigate({
          to: "/organizations/$clientId/setup",
          params: { clientId: result.clientId },
        });
      }
      return result;
    });
  };

  return {
    name,
    setName,
    clientId,
    setAddress: (next: string) => {
      setAddress(next.toLowerCase());
    },
    addressProblem,
    domains,
    setDomain: (at: number, next: string) => {
      setDomains(domains.map((each, place) => (place === at ? next : each)));
      if (at === 0) {
        setChoice(null);
      }
    },
    addDomain: () => {
      setDomains([...domains, ""]);
    },
    firstDomain,
    adminEmail,
    setAdmin,
    hosting,
    setHosting,
    onboarding,
    setOnboarding,
    signIn,
    /** Choose the sign-in by hand: the other provider than the one shown, or `provider`. */
    chooseSignIn: (provider: "google" | "microsoft", value = "") => {
      setChoice({ by: "hand", provider, value });
    },
    retrySignIn: () => {
      setChoice(null);
      setLookupAttempt((attempt) => attempt + 1);
    },
    busy,
    failure,
    create,
  };
};

export type NewOrganizationForm = ReturnType<typeof useNewOrganizationForm>;
