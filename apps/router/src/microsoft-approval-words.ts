import type { ApprovalApp } from "./microsoft-approval.ts";

// What the Microsoft approval link's pages (./microsoft-approval.ts) say,
// in the languages their readers have: English, and Dutch for a browser
// that asks for it.

interface Words {
  /** The apps' names, in the pages' own words. */
  appNames: Readonly<Record<ApprovalApp, string>>;
  purposes: Readonly<Record<ApprovalApp, string>>;
  status: Readonly<Record<"approved" | "refused" | "open", string>>;
  start: {
    title: string;
    lines: readonly string[];
    after: readonly string[];
    button: string;
  };
  refused: {
    title: (app: string) => string;
    why: string;
    /** Said when there is another app to go on with. */
    choice: string;
    retry: string;
    next: string;
  };
  done: { title: string; lines: readonly string[] };
  invalid: { title: string; lines: readonly string[] };
  badTenant: { title: string; lines: readonly string[] };
  unconfigured: { title: string; lines: readonly string[] };
}

export type Language = "en" | "nl";

export const approvalWords: Readonly<Record<Language, Words>> = {
  en: {
    appNames: {
      signIn: "Sign-in",
      suite: "Microsoft 365",
      directory: "Staff list",
      documents: "Documents",
    },
    purposes: {
      signIn:
        "Lets people sign in to Grasp with their work account. Name and email address only.",
      suite:
        "Works with the mail, calendar, files and meetings each person can open, once they connect their account.",
      directory: "Reads your company's list of staff and groups.",
      documents:
        "Reads the SharePoint and OneDrive places your company chooses to share.",
    },
    status: {
      approved: "Approved",
      refused: "Not approved",
      open: "Still to do",
    },
    start: {
      title: "Approve Grasp for your company",
      lines: [
        "Grasp works with Microsoft through four apps. An administrator approves each of them once, for everyone in the company.",
        "You'll see Microsoft's approval screen four times, once for each app. It lists exactly what the app may do. Use the same administrator account each time.",
      ],
      after: [
        "Approving only allows these apps in your company. Access starts when someone signs in or connects an account.",
        "Your account needs a role that may approve apps for the whole company, such as Global Administrator or Cloud Application Administrator.",
      ],
      button: "Start",
    },
    refused: {
      title: (app) => `The app “${app}” isn't approved yet`,
      why: "Microsoft reported no approval for this app. That happens when you cancel, or when your account may not approve apps for the whole company.",
      choice: "You can try again, or go on and come back to this app later.",
      retry: "Try again",
      next: "Go on with the next app",
    },
    done: {
      title: "You went through all four apps",
      lines: [
        "Microsoft reported an approval for each one, so your company's onboarding can start.",
        "Let your contact at Grasp know you're done. You can close this page.",
      ],
    },
    invalid: {
      title: "This approval can't go on",
      lines: [
        "It was started in another browser, or too long ago. Open the link you got from Grasp again. Apps you already approved stay approved.",
      ],
    },
    badTenant: {
      title: "This link isn't right",
      lines: [
        "It doesn't name your company the way Microsoft needs it. Ask your contact at Grasp for a new link.",
      ],
    },
    unconfigured: {
      title: "This page isn't set up yet",
      lines: [
        "You can't approve Grasp's apps here yet. Ask your contact at Grasp when you can.",
      ],
    },
  },
  nl: {
    appNames: {
      signIn: "Inloggen",
      suite: "Microsoft 365",
      directory: "Medewerkerslijst",
      documents: "Documenten",
    },
    purposes: {
      signIn:
        "Laat mensen met hun werkaccount inloggen bij Grasp. Alleen naam en e-mailadres.",
      suite:
        "Werkt met de mail, agenda, bestanden en vergaderingen waar iedere medewerker zelf bij kan, zodra die een account koppelt.",
      directory: "Leest de lijst van medewerkers en groepen van je bedrijf.",
      documents:
        "Leest de plekken in SharePoint en OneDrive die je bedrijf kiest om te delen.",
    },
    status: {
      approved: "Goedgekeurd",
      refused: "Niet goedgekeurd",
      open: "Nog te doen",
    },
    start: {
      title: "Keur Grasp goed voor je bedrijf",
      lines: [
        "Grasp werkt met Microsoft via vier apps. Een beheerder keurt elke app eenmalig goed, voor iedereen in het bedrijf.",
        "Je ziet het goedkeuringsscherm van Microsoft vier keer, één keer per app. Daar staat precies wat de app mag. Gebruik elke keer hetzelfde beheerdersaccount.",
      ],
      after: [
        "Met je goedkeuring sta je deze apps alleen toe in je bedrijf. De toegang begint pas als iemand inlogt of een account koppelt.",
        "Je account heeft een rol nodig die apps voor het hele bedrijf mag goedkeuren, zoals globale beheerder (Global Administrator) of cloudtoepassingsbeheerder (Cloud Application Administrator).",
      ],
      button: "Beginnen",
    },
    refused: {
      title: (app) => `De app ‘${app}’ is nog niet goedgekeurd`,
      why: "Microsoft meldde geen goedkeuring voor deze app. Dat gebeurt als je annuleert, of als je account geen apps voor het hele bedrijf mag goedkeuren.",
      choice:
        "Je kunt het opnieuw proberen, of doorgaan en later op deze app terugkomen.",
      retry: "Opnieuw proberen",
      next: "Doorgaan met de volgende app",
    },
    done: {
      title: "Je hebt alle vier de apps doorlopen",
      lines: [
        "Microsoft meldde voor elke app een goedkeuring. De onboarding van je bedrijf kan beginnen.",
        "Laat je contactpersoon bij Grasp weten dat je klaar bent. Je kunt deze pagina sluiten.",
      ],
    },
    invalid: {
      title: "Deze goedkeuring kan niet verder",
      lines: [
        "Je begon in een andere browser, of te lang geleden. Open de link die je van Grasp kreeg opnieuw. Apps die je al hebt goedgekeurd, blijven goedgekeurd.",
      ],
    },
    badTenant: {
      title: "Deze link klopt niet",
      lines: [
        "Je bedrijf staat er niet in zoals Microsoft het nodig heeft. Vraag je contactpersoon bij Grasp om een nieuwe link.",
      ],
    },
    unconfigured: {
      title: "Deze pagina is nog niet klaar",
      lines: [
        "Je kunt de apps van Grasp hier nog niet goedkeuren. Vraag je contactpersoon bij Grasp wanneer dat kan.",
      ],
    },
  },
};

/** A weight in `Accept-Language` (RFC 9110 §12.4.2). */
const weightPattern = /^q=(?<weight>0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/iu;

/**
 * The page's language for a browser that sends `acceptLanguage` (RFC 9110
 * §12.5.4): the one of ours it weighs highest, the first of equals, and
 * English when it names neither.
 */
export const languageOf = (acceptLanguage: string): Language => {
  let best: { language: Language; weight: number } | undefined;
  for (const item of acceptLanguage.split(",")) {
    const [range = "", parameter] = item.split(";").map((part) => part.trim());
    const [primary = ""] = range.toLowerCase().split("-");
    const weight =
      parameter === undefined
        ? 1
        : Number(weightPattern.exec(parameter)?.groups?.weight ?? 0);
    if (
      (primary === "en" || primary === "nl") &&
      weight > (best?.weight ?? 0)
    ) {
      best = { language: primary, weight };
    }
  }
  return best?.language ?? "en";
};
