// sevdesk, accounting software, through its REST API: its reads alone. The
// tools are generated (tools.gen.ts) from the vendor's public spec beside
// this file, trimmed first of what the generator never reads and this
// public repository keeps out: every `example` and `examples` (one is a
// signed storage address, another an API token) and `info`'s
// `description`. From the repo's root, the trim, then the generator:
//
//   node --input-type=module -e '
//     import { readFileSync, writeFileSync } from "node:fs";
//     import { parseDocument, visit } from "yaml";
//     const [from, to] = process.argv.slice(1);
//     const doc = parseDocument(readFileSync(from, "utf-8"));
//     doc.deleteIn(["info", "description"]);
//     visit(doc, {
//       Pair: (_, { key }, path) =>
//         ["example", "examples"].includes(key?.value) &&
//         path.at(-2)?.key?.value !== "properties"
//           ? visit.REMOVE
//           : undefined,
//     });
//     writeFileSync(to, doc.toString());
//   ' <the spec> <the trimmed copy>
//
//   node scripts/connectors/connector-openapi.ts packages/connectors/sevdesk/src \
//     https://api.sevdesk.de/openapi.yaml --file <the trimmed copy> \
//     --reach company --methods GET \
//     --list objects --offset offset --limit limit --most 1000 --every-list
//
// The spec documents its paging once, for its collections: an offset and
// a limit of at most 1000 items. Two lists declare them too (an order's
// positions and discounts), and are paged by them; every collection, which
// declares neither, is given them. The other GETs that answer a list are
// left out (`unpaged`).
// Each company's administrator has one API token, sent as it is in the
// Authorization header.
import { auth, defineConnector } from "@grasp-os/sdk/connector";
import type { ConnectorTool } from "@grasp-os/sdk/connector";

import { base, hosts, openapi, signIn, tools } from "./tools.gen.ts";

/**
 * The GETs that do more than read, left out: printing or rendering a
 * credit note or an order marks it sent (an order's is committed too);
 * a DATEV export may lock what it exports, and starts a job, as asking for
 * its progress makes a hash; and the next customer number is there to
 * create a contact. With them go the reads that only follow an export job,
 * and the check whether a customer number is free, which only serves
 * creating a contact, and whose generated name is longer than a tool's
 * may be.
 */
const notReads: ReadonlySet<string> = new Set([
  "CreditNote.sendByWithRender.sendCreditNoteByPrinting",
  "CreditNote.getPdf.creditNoteGetPdf",
  "Order.getPdf.orderGetPdf",
  "Export.datevCSV.list",
  "Export.createDatevCsvZipExportJob.exportDatevCSV",
  "Export.createDatevXmlZipExportJob.exportDatevXML",
  "Progress.generateDownloadHash",
  "Progress.getProgress",
  "ExportJob.jobDownloadInfo",
  "Contact.Factory.getNextCustomerNumber.getNextCustomerNumber",
  "Contact.Mapper.checkCustomerNumberAvailability.contactCustomerNumberAvailabilityCheck",
]);

/**
 * The GETs that answer a list but aren't one of the collections the spec
 * says take an offset and a limit, left out: paged by the generator though
 * the vendor declares no paging for them. Were the vendor to ignore the two
 * there, a page that holds as many items as were asked for would say there
 * is a next one, and each next page would answer the same items again.
 */
const unpaged: ReadonlySet<string> = new Set([
  "Contact.Factory.findContactsByCustomFieldValue",
  "Textparser.fetchDictionaryEntriesByType.list",
  "Order.getRelatedObjects",
  "ReceiptGuidance.forAllAccounts",
  "ReceiptGuidance.forAccountNumber",
  "ReceiptGuidance.forRevenue",
  "ReceiptGuidance.forExpense",
]);

const leftOut: ReadonlySet<string> = new Set([...notReads, ...unpaged]);

const generated = Object.getOwnPropertyDescriptors(tools);
for (const name of leftOut) {
  if (!Object.hasOwn(generated, name)) {
    throw new Error(
      `${name} isn't a generated tool: regenerated, it is named otherwise`
    );
  }
}

/** Every generated tool but those, each still built only when used. */
const reads: Readonly<Record<string, ConnectorTool>> = Object.defineProperties(
  {},
  Object.fromEntries(
    Object.entries(generated).filter(([name]) => !leftOut.has(name))
  )
);

export default defineConnector({
  id: "sevdesk",
  name: "sevdesk",
  domain: "sevdesk.de",
  catalog: { category: "Finance and accounting", tags: ["Accounting"] },
  hosts,
  base,
  openapi,
  auth: auth.apiKey({
    ...signIn,
    // No call names whose token it is. Every company has the check
    // account each sevdesk setup comes with, and each object names the
    // company it belongs to.
    account: {
      url: "https://my.sevdesk.de/api/v1/CheckAccount?limit=1",
      id: "/objects/0/sevClient/id",
    },
  }),
  tools: reads,
});
