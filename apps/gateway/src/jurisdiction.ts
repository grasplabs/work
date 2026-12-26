/** Where the gateway's objects live. */
export interface JurisdictionEnv {
  /**
   * `none` where workerd runs the gateway (its tests): workerd has no
   * jurisdictions. Never set in wrangler.jsonc, so on Cloudflare every
   * object is in the EU.
   */
  DURABLE_OBJECT_JURISDICTION?: string;
}

/** `namespace`, its objects in the EU. */
export const inEu = <T extends Rpc.DurableObjectBranded | undefined>(
  env: JurisdictionEnv,
  namespace: DurableObjectNamespace<T>
): DurableObjectNamespace<T> =>
  env.DURABLE_OBJECT_JURISDICTION === "none"
    ? namespace
    : namespace.jurisdiction("eu");
