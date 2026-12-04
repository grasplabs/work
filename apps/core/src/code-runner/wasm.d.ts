/** The interpreter the runner's isolate loads beside it, compiled as it loads. */
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
