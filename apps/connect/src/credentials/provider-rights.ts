import { companyToolClasses } from "@grasp-os/shared/company-tool-classes";
import type { CompanyToolClass } from "@grasp-os/shared/company-tool-classes";
import { defaultToolClassAudiences } from "@grasp-os/shared/tool-classes";

import { appRecords } from "../connectors/bundled-connectors.ts";
import type { AppRecord } from "../connectors/bundled-connectors.ts";

// What a connector's own sign-in with `rights` (the suites', Microsoft
// 365's and Google Workspace's) is asked for, by the classes a company
// turned on (GRA-717, GRA-756): least privilege at any breadth. A consent
// asks only the rights of the classes on for anyone in the company, a
// connection's tokens keep the rights they were granted
// (`connection_tokens.granted_scopes`), and turning a class on asks the
// connections that lack its rights to connect again, in place
// (`requireClassRights`). The ways it can fail, which the tests start
// from: a consent asks a right no class that is on needs (sending mail
// while Reach others is off, reading Teams chats while Read others' words
// is off); a class turned on runs on a grant that lacks its rights, and
// fails at the provider instead of asking the person; a right read with
// another's case or prefix counts as missing, or one that isn't granted
// counts as held.
//
// Each sign-in says which class asks which right itself (`rights`,
// runtime/connector's sign-in.ts).

/**
 * A right as compared: lower case, without `prefix` (a provider's
 * `scopePrefix`) at its start.
 */
export const rightKey = (right: string, prefix = ""): string => {
  const key = right.toLowerCase();
  const start = prefix.toLowerCase();
  return start !== "" && key.startsWith(start) ? key.slice(start.length) : key;
};

/** How a connector's sign-in is asked by class. */
interface SuiteRights {
  /** Asked whatever is on. */
  signIn: readonly string[];
  classRights: Readonly<Record<CompanyToolClass, readonly string[]>>;
  /** The rights each right takes in, besides itself, by key. */
  implied: Readonly<Record<string, readonly string[]>>;
  /** Asked besides the classes' while a shared mailbox is pointed at. */
  sharedMailbox: (classes: readonly CompanyToolClass[]) => readonly string[];
  /** What a token answer may put before a right (`rightKey`). */
  scopePrefix?: string;
}

/** How a connector's own sign-in asks by class, if it says (`rights`). */
const declaredSuite = ({ signIn }: AppRecord): SuiteRights | undefined => {
  if (signIn.kind !== "oauth2" || signIn.rights === undefined) {
    return undefined;
  }
  const { rights, scopePrefix } = signIn;
  const key = (right: string): string => rightKey(right, scopePrefix);
  return {
    signIn: rights.signIn,
    classRights: rights.classes,
    implied: Object.fromEntries(
      Object.entries(rights.implied ?? {}).map(([right, takesIn]) => [
        key(right),
        takesIn.map(key),
      ])
    ),
    sharedMailbox: (classes) =>
      rights.sharedMailbox === undefined
        ? []
        : [
            ...rights.sharedMailbox.read,
            ...(classes.includes("reach-others")
              ? rights.sharedMailbox.reach
              : []),
          ],
    ...(scopePrefix === undefined ? {} : { scopePrefix }),
  };
};

/** The connectors' own sign-ins asked by class, by provider. */
const declared: ReadonlyMap<string, SuiteRights> = new Map(
  appRecords().flatMap((record) => {
    const suite = declaredSuite(record);
    return suite === undefined ? [] : [[record.provider, suite] as const];
  })
);

/** The providers whose connections are asked by class. */
export const classRightsProviders = [...declared.keys()];

/** The suite `provider` names, if it is asked by class. */
const suiteOf = (provider: string): SuiteRights | undefined =>
  declared.get(provider);

/**
 * What the right `key` takes in, by key. Own entries only: a token
 * answer names its rights, and `constructor` is no right.
 */
const takenIn = ({ implied }: SuiteRights, key: string): readonly string[] =>
  Object.hasOwn(implied, key) ? (implied[key] ?? []) : [];

/** `rights` with every one they take in, each by its key. */
const heldWith = (
  suite: SuiteRights,
  rights: Iterable<string>
): Set<string> => {
  const held = new Set<string>();
  for (const right of rights) {
    const key = rightKey(right, suite.scopePrefix);
    held.add(key);
    for (const each of takenIn(suite, key)) {
      held.add(each);
    }
  }
  return held;
};

/**
 * The rights to ask `suite` for, for `classes`, and shared mailboxes' with
 * `sharedMailbox`: the sign-in's and each class's, leaving out any another
 * of them takes in, in a stable order.
 */
const suiteRights = (
  suite: SuiteRights,
  classes: readonly CompanyToolClass[],
  sharedMailbox: boolean
): string[] => {
  const wanted = [
    ...suite.signIn,
    ...classes.flatMap((toolClass) => suite.classRights[toolClass]),
    ...(sharedMailbox ? suite.sharedMailbox(classes) : []),
  ];
  const unique = [
    ...new Map(wanted.map((each) => [rightKey(each, suite.scopePrefix), each])),
  ];
  return unique
    .filter(
      ([key]) =>
        !unique.some(
          ([other]) => other !== key && takenIn(suite, other).includes(key)
        )
    )
    .map(([, right]) => right);
};

/**
 * The classes on until an admin changes them, for a core that names none
 * (`StartConnection.classes`).
 */
export const classesOnByDefault: readonly CompanyToolClass[] =
  companyToolClasses.filter(
    (toolClass) => defaultToolClassAudiences[toolClass].who !== "nobody"
  );

/**
 * The rights a `provider` token's answer lists (`scope`), each by its key,
 * with every one they take in; undefined for a provider not asked by
 * class, whose rights take in none.
 */
export const rightsHeld = (
  provider: string,
  scope: string
): ReadonlySet<string> | undefined => {
  const suite = suiteOf(provider);
  return suite === undefined ? undefined : heldWith(suite, scope.split(" "));
};

/** The rights a token's answer lists (`scope`), each once. */
export const grantedRights = (scope: string | undefined): string[] | null =>
  scope === undefined ? null : [...new Set(scope.split(" "))];

/**
 * Whether a `provider` connection granted `granted` (a token answer's
 * `scope`; null for one whose answer named none, which holds nothing)
 * holds every right `classes` ask for, but the sign-in's: the provider's
 * answer may leave those out, or name them otherwise. A provider not
 * asked by class holds what it holds.
 */
export const holdsClassRights = (
  provider: string,
  granted: string | null,
  classes: readonly CompanyToolClass[],
  sharedMailbox = false
): boolean => {
  const suite = suiteOf(provider);
  if (suite === undefined) {
    return true;
  }
  const held = heldWith(suite, grantedRights(granted ?? undefined) ?? []);
  const key = (right: string): string => rightKey(right, suite.scopePrefix);
  const signInKeys = new Set(suite.signIn.map(key));
  return suiteRights(suite, classes, sharedMailbox)
    .map(key)
    .every((each) => signInKeys.has(each) || held.has(each));
};

/**
 * The rights a renewal of a suite's connection must keep: every one its
 * connector asks for by class or for a shared mailbox, by key, with what
 * each takes in, but the sign-in's, which an answer may leave out or name
 * otherwise (Google names `email` by a URI).
 */
const keptRights = (suite: SuiteRights): ReadonlySet<string> => {
  const signIn = new Set(
    suite.signIn.map((right) => rightKey(right, suite.scopePrefix))
  );
  const asked = heldWith(suite, suiteRights(suite, companyToolClasses, true));
  return new Set([...asked].filter((key) => !signIn.has(key)));
};

/**
 * The rights a token answer's `scope` names (as oauth-client.ts reads it:
 * one space between them, an empty or malformed answer as none), by key,
 * with what each takes in: in any order, case, prefix or number of times.
 * Undefined where the answer says nothing that can be read as a grant: no
 * `scope`, or one naming Microsoft's `.default`, which stands for
 * whatever was consented to and names no right (Entra's scopes-oidc page;
 * documented for requests only, so never taken for a grant of nothing).
 */
const grantSaid = (
  suite: SuiteRights,
  scope: string | undefined
): ReadonlySet<string> | undefined => {
  const rights = scope?.split(" ").filter((right) => right !== "") ?? [];
  if (
    rights.length === 0 ||
    rights.some((right) => rightKey(right, suite.scopePrefix) === ".default")
  ) {
    return undefined;
  }
  return heldWith(suite, rights);
};

/**
 * What of a `provider` connection's rights a renewal's answer (`renewed`,
 * its `scope`) no longer holds, of those its grant held before (`before`,
 * as kept), each by key: only rights its connector asks for by class or
 * for a shared mailbox, and a right still held through a wider one (as
 * the connector's `implied` says) counts as kept. Empty where nothing can
 * be told: a provider not asked by class, a grant connect didn't keep, or
 * an answer that names no grant (`grantSaid`).
 */
export const rightsLost = (
  provider: string,
  before: string | null,
  renewed: string | undefined
): string[] => {
  const suite = suiteOf(provider);
  const held =
    suite === undefined || before === null
      ? undefined
      : grantSaid(suite, before);
  const now = suite === undefined ? undefined : grantSaid(suite, renewed);
  if (suite === undefined || held === undefined || now === undefined) {
    return [];
  }
  const kept = keptRights(suite);
  return [...held].filter((key) => kept.has(key) && !now.has(key)).toSorted();
};

/**
 * The grant to keep from a renewal's answer (`renewed`, its `scope`) for a
 * `provider` connection granted `before`: the answer's, but where it says
 * nothing that can be read as a grant (`grantSaid`) for a suite, what was
 * kept before, so a blank answer or `.default` never stands for a grant
 * of nothing. A provider not asked by class keeps what its answer said,
 * or what it held.
 */
export const grantKept = (
  provider: string,
  before: string | null,
  renewed: string | undefined
): string | null => {
  const suite = suiteOf(provider);
  if (suite !== undefined && grantSaid(suite, renewed) === undefined) {
    return before;
  }
  return renewed ?? before;
};

/**
 * What `provider` asks for when the company has `classes` on, if it asks
 * by class: the suites' own connections only, not the read-only admin
 * connections that share their sign-in (the directory's, the
 * documents'), which ask for their own.
 */
export const rightsFor = (
  provider: string,
  classes: readonly CompanyToolClass[],
  sharedMailbox = false
): string[] | undefined => {
  const suite = suiteOf(provider);
  return suite === undefined
    ? undefined
    : suiteRights(suite, classes, sharedMailbox);
};
