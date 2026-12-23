import { isRecord } from "@grasp-os/shared/json";
import type {
  InputMapping,
  TriggerConfig,
} from "@grasp-os/shared/workflow-triggers";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import {
  asksPerson,
  draftOf,
  sampleOf,
  shapeOfSchema,
} from "./sample-values.ts";
import type { SampleDraft, SampleFault, SampleShape } from "./sample-values.ts";

// What a trigger's runs start with, as a builder picks it
// (trigger-input-fields.tsx): a schedule's are filled in once, for every
// run; an event's or an email's come from what arrived, each of the
// workflow's fields from one of its values, by name. Core keeps the latter
// as JSON Pointers (`inputMappingSchema`), which nobody sees here. Pure:
// core checks every configuration itself.

/** One thing a run of the workflow asks for as it starts. */
export interface Ask {
  name: string;
  required: boolean;
  shape: SampleShape;
  /** Takes one of the company's people, teams or roles, picked from them. */
  person: boolean;
}

/** What a live version's `args` ask for, by name; undefined where they aren't named fields. */
export const asksOf = (
  args: Record<string, unknown> | null
): Ask[] | undefined => {
  if (args?.type !== "object" || !isRecord(args.properties)) {
    return undefined;
  }
  const required = Array.isArray(args.required) ? args.required : [];
  return Object.entries(args.properties).map(([name, schema]) => {
    const mark = isRecord(schema) ? schema["x-grasp-value"] : undefined;
    return {
      name,
      required: required.includes(name),
      shape: shapeOfSchema(schema),
      person: isRecord(mark) && mark.kind === "person",
    };
  });
};

/** `shape` with nothing filled in: these values start real runs, so none is made up. */
export const blankOf = (shape: SampleShape): SampleDraft => {
  if (shape.kind === "yes") {
    return false;
  }
  if (shape.kind === "list") {
    return { kind: "list", rows: [] };
  }
  if (shape.kind === "group") {
    return {
      kind: "group",
      fields: Object.fromEntries(
        shape.fields
          .filter((field) => field.shape.spare === undefined)
          .map((field) => [field.name, blankOf(field.shape)])
      ),
    };
  }
  return shape.kind === "any" ? { kind: "any", as: "text", draft: "" } : "";
};

// ---- A schedule's -------------------------------------------------------------------------

/** What every run of a schedule starts with, as filled in so far. */
export interface FixedInput {
  /** Everything but the people. */
  draft: SampleDraft;
  /** Whom each field that takes a person names, by the field's name. */
  people: Readonly<Record<string, string>>;
}

/** The shape of everything `args` ask for but the people, who are picked apart. */
export const fixedShapeOf = (
  args: Record<string, unknown> | null
): SampleShape => {
  const asks = asksOf(args);
  return asks === undefined
    ? shapeOfSchema(args)
    : {
        kind: "group",
        fields: asks
          .filter(({ person }) => !person)
          .map(({ name, required, shape }) => ({
            name,
            shape: required ? shape : { ...shape, spare: "absent" },
          })),
      };
};

/** The input a schedule's (or manual run's) runs start with, or the field that can't be sent and why. */
export const fixedInputOf = (
  args: Record<string, unknown> | null,
  { draft, people }: FixedInput,
  { allowEmptyText = false }: { allowEmptyText?: boolean } = {}
): { ok: true; input: unknown } | { ok: false; fault: SampleFault } => {
  const asks = asksOf(args);
  const read = sampleOf(fixedShapeOf(args), draft);
  if (!read.ok) {
    return { ok: false, fault: { path: read.path, problem: read.problem } };
  }
  if (asks === undefined) {
    return { ok: true, input: read.value };
  }
  const input: Record<string, unknown> = isRecord(read.value)
    ? { ...read.value }
    : {};
  for (const { name, required, person, shape } of asks) {
    // Schedules refuse a blank required text field unless a literal or choice explicitly allows "";
    // manual starts follow the schema's own limits (`allowEmptyText`).
    if (
      !allowEmptyText &&
      required &&
      !person &&
      shape.kind === "text" &&
      input[name] === ""
    ) {
      return { ok: false, fault: { path: [name], problem: "missing" } };
    }
    const picked = people[name] ?? "";
    if (person && picked !== "") {
      input[name] = picked;
    } else if (person && required) {
      return { ok: false, fault: { path: [name], problem: "missing" } };
    }
  }
  return { ok: true, input };
};

// ---- An event's ---------------------------------------------------------------------------

/** One value of what arrives, that a field may take. */
export interface EventValue {
  /** Where it is in what arrives, as core reads it. */
  pointer: string;
  label: MessageDescriptor;
  kind: "text" | "number" | "yes" | "list" | "file";
  /** The field names it fills in by itself, lower case with nothing between words. */
  names: readonly string[];
}

// In each language the page speaks: a field is named by whoever builds the
// workflow, in their own, whatever language its page is read in.
const subjectNames = [
  "subject",
  "title",
  "topic",
  "onderwerp",
  "betreff",
  "asunto",
  "objet",
  "sujet",
];
const senderNames = [
  "from",
  "sender",
  "email",
  "senderemail",
  "fromemail",
  "fromaddress",
  "senderaddress",
  "customeremail",
  "afzender",
  "absender",
  "remitente",
  "expéditeur",
];
const senderNameNames = [
  "sendername",
  "fromname",
  "name",
  "customername",
  "naam",
  "nombre",
  "nom",
];
const dateNames = [
  "date",
  "receivedat",
  "sentat",
  "received",
  "datum",
  "fecha",
];

/** What an email to a trigger's own address holds (`inboundEmailSchema`). */
export const emailValues: readonly EventValue[] = [
  {
    pointer: "/subject",
    label: msg`Subject`,
    kind: "text",
    names: subjectNames,
  },
  {
    pointer: "/text",
    label: msg`Message text`,
    kind: "text",
    names: [
      "text",
      "message",
      "messagetext",
      "body",
      "content",
      "request",
      "description",
      "bericht",
      "tekst",
      "nachricht",
      "mensaje",
      "texto",
      "texte",
    ],
  },
  {
    pointer: "/from/address",
    label: msg`Sender’s email address`,
    kind: "text",
    names: senderNames,
  },
  {
    pointer: "/from/name",
    label: msg`Sender’s name`,
    kind: "text",
    names: senderNameNames,
  },
  { pointer: "/date", label: msg`Date sent`, kind: "text", names: dateNames },
  {
    pointer: "/attachments",
    label: msg`List of attachments`,
    kind: "list",
    names: ["attachments", "bijlagen", "anhänge", "adjuntos", "piècesjointes"],
  },
  {
    pointer: "/attachments/0/file",
    label: msg`First attachment`,
    kind: "file",
    names: [
      "attachment",
      "file",
      "document",
      "invoice",
      "bijlage",
      "bestand",
      "factuur",
      "anhang",
      "datei",
      "rechnung",
      "adjunto",
      "archivo",
      "factura",
      "piècejointe",
      "fichier",
      "facture",
    ],
  },
];

/**
 * What a workflow takes in to start from an email, as its draft's `args`
 * write it: fields `emailValues` fill in by name. Not every email has an
 * attachment, so that one may be left out.
 */
export const emailFields = {
  sender: { kind: "string" },
  subject: { kind: "string" },
  message: { kind: "string" },
  attachment: { kind: "file", optional: true },
} as const;

/** Where an email fills in each of `emailFields`. */
export const emailFieldsMapping: InputMapping = {
  fields: {
    sender: "/from/address",
    subject: "/subject",
    message: "/text",
    attachment: "/attachments/0/file",
  },
  defaults: {},
};

/** What a new message in a connected mailbox holds (connect's `mailReceived`). */
const mailValues: readonly EventValue[] = [
  {
    pointer: "/payload/subject",
    label: msg`Subject`,
    kind: "text",
    names: subjectNames,
  },
  {
    pointer: "/payload/from/address",
    label: msg`Sender’s email address`,
    kind: "text",
    names: senderNames,
  },
  {
    pointer: "/payload/from/name",
    label: msg`Sender’s name`,
    kind: "text",
    names: senderNameNames,
  },
  {
    pointer: "/payload/receivedAt",
    label: msg`Date received`,
    kind: "text",
    names: dateNames,
  },
  {
    pointer: "/payload/mailbox",
    label: msg`Mailbox`,
    kind: "text",
    names: ["mailbox"],
  },
  {
    pointer: "/payload/id",
    label: msg`Message reference`,
    kind: "text",
    names: ["id", "messageid", "message"],
  },
];

/** What a new file in a connected drive holds. */
const fileValues: readonly EventValue[] = [
  {
    pointer: "/payload/name",
    label: msg`File name`,
    kind: "text",
    names: ["name", "filename", "title"],
  },
  {
    pointer: "/payload/webUrl",
    label: msg`Link to the file`,
    kind: "text",
    names: ["url", "link", "weburl", "fileurl"],
  },
  {
    pointer: "/payload/createdAt",
    label: msg`Date created`,
    kind: "text",
    names: ["date", "createdat", "created"],
  },
  {
    pointer: "/payload/size",
    label: msg`File size in bytes`,
    kind: "number",
    names: ["size", "filesize"],
  },
  {
    pointer: "/payload/mimeType",
    label: msg`File type`,
    kind: "text",
    names: ["type", "mimetype", "filetype"],
  },
  {
    pointer: "/payload/id",
    label: msg`File reference`,
    kind: "text",
    names: ["id", "fileid", "file"],
  },
  {
    pointer: "/payload/drive",
    label: msg`Drive reference`,
    kind: "text",
    names: ["drive", "driveid"],
  },
];

const attachmentsFlag: EventValue = {
  pointer: "/payload/hasAttachments",
  label: msg`Has attachments`,
  kind: "yes",
  names: ["hasattachments"],
};

/** The values of each event the release's own connections report (`ownEventTypes`). */
const ownValues: Readonly<Partial<Record<string, readonly EventValue[]>>> = {
  "m365.mail.received": [...mailValues, attachmentsFlag],
  "google.mail.received": mailValues,
  "m365.file.created": fileValues,
  "google.file.created": fileValues,
};

/** What the event of type `type` is known to hold: nothing for a connector's own. */
export const eventValuesOf = (type: string): readonly EventValue[] =>
  Object.hasOwn(ownValues, type) ? (ownValues[type] ?? []) : [];

/** Whether the event of type `type` tells of an email without its message, as a mailbox's does. */
export const lacksMessage = (type: string): boolean =>
  eventValuesOf(type).some(({ pointer }) => pointer === "/payload/subject");

/**
 * Whether a field of `shape` can take a value of `kind`. A file is known by
 * its reference alone, and the list of attachments by what each says of
 * itself: any other object or list would be refused as the run starts.
 */
const takes = (shape: SampleShape, kind: EventValue["kind"]): boolean => {
  switch (shape.kind) {
    case "any": {
      return true;
    }
    case "text":
    case "date": {
      return kind === "text";
    }
    case "group": {
      return (
        kind === "file" &&
        shape.fields.length === 1 &&
        shape.fields[0]?.name === "id"
      );
    }
    case "list": {
      return (
        kind === "list" &&
        (shape.item.kind === "any" ||
          (shape.item.kind === "group" &&
            shape.item.fields.some(({ name }) => name === "filename")))
      );
    }
    case "number":
    case "yes": {
      return kind === shape.kind;
    }
    case "choice":
    case "fixed":
    case "money":
    case "person": {
      return false;
    }
    default: {
      return shape satisfies never;
    }
  }
};

/**
 * Whether nothing that arrives can be what `shape` asks for: none of it
 * names one of the company's people, and its dates are moments kept as
 * text, never a day alone or milliseconds.
 */
const onlyPicked = (shape: SampleShape): boolean =>
  asksPerson(shape) || (shape.kind === "date" && shape.as !== "moment");

/** The values among `values` that `ask` can take. */
export const valuesFor = (
  { shape }: Ask,
  values: readonly EventValue[]
): EventValue[] =>
  onlyPicked(shape) ? [] : values.filter(({ kind }) => takes(shape, kind));

/** Where one of the workflow's fields gets its value from. */
export type Source =
  | { from: "value"; pointer: string; fallback?: unknown }
  /** A value by its name in the event, `deal.title`, or an existing pointer kept until edited. */
  | { from: "named"; name: string; pointer?: string; fallback?: unknown }
  /** The same for every run. */
  | { from: "fixed"; draft: SampleDraft }
  | { from: "nothing" };

/** What a builder picked, by field; a field not picked yet has its `firstSource`. */
export type Sources = Readonly<Record<string, Source>>;

/**
 * The value that is `ask`'s without asking: the one its name says, else the
 * one file there is for a field that takes a file.
 */
export const matchOf = (
  ask: Ask,
  values: readonly EventValue[]
): EventValue | undefined => {
  const plain = ask.name
    .normalize("NFC")
    .replaceAll(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase();
  const fits = valuesFor(ask, values);
  const files = fits.filter(({ kind }) => kind === "file");
  return (
    fits.find(({ names }) => names.includes(plain)) ??
    (ask.shape.kind === "group" && files.length === 1 ? files[0] : undefined)
  );
};

/** What a field takes until its builder picks: the value that is its own, else nothing if it may. */
export const firstSource = (
  ask: Ask,
  values: readonly EventValue[]
): Source | undefined => {
  const found = matchOf(ask, values);
  if (found !== undefined) {
    return { from: "value", pointer: found.pointer };
  }
  return ask.required ? undefined : { from: "nothing" };
};

/** A value's name in the event as the JSON Pointer core reads: `deal.title` in `root`. */
const pointerOfName = (name: string, root: string): string =>
  `${root}/${name
    .trim()
    .split(".")
    .map((part) => part.trim().replaceAll("~", "~0").replaceAll("/", "~1"))
    .join("/")}`;

/** The mapping `sources` make of `asks`, or the field that still needs a source. */
export const mappingOf = (
  asks: readonly Ask[],
  sources: Sources,
  values: readonly EventValue[],
  /** Where an event's own values stand: `/payload`, or "" for an email. */
  root: string
): { ok: true; mapping: InputMapping } | { ok: false; fault: SampleFault } => {
  const fields: InputMapping["fields"] = {};
  const defaults: Record<string, unknown> = {};
  for (const ask of asks) {
    const { name } = ask;
    const source = sources[name] ?? firstSource(ask, values);
    const missing: SampleFault = { path: [name], problem: "missing" };
    if (source === undefined) {
      return { ok: false, fault: missing };
    }
    if (source.from === "value") {
      fields[name] = source.pointer;
      if (source.fallback !== undefined) {
        defaults[name] = source.fallback;
      }
    } else if (source.from === "named") {
      if (source.pointer === undefined) {
        if (source.name.split(".").some((part) => part.trim() === "")) {
          return { ok: false, fault: missing };
        }
        fields[name] = pointerOfName(source.name, root);
      } else {
        fields[name] = source.pointer;
      }
      if (source.fallback !== undefined) {
        defaults[name] = source.fallback;
      }
    } else if (source.from === "fixed") {
      const read = sampleOf(ask.shape, source.draft, [name]);
      if (!read.ok || (ask.shape.kind === "text" && read.value === "")) {
        return {
          ok: false,
          fault: read.ok ? missing : { path: read.path, problem: read.problem },
        };
      }
      defaults[name] = read.value;
    }
  }
  return {
    ok: true,
    // SAFETY: `sampleOf` makes plain JSON, and core checks the mapping again.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    mapping: { fields, defaults: defaults as InputMapping["defaults"] },
  };
};

/** The name of the value `pointer` reads, as its builder typed it (`pointerOfName`). */
const nameOfPointer = (pointer: string, root: string): string =>
  (pointer.startsWith(`${root}/`) ? pointer.slice(root.length) : pointer)
    .slice(1)
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    .join(".");

/**
 * What a trigger's kept `mapping` says of `asks`, to change it: a field it
 * fills in from nothing stays so where it may, and is still to choose where
 * it must be given (one its workflow asks for since). So is one whose value
 * it no longer takes, as its kind changed.
 */
export const sourcesOf = (
  mapping: InputMapping,
  asks: readonly Ask[],
  values: readonly EventValue[],
  root: string
): Sources =>
  Object.fromEntries(
    asks.flatMap((ask): [string, Source][] => {
      const { name, shape } = ask;
      const nothing: [string, Source][] = ask.required
        ? []
        : [[name, { from: "nothing" }]];
      if (Object.hasOwn(mapping.fields, name)) {
        const pointer = mapping.fields[name] ?? "";
        const fallback = Object.hasOwn(mapping.defaults, name)
          ? { fallback: mapping.defaults[name] }
          : {};
        const value = values.find((each) => each.pointer === pointer);
        if (value === undefined) {
          const named = nameOfPointer(pointer, root);
          return [[name, { from: "named", name: named, pointer, ...fallback }]];
        }
        return valuesFor(ask, [value]).length > 0
          ? [[name, { from: "value", pointer, ...fallback }]]
          : nothing;
      }
      const draft = Object.hasOwn(mapping.defaults, name)
        ? draftOf(shape, mapping.defaults[name])
        : undefined;
      return draft === undefined ? nothing : [[name, { from: "fixed", draft }]];
    })
  );

/** What a schedule's kept `input` says of `args`, to change it: what no longer fits is left to fill in. */
export const fixedInputFrom = (
  args: Record<string, unknown> | null,
  input: unknown
): FixedInput => {
  const shape = fixedShapeOf(args);
  const given = isRecord(input) ? input : {};
  const people = Object.fromEntries(
    (asksOf(args) ?? []).flatMap(({ name, person }) => {
      const picked = given[name];
      return person && typeof picked === "string" ? [[name, picked]] : [];
    })
  );
  const blank = blankOf(shape);
  if (
    shape.kind !== "group" ||
    typeof blank !== "object" ||
    blank.kind !== "group"
  ) {
    return { draft: draftOf(shape, input) ?? blank, people };
  }
  // Field by field, so one that changed leaves the others as they were.
  const fields = { ...blank.fields };
  for (const { name, shape: field } of shape.fields) {
    if (!Object.hasOwn(given, name)) {
      continue;
    }
    if (given[name] === null && field.spare === "null") {
      continue;
    }
    const draft = draftOf(field, given[name]);
    if (draft !== undefined) {
      fields[name] = draft;
    }
  }
  return { draft: { kind: "group", fields }, people };
};

/** What of `args` a trigger's configuration doesn't meet, by name. */
export interface Unmet {
  /** Must be given, and nothing fills it in. */
  missing: string[];
  /** Filled in, though the workflow takes no such thing. */
  surplus: string[];
  /** Filled in with a value of another kind than it takes. */
  unfit: string[];
}

/** Whether a field of `shape` takes `value`, the same for every run. */
const takesFixed = (shape: SampleShape, value: unknown): boolean => {
  if (value === null && shape.nullable === true) {
    return true;
  }
  if (shape.kind === "fixed") {
    return value === shape.value;
  }
  const draft = draftOf(shape, value);
  return draft !== undefined && sampleOf(shape, draft).ok;
};

/** What a trigger gives each field: a fixed value, or where in what arrives it is read. */
const givenBy = (
  trigger: TriggerConfig
): {
  fixed: Readonly<Record<string, unknown>>;
  pointers: Readonly<Record<string, string>>;
  values: readonly EventValue[];
} => {
  const { kind, config } = trigger;
  if (kind === "webhook" || config === null) {
    return { fixed: {}, pointers: {}, values: [] };
  }
  if (kind === "schedule") {
    return {
      fixed: isRecord(config.input) ? config.input : {},
      pointers: {},
      values: [],
    };
  }
  return {
    fixed: config.input.defaults,
    pointers: config.input.fields,
    values: kind === "email" ? emailValues : eventValuesOf(config.event),
  };
};

/**
 * Whether what `given` gives `ask` is of a kind it takes. A value no list of
 * ours has (a connector's own, one named by hand) says nothing of its kind,
 * so it is taken to fit.
 */
const fitsAsk = (ask: Ask, given: ReturnType<typeof givenBy>): boolean => {
  if (Object.hasOwn(given.pointers, ask.name)) {
    const pointer = given.pointers[ask.name];
    const value = given.values.find((each) => each.pointer === pointer);
    return value === undefined || valuesFor(ask, [value]).length > 0;
  }
  return (
    !Object.hasOwn(given.fixed, ask.name) ||
    takesFixed(ask.shape, given.fixed[ask.name])
  );
};

/**
 * What of `args` `trigger` doesn't meet, so its starts would be refused, by
 * the live version or by the draft once it is published: nothing for a
 * webhook, whose event is its input as it comes, for a trigger whose
 * configuration wasn't kept, and for `args` that name no fields.
 */
export const unmetBy = (
  trigger: TriggerConfig,
  args: Record<string, unknown> | null
): Unmet => {
  const asks = asksOf(args);
  if (
    trigger.kind === "webhook" ||
    trigger.config === null ||
    asks === undefined
  ) {
    return { missing: [], surplus: [], unfit: [] };
  }
  const given = givenBy(trigger);
  const names = Object.keys({ ...given.fixed, ...given.pointers });
  const taken = new Set(asks.map(({ name }) => name));
  return {
    missing: asks
      .filter(({ name, required }) => required && !names.includes(name))
      .map(({ name }) => name),
    surplus: names.filter((name) => !taken.has(name)),
    unfit: asks.filter((ask) => !fitsAsk(ask, given)).map(({ name }) => name),
  };
};

/** Whether `unmet` names anything. */
export const isUnmet = ({ missing, surplus, unfit }: Unmet): boolean =>
  missing.length > 0 || surplus.length > 0 || unfit.length > 0;
