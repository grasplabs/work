/**
 * The New organization form's state and rules, apart from how the page
 * (src/routes/new-organization.tsx) draws it: the web address made from
 * the name as it is typed, how its people sign in found from its first
 * email domain, its first admin filled from that domain, and what
 * creating it sends. Creating it starts setting it up at once, and opens
 * its Setup, where its progress shows.
 */
import { clientIdProblem } from "@grasp-os/shared/deployer/client-id";
import type { OrganizationHosting } from "@grasp-os/shared/deployer/hosting";
import type { FlowPreset } from "@grasp-os/shared/onboarding-flow";
import { rootRouteId, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { InvalidFieldError } from "../use-action.ts";
import { detectSignInFn } from "./create-functions.ts";
import { startClient } from "./deployer-acts.ts";
import { checkClientIdFn } from "./deployer-reads.ts";
import { domainOfEmail, slugOf } from "./new-organization.ts";
import type { DetectedSignIn } from "./sign-in-detect.ts";
import { useProvisionAction } from "./use-provision-action.ts";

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

/** What its first admin's email says creating it would: the same words `create` refuses with. */
const adminEmailProblem = (
  adminEmail: string,
  typedDomains: readonly string[]
): string | null =>
  adminEmail === "" ||
  adminEmail.startsWith("@") ||
  typedDomains.includes(domainOfEmail(adminEmail))
    ? null
    : "Its first admin's email must be at one of its email domains.";

/**
 * What is still to do before it can be created, as the review beside the
 * fields lists it, from what is typed and found so far: nothing it asks
 * for, and nothing `create` doesn't check itself.
 */
const stillNeededOf = ({
  name,
  firstDomain,
  adminEmail,
  typedDomains,
  signIn,
  addressProblem,
}: {
  name: string;
  firstDomain: string;
  adminEmail: string;
  typedDomains: readonly string[];
  signIn: SignInState;
  addressProblem: string | null;
}): string[] => {
  const needed: string[] = [];
  if (name.trim() === "") {
    needed.push("Give its name.");
  }
  if (addressProblem !== null) {
    needed.push("Choose another web address.");
  }
  if (firstDomain === "") {
    needed.push("Give its company email domain.");
  } else if (!firstDomain.includes(".")) {
    needed.push("Give its company email domain in full, such as acme.com.");
  }
  if (signIn.kind === "finding") {
    needed.push("Wait while we find how its people sign in.");
  } else if (signIn.kind === "choose" && signIn.value.trim() === "") {
    needed.push(
      signIn.provider === "google"
        ? "Give its Google Workspace primary domain."
        : "Give its Microsoft Entra tenant id."
    );
  }
  if (adminEmail === "" || adminEmail.startsWith("@")) {
    needed.push("Give its first admin's email.");
  } else {
    const problem = adminEmailProblem(adminEmail, typedDomains);
    if (problem !== null) {
      needed.push(problem);
    }
  }
  return needed;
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
  } else if (!firstDomain.includes(".")) {
    // Nothing is looked up for a domain not given in full.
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

  const typedDomains = domains
    .map((domain) => domain.trim().toLowerCase())
    .filter((domain) => domain !== "");
  const stillNeeded = stillNeededOf({
    name,
    firstDomain,
    adminEmail,
    typedDomains,
    signIn,
    addressProblem,
  });

  const create = () => {
    void run(async () => {
      const problem = clientIdProblem(clientId);
      if (problem !== null) {
        throw new InvalidFieldError(problem);
      }
      if (!typedDomains.includes(domainOfEmail(adminEmail))) {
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
          signIn: signInOf(typedDomains, adminEmail, detected, choice),
        },
      });
      if (result.clientId !== null) {
        // The organizations stand a minute (src/routes/__root.tsx): read
        // them again, so the one just added is among them.
        await router.invalidate({
          filter: (match) => match.routeId === rootRouteId,
          sync: true,
        });
      }
      // Added in part, it stays here to say what to check.
      if (result.refused === null) {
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
    typedDomains,
    adminEmail,
    setAdmin,
    hosting,
    setHosting,
    onboarding,
    setOnboarding,
    signIn,
    stillNeeded,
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
