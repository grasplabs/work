import { factWeights } from "@grasp-os/shared/interview-lab";
import type {
  Assessment,
  PersonaVersion,
} from "@grasp-os/shared/interview-lab";
import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import type { InterviewLocale } from "@grasp-os/shared/onboarding";

const approvedFacts = (progress: InterviewProgress) =>
  progress.facts.filter((fact) => fact.agreed === true && !fact.out);

export const capturedFacts = (
  progress: InterviewProgress,
  corrected: readonly string[]
) => {
  const excluded = new Set(corrected);
  return progress.facts.filter(
    ({ id, out, pin }) => !out && pin === undefined && !excluded.has(id)
  );
};

export const discoveryEvidence = (
  progress: InterviewProgress,
  corrected: readonly string[]
) =>
  capturedFacts(progress, corrected)
    .filter(({ agreed }) => agreed)
    .map(({ text }) => text);

const advice = {
  en: {
    wait: "For the next few cases, note when the wait starts and ends and what lets work resume.",
    handoff:
      "Ask the next person which details they need, then try a checklist for one handoff.",
    exception:
      "Write down one exception, who decides what to do and how the work returns to the usual process.",
    step: "Walk through one recent case with a colleague and mark any steps that had to be repeated.",
  },
  nl: {
    wait: "Noteer bij de volgende paar gevallen wanneer het wachten begint en eindigt en waardoor je verder kunt.",
    handoff:
      "Vraag de volgende persoon welke gegevens nodig zijn en probeer bij één overdracht een checklist.",
    exception:
      "Beschrijf één uitzondering, wie beslist wat er gebeurt en hoe je de normale werkwijze hervat.",
    step: "Neem een recent geval door met een collega en markeer de stappen die je moest herhalen.",
  },
  de: {
    wait: "Notiere bei den nächsten Fällen, wann die Wartezeit beginnt und endet und was die Weiterarbeit ermöglicht.",
    handoff:
      "Frag die nächste Person, welche Angaben sie braucht, und teste bei einer Übergabe eine Checkliste.",
    exception:
      "Beschreibe eine Ausnahme, wer darüber entscheidet und wie es danach im normalen Ablauf weitergeht.",
    step: "Geh mit einem Teammitglied einen aktuellen Fall durch und markiere die Schritte, die du wiederholen musstest.",
  },
  es: {
    wait: "En los próximos casos, anota cuándo empieza y termina la espera y qué te permite continuar.",
    handoff:
      "Pregunta a la siguiente persona qué datos necesita y prueba una lista de comprobación en un traspaso.",
    exception:
      "Describe una excepción, quién decide qué hacer y cómo se retoma el proceso habitual.",
    step: "Repasa un caso reciente con alguien del equipo y marca los pasos que tuviste que repetir.",
  },
  fr: {
    wait: "Pour les prochains dossiers, notez le début et la fin de chaque attente et ce qui permet de reprendre le travail.",
    handoff:
      "Demandez à la personne qui prend le relais de quelles informations elle a besoin et testez une liste de contrôle lors d’une transmission.",
    exception:
      "Décrivez une exception, qui décide de la marche à suivre et comment le travail reprend son cours habituel.",
    step: "Examinez un cas récent avec un collègue et indiquez les étapes à refaire.",
  },
};

export const assessmentOf = (
  progress: InterviewProgress,
  persona: PersonaVersion | undefined,
  discovered: number[] | undefined,
  pending: boolean,
  locale: InterviewLocale = "en"
): Assessment => {
  if (!persona) {
    const facts = approvedFacts(progress);
    const tags = new Set(facts.map(({ tag }) => tag));
    const suggestions = (["wait", "handoff", "exception", "step"] as const)
      .filter((tag) => tags.has(tag))
      .map((tag) => advice[locale][tag]);
    if (facts.length && !suggestions.length) {
      suggestions.push(advice[locale].step);
    }
    return {
      score: null,
      work: facts.map(({ tag, text }) => ({ tag, text })),
      discovered: facts.map(({ text }) => text),
      missed: [],
      suggestions,
      pending: false,
    };
  }
  if (pending || !discovered) {
    return {
      score: null,
      discovered: [],
      missed: [],
      suggestions: [],
      pending,
    };
  }
  const matches = new Set(discovered);
  let total = 0;
  let earned = 0;
  for (const [index, guide] of (persona.factGuides ?? []).entries()) {
    const weight = factWeights[guide.depth];
    total += weight;
    if (matches.has(index)) {
      earned += weight;
    }
  }
  const found = persona.facts.filter((_, index) => matches.has(index));
  return {
    score: Math.round((100 * found.length) / persona.facts.length),
    ...(total > 0 && { weightedScore: Math.round((100 * earned) / total) }),
    discovered: found,
    missed: persona.facts.filter((_, index) => !matches.has(index)),
    suggestions: [],
    pending: false,
  };
};
