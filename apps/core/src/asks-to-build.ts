// Whether a question asks to build or change something in Grasp, told from
// its words, in the languages Grasp speaks: what decides whether a chat
// that did neither before starts with the docs' guides in its prompt
// (chat-guides.ts). One read wrong costs tokens or a step, as the agent
// reads the guides itself then, so this stays plain: no model is asked,
// which the person would wait on.

/** What a turn builds, which decides the guides it needs. */
export interface TurnBuilds {
  /** Anything: an App, a workflow or a connector. */
  any: boolean;
  /** A connector, which has a guide of its own. */
  connector: boolean;
}

/**
 * How people ask to build or change something, by language: the words for
 * doing it, and those for what it is done to. Words of one language count
 * only together, as `application` is what one applies with in English and
 * an App in French.
 */
const askWords = [
  {
    // English
    does: "add adjust adapt automate build change code create design develop edit extend fix generate implement improve make modify redesign rename refactor remove rework update write",
    things: "automation automations",
    connectors: "connector connectors",
  },
  {
    // Dutch
    does: "aanmaken aanpassen automatiseer bewerk bewerken bouw bouwen creëer creëren maak maken ontwerp ontwikkel ontwikkelen repareer schrijf toevoegen verander veranderen verbeter verbeteren verwijder voeg wijzig wijzigen",
    things: "applicatie applicaties automatisering automatiseringen",
    connectors: "connector connectoren connectors koppeling koppelingen",
  },
  {
    // German
    does: "anpassen automatisiere bau baue bauen bearbeite bearbeiten behebe entferne entwickeln entwickle entwirf erstell erstelle erstellen erweitere füge hinzufügen mach mache machen passe schreib schreibe verbessere verbessern ändere ändern",
    things: "anwendung anwendungen automatisierung automatisierungen",
    connectors: "connector connectoren konnektor konnektoren",
  },
  {
    // Spanish
    does: "actualiza actualizar agrega agregar arregla automatiza añade añadir cambia cambiar construir construye crea crear créame desarrolla desarrollar diseña edita editar escribe haz hazme hacer mejora mejorar modifica modificar quita",
    things:
      "aplicaciones aplicación automatizaciones automatización flujo flujos",
    connectors: "conector conectores connector",
  },
  {
    // French, without `change`, which English says of anything
    does: "ajoute ajouter améliore améliorer automatise changer conçois construire construis corrige crée créer développe développer fais faire modifie modifier supprime écris",
    things:
      "appli applis application applications automatisation automatisations",
    connectors: "connecteur connecteurs connector",
  },
].map(({ does, things, connectors }) => ({
  does: new Set(does.split(" ")),
  // What Grasp calls them in every language it speaks.
  things: new Set(`app apps workflow workflows ${things}`.split(" ")),
  connectors: new Set(connectors.split(" ")),
}));

/** Where a sentence, or a line, of a question ends. */
const sentenceEnd = /[.!?\n]+(?:\s|$)/u;

/** What is no part of a word. */
const betweenWords = /[^\p{L}\p{M}\p{N}]+/u;

/**
 * What a question asks to build or change, in its own words: a sentence
 * that says to do so, and to what. An App or a workflow the person picked
 * with `@` counts as that (`mentioned`), whatever its name.
 */
export const asksToBuild = (text: string, mentioned = false): TurnBuilds => {
  const asked: TurnBuilds = { any: false, connector: false };
  for (const sentence of text
    .normalize("NFC")
    .toLowerCase()
    .split(sentenceEnd)) {
    const words = sentence.split(betweenWords);
    // Dutch splits "aanpassen" around the object. "Pas" alone is
    // also a French negation.
    const pas = words.indexOf("pas");
    if (pas !== -1 && words.lastIndexOf("aan") > pas) {
      words.push("aanpassen");
    }
    for (const { does, things, connectors } of askWords) {
      if (words.some((word) => does.has(word))) {
        asked.connector ||= words.some((word) => connectors.has(word));
        asked.any ||=
          asked.connector ||
          mentioned ||
          words.some((word) => things.has(word));
      }
    }
  }
  return asked;
};
