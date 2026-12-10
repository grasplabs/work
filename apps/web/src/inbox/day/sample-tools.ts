// The sample day's cards from other tools (apps.tsx): a document to
// approve in SharePoint, a mention in Notion, an issue in Linear, a
// comment in Google Docs, a lead in HubSpot, a task in Asana, a call in
// Zoom, a comment in Figma, a question in Teams, and one from a tool
// Grasp has no card of its own for. Like sample-cards.ts these are the Brain's
// words, written in the person's language, so not the catalog's.

/** Who wrote something a card shows. */
export interface ToolPerson {
  name: string;
  role: string;
}

/** A card from another tool, in one language. */
export interface ToolCard {
  id: string;
  title: string;
  why: string;
  /** The small state's key detail. */
  detail: string;
  /** The account or workspace, for the logo's hover card. */
  account: string;
  href: string;
  /** What was written, and by whom: a comment, a mention, a message. */
  quote?: { from: ToolPerson; text: string; when: string };
  /** A document, an issue, a file: its name and one line about it. */
  thing?: { name: string; meta: string };
  /** The reply Grasp drafted, when the card answers. */
  reply?: string;
}

/** The tool cards' words, by card. */
export interface ToolDay {
  sharepoint: ToolCard;
  notion: ToolCard;
  linear: ToolCard;
  docs: ToolCard;
  hubspot: ToolCard;
  asana: ToolCard;
  zoom: ToolCard;
  figma: ToolCard;
  teams: ToolCard;
  other: ToolCard & { tool: string };
}

const lisa = (role: string): ToolPerson => ({ name: "Lisa Martens", role });
const daan = (role: string): ToolPerson => ({ name: "Daan Visser", role });
const femke = (role: string): ToolPerson => ({ name: "Femke de Groot", role });

const english: ToolDay = {
  sharepoint: {
    id: "sharepoint",
    title: "Approve the Kestrel contract",
    why: "Lisa changed the payment terms; legal needs your yes by Friday.",
    detail: "Version 3 · 12 pages",
    account: "Noordkade · Contracts",
    href: "https://www.microsoft.com/microsoft-365/sharepoint",
    thing: {
      name: "Kestrel Cleaning – contract v3.docx",
      meta: "Noordkade › Contracts · 12 pages · changed 30 Nov",
    },
    quote: {
      from: lisa("Legal, Noordkade"),
      text: "Payment moves to 14 days in clause 4.2. The rest is as before.",
      when: "30 Nov",
    },
  },
  notion: {
    id: "notion",
    title: "Daan asked you in Launch plan",
    why: "He needs the go-live date to finish the page.",
    detail: "A mention in Launch plan",
    account: "Noordkade workspace",
    href: "https://www.notion.so/",
    quote: {
      from: daan("Operations, Noordkade Finance"),
      text: "@Sanne when do we go live with Noord Freight? I'll put it in the timeline.",
      when: "09:40",
    },
    reply:
      "We go live on 1 January with the warehouse team; I'll confirm on Thursday.",
  },
  linear: {
    id: "linear",
    title: "GRA-214 is yours",
    why: "Invoices from Kestrel fail to import; Femke assigned it to you.",
    detail: "GRA-214 · High",
    account: "Noordkade · Finance team",
    href: "https://linear.app/",
    thing: {
      name: "GRA-214 · Kestrel invoices fail to import",
      meta: "High priority · Cycle 48",
    },
  },
  docs: {
    id: "docs",
    title: "A comment on the Q4 summary",
    why: "Femke asks for the survey numbers before Friday.",
    detail: "1 open comment",
    account: "sanne@noordkade.nl",
    href: "https://docs.google.com/",
    quote: {
      from: femke("Finance lead"),
      text: "Can you add the survey results here? The board reads this on Monday.",
      when: "Yesterday",
    },
    reply: "Added them under section 3, with the response rate.",
  },
  hubspot: {
    id: "hubspot",
    title: "A new lead from the website",
    why: "Bakkerij Smit asked for a demo; nobody owns them yet.",
    detail: "Bakkerij Smit · demo",
    account: "Noordkade portal",
    href: "https://app.hubspot.com/",
    thing: {
      name: "Marieke de Boer · Bakkerij Smit",
      meta: "Asked for a demo · 40 employees",
    },
  },
  asana: {
    id: "asana",
    title: "Send the Q4 forecast",
    why: "Due today in Finance close.",
    detail: "Due today",
    account: "Noordkade · Finance close",
    href: "https://app.asana.com/",
    thing: {
      name: "Send the Q4 forecast to the board",
      meta: "Due today · Finance close",
    },
  },
  zoom: {
    id: "zoom",
    title: "Supplier review at 14:00",
    why: "Lisa set up the call; the agenda is in the invite.",
    detail: "14:00 · 45 min",
    account: "sanne@noordkade.nl",
    href: "https://zoom.us/",
    thing: {
      name: "Supplier review",
      meta: "14:00 – 14:45 · Lisa Martens, Daan Visser",
    },
  },
  figma: {
    id: "figma",
    title: "Daan commented on the invoice screen",
    why: "He wants your eye on the new totals row.",
    detail: "1 comment · Invoice v2",
    account: "Noordkade team",
    href: "https://www.figma.com/",
    quote: {
      from: daan("Design, Noordkade"),
      text: "Is the VAT line clear enough now, or should it sit under the total?",
      when: "11:05",
    },
    reply: "Under the total reads better; keep the label as it is.",
  },
  teams: {
    id: "teams",
    title: "Lisa asks in #operations",
    why: "Whether Friday's payment run can wait a day.",
    detail: "A question in #operations",
    account: "Noordkade",
    href: "https://teams.microsoft.com/",
    quote: {
      from: lisa("Operations"),
      text: "Can the Friday payment run move to Monday? Kestrel's new terms start then.",
      when: "10:12",
    },
    reply: "Yes, Monday works. I'll tell the bank.",
  },
  other: {
    id: "other",
    tool: "Personio",
    title: "Approve Femke's leave",
    why: "23 to 27 December; nobody else is away then.",
    detail: "23–27 Dec · 5 days",
    account: "Noordkade",
    href: "https://www.personio.com/",
    thing: {
      name: "Femke de Groot · 5 days",
      meta: "23 to 27 December · holiday",
    },
  },
};

const dutch: ToolDay = {
  sharepoint: {
    ...english.sharepoint,
    title: "Keur het Kestrel-contract goed",
    why: "Lisa paste de betaaltermijn aan; juridisch wil vrijdag je akkoord.",
    detail: "Versie 3 · 12 pagina's",
    account: "Noordkade · Contracten",
    thing: {
      name: "Kestrel Cleaning – contract v3.docx",
      meta: "Noordkade › Contracten · 12 pagina's · gewijzigd 30 nov",
    },
    quote: {
      from: lisa("Juridisch, Noordkade"),
      text: "De betaaltermijn gaat in artikel 4.2 naar 14 dagen. De rest blijft gelijk.",
      when: "30 nov",
    },
  },
  notion: {
    ...english.notion,
    title: "Daan vroeg je iets in Lanceringsplan",
    why: "Hij heeft de livedatum nodig om de pagina af te maken.",
    detail: "Een vermelding in Lanceringsplan",
    quote: {
      from: daan("Operations, Noordkade Finance"),
      text: "@Sanne wanneer gaan we live met Noord Freight? Dan zet ik het in de tijdlijn.",
      when: "09:40",
    },
    reply:
      "We gaan op 1 januari live met het magazijnteam; donderdag bevestig ik het.",
  },
  linear: {
    ...english.linear,
    title: "GRA-214 is van jou",
    why: "Facturen van Kestrel komen niet binnen; Femke wees het aan jou toe.",
    detail: "GRA-214 · Hoog",
    account: "Noordkade · Financeteam",
    thing: {
      name: "GRA-214 · Facturen van Kestrel komen niet binnen",
      meta: "Hoge prioriteit · Cyclus 48",
    },
  },
  docs: {
    ...english.docs,
    title: "Een opmerking in de Q4-samenvatting",
    why: "Femke wil vóór vrijdag de enquêtecijfers.",
    detail: "1 open opmerking",
    quote: {
      from: femke("Hoofd finance"),
      text: "Kun je hier de enquêteresultaten toevoegen? Het bestuur leest dit maandag.",
      when: "Gisteren",
    },
    reply: "Toegevoegd onder paragraaf 3, met het responspercentage.",
  },
  hubspot: {
    ...english.hubspot,
    title: "Een nieuwe lead via de website",
    why: "Bakkerij Smit vroeg om een demo; nog niemand is eigenaar.",
    detail: "Bakkerij Smit · demo",
    thing: {
      name: "Marieke de Boer · Bakkerij Smit",
      meta: "Vroeg om een demo · 40 medewerkers",
    },
  },
  asana: {
    ...english.asana,
    title: "Stuur de Q4-prognose",
    why: "Vandaag af in Financiële afsluiting.",
    detail: "Vandaag af",
    account: "Noordkade · Financiële afsluiting",
    thing: {
      name: "Stuur de Q4-prognose naar het bestuur",
      meta: "Vandaag af · Financiële afsluiting",
    },
  },
  zoom: {
    ...english.zoom,
    title: "Leveranciersoverleg om 14:00",
    why: "Lisa plande het gesprek; de agenda staat in de uitnodiging.",
    detail: "14:00 · 45 min",
    thing: {
      name: "Leveranciersoverleg",
      meta: "14:00 – 14:45 · Lisa Martens, Daan Visser",
    },
  },
  figma: {
    ...english.figma,
    title: "Daan reageerde op het factuurscherm",
    why: "Hij wil dat je naar de nieuwe totaalregel kijkt.",
    detail: "1 opmerking · Factuur v2",
    quote: {
      from: daan("Ontwerp, Noordkade"),
      text: "Is de btw-regel nu duidelijk genoeg, of moet hij onder het totaal?",
      when: "11:05",
    },
    reply: "Onder het totaal leest beter; laat het label zoals het is.",
  },
  teams: {
    ...english.teams,
    title: "Lisa vraagt iets in #operations",
    why: "Of de betaalrun van vrijdag een dag kan wachten.",
    detail: "Een vraag in #operations",
    quote: {
      from: lisa("Operations"),
      text: "Kan de betaalrun van vrijdag naar maandag? Dan gaan de nieuwe termijnen van Kestrel in.",
      when: "10:12",
    },
    reply: "Ja, maandag kan. Ik laat het de bank weten.",
  },
  other: {
    ...english.other,
    title: "Keur het verlof van Femke goed",
    why: "23 tot en met 27 december; er is dan verder niemand weg.",
    detail: "23–27 dec · 5 dagen",
    thing: {
      name: "Femke de Groot · 5 dagen",
      meta: "23 tot en met 27 december · vakantie",
    },
  },
};

const german: ToolDay = {
  sharepoint: {
    ...english.sharepoint,
    title: "Kestrel-Vertrag freigeben",
    why: "Lisa hat die Zahlungsfrist geändert; die Rechtsabteilung braucht bis Freitag dein Okay.",
    detail: "Version 3 · 12 Seiten",
    account: "Noordkade · Verträge",
    thing: {
      name: "Kestrel Cleaning – contract v3.docx",
      meta: "Noordkade › Verträge · 12 Seiten · geändert am 30. Nov.",
    },
    quote: {
      from: lisa("Recht, Noordkade"),
      text: "In Klausel 4.2 geht die Zahlungsfrist auf 14 Tage. Der Rest bleibt wie bisher.",
      when: "30. Nov.",
    },
  },
  notion: {
    ...english.notion,
    title: "Daan hat dich im Launch-Plan gefragt",
    why: "Er braucht das Go-live-Datum, um die Seite fertigzustellen.",
    detail: "Eine Erwähnung im Launch-Plan",
    quote: {
      from: daan("Operations, Noordkade Finance"),
      text: "@Sanne wann gehen wir mit Noord Freight live? Dann trage ich es in die Timeline ein.",
      when: "09:40",
    },
    reply:
      "Wir gehen am 1. Januar mit dem Lagerteam live; ich bestätige es am Donnerstag.",
  },
  linear: {
    ...english.linear,
    title: "GRA-214 ist dir zugewiesen",
    why: "Rechnungen von Kestrel lassen sich nicht importieren; Femke hat es dir zugewiesen.",
    detail: "GRA-214 · Hoch",
    account: "Noordkade · Finanzteam",
    thing: {
      name: "GRA-214 · Kestrel-Rechnungen lassen sich nicht importieren",
      meta: "Hohe Priorität · Zyklus 48",
    },
  },
  docs: {
    ...english.docs,
    title: "Ein Kommentar zur Q4-Zusammenfassung",
    why: "Femke braucht die Umfragezahlen vor Freitag.",
    detail: "1 offener Kommentar",
    quote: {
      from: femke("Leitung Finanzen"),
      text: "Kannst du hier die Umfrageergebnisse ergänzen? Der Vorstand liest das am Montag.",
      when: "Gestern",
    },
    reply: "Unter Abschnitt 3 ergänzt, mit der Rücklaufquote.",
  },
  hubspot: {
    ...english.hubspot,
    title: "Ein neuer Lead über die Website",
    why: "Bakkerij Smit hat eine Demo angefragt; noch ist niemand zuständig.",
    detail: "Bakkerij Smit · Demo",
    thing: {
      name: "Marieke de Boer · Bakkerij Smit",
      meta: "Demo angefragt · 40 Mitarbeitende",
    },
  },
  asana: {
    ...english.asana,
    title: "Q4-Prognose verschicken",
    why: "Heute fällig in Finanzabschluss.",
    detail: "Heute fällig",
    account: "Noordkade · Finanzabschluss",
    thing: {
      name: "Q4-Prognose an den Vorstand schicken",
      meta: "Heute fällig · Finanzabschluss",
    },
  },
  zoom: {
    ...english.zoom,
    title: "Lieferantengespräch um 14:00",
    why: "Lisa hat den Termin angesetzt; die Agenda steht in der Einladung.",
    detail: "14:00 · 45 min",
    thing: {
      name: "Lieferantengespräch",
      meta: "14:00 – 14:45 · Lisa Martens, Daan Visser",
    },
  },
  figma: {
    ...english.figma,
    title: "Daan hat die Rechnungsansicht kommentiert",
    why: "Er möchte, dass du dir die neue Summenzeile ansiehst.",
    detail: "1 Kommentar · Rechnung v2",
    quote: {
      from: daan("Design, Noordkade"),
      text: "Ist die MwSt.-Zeile jetzt klar genug, oder soll sie unter die Summe?",
      when: "11:05",
    },
    reply: "Unter der Summe liest es sich besser; lass das Label, wie es ist.",
  },
  teams: {
    ...english.teams,
    title: "Lisa fragt in #operations",
    why: "Ob der Zahlungslauf vom Freitag einen Tag warten kann.",
    detail: "Eine Frage in #operations",
    quote: {
      from: lisa("Operations"),
      text: "Kann der Zahlungslauf vom Freitag auf Montag? Dann gelten die neuen Konditionen von Kestrel.",
      when: "10:12",
    },
    reply: "Ja, Montag passt. Ich sage der Bank Bescheid.",
  },
  other: {
    ...english.other,
    title: "Urlaub von Femke genehmigen",
    why: "23. bis 27. Dezember; sonst ist in der Zeit niemand weg.",
    detail: "23.–27. Dez. · 5 Tage",
    thing: {
      name: "Femke de Groot · 5 Tage",
      meta: "23. bis 27. Dezember · Urlaub",
    },
  },
};

const spanish: ToolDay = {
  sharepoint: {
    ...english.sharepoint,
    title: "Aprueba el contrato de Kestrel",
    why: "Lisa cambió el plazo de pago; el equipo legal necesita tu visto bueno antes del viernes.",
    detail: "Versión 3 · 12 páginas",
    account: "Noordkade · Contratos",
    thing: {
      name: "Kestrel Cleaning – contract v3.docx",
      meta: "Noordkade › Contratos · 12 páginas · modificado el 30 nov",
    },
    quote: {
      from: lisa("Legal, Noordkade"),
      text: "En la cláusula 4.2 el plazo de pago pasa a 14 días. El resto sigue igual.",
      when: "30 nov",
    },
  },
  notion: {
    ...english.notion,
    title: "Daan te preguntó en Plan de lanzamiento",
    why: "Necesita la fecha de puesta en marcha para terminar la página.",
    detail: "Una mención en Plan de lanzamiento",
    quote: {
      from: daan("Operaciones, Noordkade Finance"),
      text: "@Sanne ¿cuándo arrancamos con Noord Freight? Así lo pongo en el cronograma.",
      when: "09:40",
    },
    reply:
      "Arrancamos el 1 de enero con el equipo de almacén; lo confirmo el jueves.",
  },
  linear: {
    ...english.linear,
    title: "GRA-214 está asignada a ti",
    why: "Las facturas de Kestrel no se importan; Femke te la asignó.",
    detail: "GRA-214 · Alta",
    account: "Noordkade · Equipo de finanzas",
    thing: {
      name: "GRA-214 · Las facturas de Kestrel no se importan",
      meta: "Prioridad alta · Ciclo 48",
    },
  },
  docs: {
    ...english.docs,
    title: "Un comentario en el resumen del Q4",
    why: "Femke pide los datos de la encuesta antes del viernes.",
    detail: "1 comentario abierto",
    quote: {
      from: femke("Responsable de finanzas"),
      text: "¿Puedes añadir aquí los resultados de la encuesta? El consejo lo lee el lunes.",
      when: "Ayer",
    },
    reply: "Añadidos en la sección 3, con la tasa de respuesta.",
  },
  hubspot: {
    ...english.hubspot,
    title: "Un nuevo lead desde la web",
    why: "Bakkerij Smit pidió una demo; todavía no tiene responsable.",
    detail: "Bakkerij Smit · demo",
    thing: {
      name: "Marieke de Boer · Bakkerij Smit",
      meta: "Pidió una demo · 40 empleados",
    },
  },
  asana: {
    ...english.asana,
    title: "Envía la previsión del Q4",
    why: "Vence hoy en Cierre financiero.",
    detail: "Vence hoy",
    account: "Noordkade · Cierre financiero",
    thing: {
      name: "Enviar la previsión del Q4 al consejo",
      meta: "Vence hoy · Cierre financiero",
    },
  },
  zoom: {
    ...english.zoom,
    title: "Revisión de proveedores a las 14:00",
    why: "Lisa organizó la llamada; la agenda está en la invitación.",
    detail: "14:00 · 45 min",
    thing: {
      name: "Revisión de proveedores",
      meta: "14:00 – 14:45 · Lisa Martens, Daan Visser",
    },
  },
  figma: {
    ...english.figma,
    title: "Daan comentó en la pantalla de facturas",
    why: "Quiere que revises la nueva fila de totales.",
    detail: "1 comentario · Factura v2",
    quote: {
      from: daan("Diseño, Noordkade"),
      text: "¿Se entiende bien ahora la línea del IVA o debería ir debajo del total?",
      when: "11:05",
    },
    reply: "Debajo del total se lee mejor; deja la etiqueta como está.",
  },
  teams: {
    ...english.teams,
    title: "Lisa pregunta en #operations",
    why: "Si la remesa de pagos del viernes puede esperar un día.",
    detail: "Una pregunta en #operations",
    quote: {
      from: lisa("Operaciones"),
      text: "¿Podemos pasar la remesa de pagos del viernes al lunes? Ese día empiezan las nuevas condiciones de Kestrel.",
      when: "10:12",
    },
    reply: "Sí, el lunes va bien. Se lo digo al banco.",
  },
  other: {
    ...english.other,
    title: "Aprueba las vacaciones de Femke",
    why: "Del 23 al 27 de diciembre; nadie más está fuera esos días.",
    detail: "23–27 dic · 5 días",
    thing: {
      name: "Femke de Groot · 5 días",
      meta: "Del 23 al 27 de diciembre · vacaciones",
    },
  },
};

const french: ToolDay = {
  sharepoint: {
    ...english.sharepoint,
    title: "Approuver le contrat Kestrel",
    why: "Lisa a modifié le délai de paiement ; le service juridique attend votre accord d’ici vendredi.",
    detail: "Version 3 · 12 pages",
    account: "Noordkade · Contrats",
    thing: {
      name: "Kestrel Cleaning – contract v3.docx",
      meta: "Noordkade › Contrats · 12 pages · modifié le 30 nov.",
    },
    quote: {
      from: lisa("Juridique, Noordkade"),
      text: "À l’article 4.2, le délai de paiement passe à 14 jours. Le reste ne change pas.",
      when: "30 nov.",
    },
  },
  notion: {
    ...english.notion,
    title: "Daan vous a posé une question dans Plan de lancement",
    why: "Il a besoin de la date de mise en service pour terminer la page.",
    detail: "Une mention dans Plan de lancement",
    quote: {
      from: daan("Opérations, Noordkade Finance"),
      text: "@Sanne quand démarrons-nous avec Noord Freight ? Je l’ajouterai au planning.",
      when: "09:40",
    },
    reply:
      "Nous démarrons le 1er janvier avec l’équipe d’entrepôt ; je confirme jeudi.",
  },
  linear: {
    ...english.linear,
    title: "GRA-214 vous est attribué",
    why: "Les factures de Kestrel ne s’importent pas ; Femke vous l’a attribué.",
    detail: "GRA-214 · Haute",
    account: "Noordkade · Équipe finance",
    thing: {
      name: "GRA-214 · Échec de l’import des factures Kestrel",
      meta: "Priorité haute · Cycle 48",
    },
  },
  docs: {
    ...english.docs,
    title: "Un commentaire sur la synthèse Q4",
    why: "Femke demande les chiffres de l’enquête avant vendredi.",
    detail: "1 commentaire ouvert",
    quote: {
      from: femke("Responsable financière"),
      text: "Pouvez-vous ajouter ici les résultats de l’enquête ? Le conseil d’administration le lit lundi.",
      when: "Hier",
    },
    reply: "Ajoutés dans la section 3, avec le taux de réponse.",
  },
  hubspot: {
    ...english.hubspot,
    title: "Un nouveau lead depuis le site web",
    why: "Bakkerij Smit a demandé une démo ; personne ne s’en occupe encore.",
    detail: "Bakkerij Smit · démo",
    thing: {
      name: "Marieke de Boer · Bakkerij Smit",
      meta: "Démo demandée · 40 salariés",
    },
  },
  asana: {
    ...english.asana,
    title: "Envoyer les prévisions Q4",
    why: "Échéance aujourd’hui dans Clôture financière.",
    detail: "Échéance aujourd’hui",
    account: "Noordkade · Clôture financière",
    thing: {
      name: "Envoyer les prévisions Q4 au conseil d’administration",
      meta: "Échéance aujourd’hui · Clôture financière",
    },
  },
  zoom: {
    ...english.zoom,
    title: "Revue fournisseurs à 14:00",
    why: "Lisa a organisé l’appel ; l’ordre du jour est dans l’invitation.",
    detail: "14:00 · 45 min",
    thing: {
      name: "Revue fournisseurs",
      meta: "14:00 – 14:45 · Lisa Martens, Daan Visser",
    },
  },
  figma: {
    ...english.figma,
    title: "Daan a commenté l’écran de facturation",
    why: "Il aimerait votre avis sur la nouvelle ligne des totaux.",
    detail: "1 commentaire · Facture v2",
    quote: {
      from: daan("Design, Noordkade"),
      text: "La ligne de TVA est-elle assez claire maintenant, ou faut-il la placer sous le total ?",
      when: "11:05",
    },
    reply: "Sous le total, c’est plus lisible ; gardez le libellé tel quel.",
  },
  teams: {
    ...english.teams,
    title: "Lisa pose une question dans #operations",
    why: "Si les paiements de vendredi peuvent attendre un jour.",
    detail: "Une question dans #operations",
    quote: {
      from: lisa("Opérations"),
      text: "Peut-on décaler les paiements de vendredi à lundi ? Les nouvelles conditions de Kestrel commencent ce jour-là.",
      when: "10:12",
    },
    reply: "Oui, lundi convient. Je préviens la banque.",
  },
  other: {
    ...english.other,
    title: "Approuver le congé de Femke",
    why: "Du 23 au 27 décembre ; personne d’autre n’est absent à ces dates.",
    detail: "23–27 déc. · 5 jours",
    thing: {
      name: "Femke de Groot · 5 jours",
      meta: "Du 23 au 27 décembre · congés",
    },
  },
};

/** The tool cards in the person's language: Dutch, German, Spanish or French, else English. */
export const toolDayFor = (locale: string): ToolDay => {
  if (locale.startsWith("nl")) {
    return dutch;
  }
  if (locale.startsWith("de")) {
    return german;
  }
  if (locale.startsWith("es")) {
    return spanish;
  }
  if (locale.startsWith("fr")) {
    return french;
  }
  return english;
};
