/** An operation a files binding declares. */
export type FilesOperation = "upload" | "read" | "attach" | "delete";

/** The operations a files binding may declare. */
export const filesOperations: readonly FilesOperation[] = [
  "upload",
  "read",
  "attach",
  "delete",
];

/** A generated reference to a files binding: its alias and operations. */
export interface FilesReference<
  Alias extends string = string,
  Operations extends readonly FilesOperation[] = readonly FilesOperation[],
> {
  readonly kind: "files";
  readonly alias: Alias;
  readonly operations: Operations;
}

/** A generated reference to a links binding: its exact HTTPS origins. */
export interface LinksReference<
  Alias extends string = string,
  Origins extends readonly string[] = readonly string[],
> {
  readonly kind: "links";
  readonly alias: Alias;
  readonly origins: Origins;
}
