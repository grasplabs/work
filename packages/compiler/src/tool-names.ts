import { isNeverTool, ruledDeclaration } from "@grasp-os/runtime/connector";
import type { DeclaredMail, RuledRoute } from "@grasp-os/runtime/connector";
import {
  isNamePart,
  isVersion,
  nameMaxLength,
  standardActions,
  standardRouteName,
} from "@grasp-os/runtime/connector/names";
import type { NamingRoute, RouteName } from "@grasp-os/runtime/connector/names";
import { isImplicitAction } from "@grasp-os/runtime/host";
import type { Json } from "@grasp-os/shared/json";

// How a connector's tool is named: from its route, never by choice (the
// mirror rule, GRA-2319). A tool is one route of the vendor's API, and its
// name follows from that route, so two connectors for one API, written
// apart, name their tools alike:
//
// - The family is the route's collection: its literal segments, joined by
//   dots (`GET /deals/{id}/followers` is the family `deals.followers`). A
//   route is a path under the API's base path (`/api/v2`), which the
//   connector declares once and its HTTP client puts in front of every
//   route, so a version or an `/api` prefix never names a tool. A version
//   segment left in a path (`/gmail/v1/users`, where one connector reaches
//   several APIs, each with its own version) names none either.
// - The action is `list` for GET on a collection that answers a page, `get`
//   for GET on an item, `create` for POST on a collection, `update` for
//   PATCH or PUT on an item. No route is a DELETE. A route ends on an item
//   when its last segment is a parameter.
// - Where the vendor's spec names the operation by the route's last
//   literal, that literal is no collection but the operation: it is the
//   action, and the literals before it are the family. Its operation name
//   is the literal, or ends in it after a dot. Google names
//   `/gmail/v1/users/{userId}/messages/send` `gmail.users.messages.send`
//   and Graph names `/users/{id}/sendMail` `users.user.sendMail`, so they
//   are `gmail.users.messages.send` and `users.sendMail`. Without a spec, a
//   POST there can't be told from a create (`POST /deals/{id}/followers`),
//   and is one. Only the literal names the tool, never the rest of the
//   vendor's name, which no rule reads alike across vendors. It names only
//   a route the rest of the rule gives a standard action (a POST, or a GET
//   answering a page), never with a standard action's name or a member an
//   App can't list (`then`), and only where the tool rules class the tool
//   no lower by it than by its standard name: a vendor that names a
//   create by its collection (`chat.channels.messages` for
//   `POST /channels/{id}/messages`) leaves it `channels.messages.create`.
// - Any other route takes the vendor's operation name as its action. So do
//   two operations that would otherwise take the same name (PATCH and PUT
//   on one item), which only a spec can say.
//
// - A second tool on one route: where a vendor serves two things a
//   connector must keep apart on one route (Drive lists a shared drive's
//   files and a person's own on `GET /drive/v3/files`, one the company's
//   and one the person's own), one tool takes the route's name and each
//   other puts one part of its own before the action, saying what it
//   narrows the route to: `drive.files.list` and `drive.files.own.list`.
//   Only beside the tool that takes the route's name, only before a
//   standard action, and never with a standard action's name or a version
//   (`qualifiedBy`). And only where the tool rules, reading its input and
//   routes and whether it declares it only reads (a vendor's GET may
//   change something), class it by its name no lower than by the route's
//   (`classedNoLower`): the rules read words in a name, and a part can
//   change what they find (`events.draft.create` writes a draft, which
//   reaches none of its attendees; `comments.own.update` parts a comment
//   from the change that would send it; `access.own.update` pushes the
//   change out of the words that make it one Grasp never runs). A tool
//   declares the routes it sends and no other: none is declared for a
//   name.
//
// The generator names what it generates with this, and the mirror check
// holds every other tool to it.

/**
 * What the tool rules read of a tool besides its name and input
 * (`ruledDeclaration`): whether it declares that it only reads, its routes
 * as it sends them, and its mail.
 */
export interface RuledShape {
  /**
   * Whether it declares that it only reads, which its method doesn't say:
   * a vendor's GET may change something, and a read may be sent as a POST.
   */
  readonly readOnly: boolean;
  readonly routes: readonly RuledRoute[];
  readonly mail?: DeclaredMail;
}

/** The vendor's name for a route's operation, and its tool's `ruled` shape. */
interface VendorOperation {
  readonly operation: string;
  readonly ruled: RuledShape;
}

/** An input with no properties: the rules then read a name by itself. */
const noInput = { type: "object" };

/**
 * Whether the tool rules class a tool named `named` no
 * lower than one named `plain` (`ruledDeclaration` from the least a tool
 * may claim, as `ruled`, taking `input`): never run where that one is, and
 * no stricter in what it changes or whom it reaches. Whether it only reads
 * is what it declares (`RuledShape.readOnly`), never its method's guess.
 *
 * Naming by the vendor's operation reads no input, so a tool's name never
 * depends on its fields, which a tool held to its vendor's spec may
 * narrow. They read its mail, as a mail tool that only sorts its mailbox
 * writes no conversation, whatever its name's words, so its vendor's name
 * may class it no lower only with that mail. So a change to a tool's mail
 * can change its name, which the mirror check then refuses until the tool
 * is renamed. A second tool on one route is held with its input
 * (`qualifiedBy`).
 */
export const classedNoLower = (
  named: string,
  plain: string,
  { readOnly, routes, mail }: RuledShape,
  input: Json = noInput
): boolean => {
  const least = { readOnly, reach: "own" as const };
  const byNamed = ruledDeclaration(named, input, least, routes, mail);
  const byPlain = ruledDeclaration(plain, input, least, routes, mail);
  return (
    (!isNeverTool(plain) || isNeverTool(named)) &&
    (byPlain.readOnly || !byNamed.readOnly) &&
    (byPlain.reach !== "others" || byNamed.reach === "others")
  );
};

/**
 * The part a tool named `name` puts before `action` in the route's name,
 * `family.action`, as a second tool on that route may (the rule above):
 * one part, before a standard action, itself no standard action's name
 * and no version. Undefined for any other name. Whether another tool
 * takes the route's name, and whether the part classes the tool lower
 * (`classedNoLower`, with its input), is the mirror check's to say.
 */
export const qualifiedBy = (
  name: string,
  { family, action }: { family: string; action: string }
): string | undefined => {
  const start = `${family}.`;
  const end = `.${action}`;
  const part =
    name.startsWith(start) && name.endsWith(end)
      ? name.slice(start.length, name.length - end.length)
      : "";
  return standardActions.has(action) &&
    isNamePart(part) &&
    !standardActions.has(part) &&
    !isVersion(part) &&
    name.length <= nameMaxLength
    ? part
    : undefined;
};

/** A spec can qualify a standard action with its vendor operation. */
export const routeName = (
  route: NamingRoute,
  pages: boolean,
  vendor?: VendorOperation
): RouteName => {
  // Google's discovery document calls this POST a query. Its route
  // reads availability and creates no calendar resource.
  if (
    route.method === "POST" &&
    route.path === "/calendar/v3/freeBusy" &&
    vendor?.operation === "calendar.freebusy.query" &&
    vendor.ruled.readOnly
  ) {
    return { family: "calendar.freebusy", action: "query" };
  }
  const plain = standardRouteName(route, pages);
  if ("problem" in plain) {
    return plain;
  }
  const { action } = plain;
  const family = plain.family.split(".");
  const last = route.segments.at(-1);
  const literal = last?.kind === "literal" ? last.text : undefined;
  if (
    vendor === undefined ||
    action === undefined ||
    literal === undefined ||
    isVersion(literal) ||
    family.length < 2 ||
    standardActions.has(literal) ||
    isImplicitAction(literal) ||
    (vendor.operation !== literal && !vendor.operation.endsWith(`.${literal}`))
  ) {
    return plain;
  }
  const named = { family: family.slice(0, -1).join("."), action: literal };
  return classedNoLower(
    `${named.family}.${literal}`,
    `${plain.family}.${action}`,
    vendor.ruled
  )
    ? named
    : plain;
};
