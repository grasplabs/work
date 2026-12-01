// `@grasp-os/sdk/connector/formats`: how a connector reads standard
// formats, HTML, XML and zip archives, with conformant parsers.
// Re-exported by name from @grasp-os/runtime, which implements it. An
// entry apart from `@grasp-os/sdk/connector`, so only a connector that
// imports it carries the parsers into its isolate.

export {
  htmlNamespace,
  readHtml,
  readXml,
  unzip,
  zip,
} from "@grasp-os/runtime/connector/formats";
export type {
  HtmlDocument,
  HtmlElement,
  HtmlNode,
  XmlAttribute,
  XmlElement,
  XmlReading,
  ZipEntry,
} from "@grasp-os/runtime/connector/formats";
