// What the Microsoft approval link's pages (./microsoft-approval.ts) say,
// in the languages the product's frontend speaks
// (apps/web/src/i18n.ts), which its catalogs there don't hold.

/** Grasp's apps at Microsoft, in the order the admin approves them. */
export const approvalApps = [
  "signIn",
  "suite",
  "directory",
  "documents",
] as const;
export type ApprovalApp = (typeof approvalApps)[number];

export type Language = "en" | "de" | "nl" | "es" | "fr";

interface PageWords {
  title: string;
  lines: readonly string[];
}

interface Words {
  /** The apps' names, in the pages' own words. */
  appNames: Readonly<Record<ApprovalApp, string>>;
  purposes: Readonly<Record<ApprovalApp, string>>;
  status: Readonly<Record<"approved" | "refused" | "open", string>>;
  start: PageWords & { after: readonly string[]; button: string };
  refused: {
    title: (app: string) => string;
    why: string;
    /** Said when there is another app to go on with. */
    choice: string;
    retry: string;
    next: string;
  };
  done: PageWords;
  invalid: PageWords;
  /** A return no pass of this browser's started: what Microsoft reported. */
  unstarted: { approved: PageWords; refused: PageWords };
  incomplete: PageWords;
  unconfigured: PageWords;
}

export const approvalWords: Readonly<Record<Language, Words>> = {
  en: {
    appNames: {
      signIn: "Sign-in",
      suite: "Microsoft\u00A0365",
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
    unstarted: {
      approved: {
        title: "Microsoft reported an approval",
        lines: [
          "Microsoft reported that you approved one of Grasp's apps for your company.",
          "This approval wasn't started from the link you got from Grasp in this browser, or was started too long ago, so Grasp can't show how the other apps stand. Open that link to go through all four apps. Apps you already approved stay approved.",
        ],
      },
      refused: {
        title: "This approval didn't go through",
        lines: [
          "Microsoft reported that the app wasn't approved. That happens when you cancel, or when your account may not approve apps for the whole company.",
          "To try again, open the link you got from Grasp.",
        ],
      },
    },
    incomplete: {
      title: "This link is incomplete",
      lines: [
        "It doesn't say which company it is for. Ask your contact at Grasp for a new link.",
      ],
    },
    unconfigured: {
      title: "This page isn't set up yet",
      lines: [
        "You can't approve Grasp's apps here yet. Ask your contact at Grasp when you can.",
      ],
    },
  },
  de: {
    appNames: {
      signIn: "Anmeldung",
      suite: "Microsoft\u00A0365",
      directory: "Mitarbeiterliste",
      documents: "Dokumente",
    },
    purposes: {
      signIn:
        "Damit melden sich Ihre Mitarbeitenden mit ihrem Arbeitskonto bei Grasp an. Nur Name und E-Mail-Adresse.",
      suite:
        "Arbeitet mit den E-Mails, Kalendern, Dateien und Besprechungen, auf die eine Person selbst Zugriff hat, sobald sie ihr Konto verbindet.",
      directory:
        "Liest die Liste der Mitarbeitenden und Gruppen Ihres Unternehmens.",
      documents:
        "Liest die Speicherorte in SharePoint und OneDrive, die Ihr Unternehmen freigeben möchte.",
    },
    status: {
      approved: "Genehmigt",
      refused: "Nicht genehmigt",
      open: "Noch offen",
    },
    start: {
      title: "Grasp für Ihr Unternehmen genehmigen",
      lines: [
        "Grasp arbeitet über vier Apps mit Microsoft zusammen. Jede davon wird einmal mit einem Administratorkonto für das ganze Unternehmen genehmigt.",
        "Sie sehen die Genehmigungsseite von Microsoft viermal, einmal pro App. Dort steht genau, was die App darf. Verwenden Sie jedes Mal dasselbe Administratorkonto.",
      ],
      after: [
        "Mit Ihrer Genehmigung lassen Sie diese Apps in Ihrem Unternehmen lediglich zu. Der Zugriff beginnt erst, wenn sich jemand anmeldet oder ein Konto verbindet.",
        "Ihr Konto braucht eine Rolle, die Apps für das ganze Unternehmen genehmigen darf, zum Beispiel Globaler Administrator (Global Administrator) oder Cloudanwendungsadministrator (Cloud Application Administrator).",
      ],
      button: "Starten",
    },
    refused: {
      title: (app) => `Die App „${app}“ ist noch nicht genehmigt`,
      why: "Microsoft hat für diese App keine Genehmigung gemeldet. Das passiert, wenn Sie abbrechen oder wenn Ihr Konto keine Apps für das ganze Unternehmen genehmigen darf.",
      choice:
        "Sie können es erneut versuchen oder weitermachen und später zu dieser App zurückkehren.",
      retry: "Erneut versuchen",
      next: "Weiter mit der nächsten App",
    },
    done: {
      title: "Sie haben alle vier Apps durchlaufen",
      lines: [
        "Microsoft hat für jede App eine Genehmigung gemeldet. Das Onboarding Ihres Unternehmens kann beginnen.",
        "Geben Sie Ihrer Kontaktperson bei Grasp Bescheid, dass Sie fertig sind. Sie können diese Seite schließen.",
      ],
    },
    invalid: {
      title: "Diese Genehmigung kann nicht fortgesetzt werden",
      lines: [
        "Sie wurde in einem anderen Browser oder vor zu langer Zeit begonnen. Öffnen Sie den Link von Grasp noch einmal. Bereits genehmigte Apps bleiben genehmigt.",
      ],
    },
    unstarted: {
      approved: {
        title: "Microsoft hat eine Genehmigung gemeldet",
        lines: [
          "Microsoft hat gemeldet, dass Sie eine der Apps von Grasp für Ihr Unternehmen genehmigt haben.",
          "Diese Genehmigung wurde nicht über den Link von Grasp in diesem Browser begonnen, oder vor zu langer Zeit. Deshalb kann Grasp nicht zeigen, wie es um die anderen Apps steht. Öffnen Sie den Link von Grasp, um alle vier Apps zu durchlaufen. Bereits genehmigte Apps bleiben genehmigt.",
        ],
      },
      refused: {
        title: "Diese Genehmigung ist nicht zustande gekommen",
        lines: [
          "Microsoft hat gemeldet, dass die App nicht genehmigt wurde. Das passiert, wenn Sie abbrechen oder wenn Ihr Konto keine Apps für das ganze Unternehmen genehmigen darf.",
          "Öffnen Sie den Link von Grasp, um es erneut zu versuchen.",
        ],
      },
    },
    incomplete: {
      title: "Dieser Link ist unvollständig",
      lines: [
        "Darin fehlt die Angabe, für welches Unternehmen er bestimmt ist. Bitten Sie Ihre Kontaktperson bei Grasp um einen neuen Link.",
      ],
    },
    unconfigured: {
      title: "Diese Seite ist noch nicht eingerichtet",
      lines: [
        "Sie können die Apps von Grasp hier noch nicht genehmigen. Fragen Sie Ihre Kontaktperson bei Grasp, wann es so weit ist.",
      ],
    },
  },
  nl: {
    appNames: {
      signIn: "Inloggen",
      suite: "Microsoft\u00A0365",
      directory: "Medewerkerslijst",
      documents: "Documenten",
    },
    purposes: {
      signIn:
        "Laat mensen met hun werkaccount inloggen bij Grasp. Alleen naam en e-mailadres.",
      suite:
        "Werkt met de mail, agenda, bestanden en vergaderingen waar iemand zelf bij kan, zodra diegene een account koppelt.",
      directory: "Leest de lijst van medewerkers en groepen van je bedrijf.",
      documents:
        "Leest de plekken in SharePoint en OneDrive die je bedrijf wil delen.",
    },
    status: {
      approved: "Goedgekeurd",
      refused: "Niet goedgekeurd",
      open: "Nog te doen",
    },
    start: {
      title: "Keur Grasp goed voor je bedrijf",
      lines: [
        "Grasp werkt met Microsoft via vier apps. Een beheerder keurt elke app één keer goed, voor iedereen in het bedrijf.",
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
    unstarted: {
      approved: {
        title: "Microsoft meldde een goedkeuring",
        lines: [
          "Microsoft meldde dat je een van de apps van Grasp hebt goedgekeurd voor je bedrijf.",
          "Je begon deze goedkeuring niet via de link die je van Grasp kreeg in deze browser, of te lang geleden. Daarom kan Grasp niet laten zien hoe het met de andere apps staat. Open die link om alle vier de apps te doorlopen. Apps die je al hebt goedgekeurd, blijven goedgekeurd.",
        ],
      },
      refused: {
        title: "Deze goedkeuring is niet gelukt",
        lines: [
          "Microsoft meldde dat de app niet is goedgekeurd. Dat gebeurt als je annuleert, of als je account geen apps voor het hele bedrijf mag goedkeuren.",
          "Open de link die je van Grasp kreeg om het opnieuw te proberen.",
        ],
      },
    },
    incomplete: {
      title: "Deze link is niet compleet",
      lines: [
        "Er staat niet in voor welk bedrijf hij is. Vraag je contactpersoon bij Grasp om een nieuwe link.",
      ],
    },
    unconfigured: {
      title: "Deze pagina is nog niet klaar",
      lines: [
        "Je kunt de apps van Grasp hier nog niet goedkeuren. Vraag je contactpersoon bij Grasp wanneer dat kan.",
      ],
    },
  },
  es: {
    appNames: {
      signIn: "Inicio de sesión",
      suite: "Microsoft\u00A0365",
      directory: "Lista de empleados",
      documents: "Documentos",
    },
    purposes: {
      signIn:
        "Permite iniciar sesión en Grasp con la cuenta de trabajo. Solo nombre y correo electrónico.",
      suite:
        "Trabaja con el correo, el calendario, los archivos y las reuniones a los que cada persona tiene acceso, cuando conecta su cuenta.",
      directory: "Lee la lista de empleados y grupos de tu empresa.",
      documents:
        "Lee las ubicaciones de SharePoint y OneDrive que tu empresa decida compartir.",
    },
    status: { approved: "Aprobada", refused: "No aprobada", open: "Pendiente" },
    start: {
      title: "Aprueba Grasp para tu empresa",
      lines: [
        "Grasp trabaja con Microsoft a través de cuatro aplicaciones. Un administrador aprueba cada una, una sola vez, para toda la empresa.",
        "Verás la pantalla de aprobación de Microsoft cuatro veces, una por aplicación. Indica exactamente qué puede hacer cada una. Usa siempre la misma cuenta de administrador.",
      ],
      after: [
        "Con tu aprobación solo permites estas aplicaciones en tu empresa. El acceso empieza cuando alguien inicia sesión o conecta una cuenta.",
        "Tu cuenta necesita un rol que pueda aprobar aplicaciones para toda la empresa, como Administrador global (Global Administrator) o Administrador de aplicaciones en la nube (Cloud Application Administrator).",
      ],
      button: "Empezar",
    },
    refused: {
      title: (app) => `La aplicación «${app}» aún no está aprobada`,
      why: "Microsoft no ha comunicado ninguna aprobación para esta aplicación. Ocurre cuando cancelas, o cuando tu cuenta no puede aprobar aplicaciones para toda la empresa.",
      choice:
        "Puedes reintentarlo, o continuar y volver a esta aplicación más tarde.",
      retry: "Reintentar",
      next: "Continuar con la siguiente aplicación",
    },
    done: {
      title: "Has pasado por las cuatro aplicaciones",
      lines: [
        "Microsoft ha comunicado una aprobación para cada una. La puesta en marcha de tu empresa puede empezar.",
        "Avisa a tu contacto en Grasp de que has terminado. Puedes cerrar esta página.",
      ],
    },
    invalid: {
      title: "Esta aprobación no puede continuar",
      lines: [
        "Se empezó en otro navegador o hace demasiado tiempo. Vuelve a abrir el enlace que recibiste de Grasp. Las aplicaciones que ya aprobaste siguen aprobadas.",
      ],
    },
    unstarted: {
      approved: {
        title: "Microsoft ha comunicado una aprobación",
        lines: [
          "Microsoft ha comunicado que aprobaste una de las aplicaciones de Grasp para tu empresa.",
          "Esta aprobación no se empezó desde el enlace que recibiste de Grasp en este navegador, o se empezó hace demasiado tiempo, así que Grasp no puede mostrar cómo están las demás aplicaciones. Abre ese enlace para pasar por las cuatro. Las aplicaciones que ya aprobaste siguen aprobadas.",
        ],
      },
      refused: {
        title: "Esta aprobación no se ha completado",
        lines: [
          "Microsoft ha comunicado que la aplicación no se aprobó. Ocurre cuando cancelas, o cuando tu cuenta no puede aprobar aplicaciones para toda la empresa.",
          "Para reintentarlo, abre el enlace que recibiste de Grasp.",
        ],
      },
    },
    incomplete: {
      title: "Este enlace está incompleto",
      lines: [
        "No indica para qué empresa es. Pide un enlace nuevo a tu contacto en Grasp.",
      ],
    },
    unconfigured: {
      title: "Esta página aún no está lista",
      lines: [
        "Todavía no puedes aprobar aquí las aplicaciones de Grasp. Pregunta a tu contacto en Grasp cuándo podrás hacerlo.",
      ],
    },
  },
  fr: {
    appNames: {
      signIn: "Connexion",
      suite: "Microsoft\u00A0365",
      directory: "Liste du personnel",
      documents: "Documents",
    },
    purposes: {
      signIn:
        "Permet de se connecter à Grasp avec son compte professionnel. Nom et adresse e-mail uniquement.",
      suite:
        "Accède aux e-mails, à l’agenda, aux fichiers et aux réunions que chaque personne peut ouvrir, dès qu’elle connecte son compte.",
      directory:
        "Lit la liste du personnel et des groupes de votre entreprise.",
      documents:
        "Lit les emplacements SharePoint et OneDrive que votre entreprise choisit de partager.",
    },
    status: {
      approved: "Approuvée",
      refused: "Non approuvée",
      open: "À faire",
    },
    start: {
      title: "Approuvez Grasp pour votre entreprise",
      lines: [
        "Grasp fonctionne avec Microsoft au moyen de quatre applications. Un administrateur approuve chacune d’elles une seule fois, pour toute l’entreprise.",
        "Vous verrez l’écran d’approbation de Microsoft quatre fois, une fois par application. Il indique exactement ce que l’application peut faire. Utilisez chaque fois le même compte administrateur.",
      ],
      after: [
        "Votre approbation autorise seulement ces applications dans votre entreprise. L’accès commence lorsque quelqu’un se connecte ou relie un compte.",
        "Votre compte doit avoir un rôle qui permet d’approuver des applications pour toute l’entreprise, comme Administrateur général (Global Administrator) ou Administrateur d’applications cloud (Cloud Application Administrator).",
      ],
      button: "Commencer",
    },
    refused: {
      title: (app) =>
        `L’application «\u00A0${app}\u00A0» n’est pas encore approuvée`,
      why: "Microsoft n’a signalé aucune approbation pour cette application. Cela arrive lorsque vous annulez, ou lorsque votre compte ne peut pas approuver d’applications pour toute l’entreprise.",
      choice:
        "Vous pouvez réessayer, ou continuer et revenir à cette application plus tard.",
      retry: "Réessayer",
      next: "Continuer avec l’application suivante",
    },
    done: {
      title: "Vous avez parcouru les quatre applications",
      lines: [
        "Microsoft a signalé une approbation pour chacune. L’onboarding de votre entreprise peut commencer.",
        "Prévenez votre contact chez Grasp que vous avez terminé. Vous pouvez fermer cette page.",
      ],
    },
    invalid: {
      title: "Cette approbation ne peut pas continuer",
      lines: [
        "Elle a été commencée dans un autre navigateur, ou il y a trop longtemps. Ouvrez à nouveau le lien reçu de Grasp. Les applications déjà approuvées le restent.",
      ],
    },
    unstarted: {
      approved: {
        title: "Microsoft a signalé une approbation",
        lines: [
          "Microsoft a signalé que vous avez approuvé l’une des applications de Grasp pour votre entreprise.",
          "Cette approbation n’a pas été commencée depuis le lien reçu de Grasp dans ce navigateur, ou il y a trop longtemps. Grasp ne peut donc pas indiquer où en sont les autres applications. Ouvrez ce lien pour parcourir les quatre applications. Les applications déjà approuvées le restent.",
        ],
      },
      refused: {
        title: "Cette approbation n’a pas abouti",
        lines: [
          "Microsoft a signalé que l’application n’a pas été approuvée. Cela arrive lorsque vous annulez, ou lorsque votre compte ne peut pas approuver d’applications pour toute l’entreprise.",
          "Pour réessayer, ouvrez le lien reçu de Grasp.",
        ],
      },
    },
    incomplete: {
      title: "Ce lien est incomplet",
      lines: [
        "Il n’indique pas pour quelle entreprise il est prévu. Demandez un nouveau lien à votre contact chez Grasp.",
      ],
    },
    unconfigured: {
      title: "Cette page n’est pas encore prête",
      lines: [
        "Vous ne pouvez pas encore approuver les applications de Grasp ici. Demandez à votre contact chez Grasp quand ce sera possible.",
      ],
    },
  },
};

const isLanguage = (tag: string): tag is Language =>
  Object.hasOwn(approvalWords, tag);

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
    if (isLanguage(primary) && weight > (best?.weight ?? 0)) {
      best = { language: primary, weight };
    }
  }
  return best?.language ?? "en";
};
