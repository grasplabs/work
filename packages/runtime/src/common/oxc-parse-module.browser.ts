// oxc-parse.wasm compiled, in a browser (the web app's workflow editor,
// which reads a draft's expressions as the check does): the bundler
// copies the file beside the app's own and the module compiles it as it
// loads, as a browser compiles nothing this size synchronously. The
// frontend's policy lets WebAssembly compile ('wasm-unsafe-eval').
const response = await fetch(new URL("oxc-parse.wasm", import.meta.url));
if (!response.ok) {
  throw new Error(
    `oxc-parse.wasm couldn't be fetched (HTTP ${response.status}): load the page again.`
  );
}

export default await WebAssembly.compile(await response.arrayBuffer());
