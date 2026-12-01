// The kit's types as one blob of UTF-8, as the type checker's isolate is
// loaded with it: a data module, its bytes as they are.
declare module "*.bin" {
  const bytes: ArrayBuffer;
  export default bytes;
}
