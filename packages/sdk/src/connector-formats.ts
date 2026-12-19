/**
 * Read HTML, XML, ZIP files and email from a connector. Import only the
 * helpers you need. Connectors that skip this module avoid loading its
 * parsers.
 *
 * @module
 */

export {
  htmlNamespace,
  isMessageId,
  mimeMessage,
  readHtml,
  readXml,
  unzip,
  zip,
} from "@grasp-os/runtime/connector/formats";
export {
  addressesOf,
  mailboxOf,
} from "@grasp-os/runtime/connector/mail-addresses";
export type {
  HtmlDocument,
  HtmlElement,
  HtmlNode,
  XmlAttribute,
  XmlElement,
  XmlReading,
  ZipEntry,
} from "@grasp-os/runtime/connector/formats";
