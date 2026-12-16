/** Both the sandbox and core independently enforce this UTF-8 output limit. */
export const markdownMaxBytes = 1024 * 1024;

/** Strip a UTF-8 byte order mark. Other encodings need the sandbox's fallback. */
export const strictUtf8 = (bytes: Uint8Array): string | undefined => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      bytes
    );
  } catch {
    return undefined;
  }
};
