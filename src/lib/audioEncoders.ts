let aacLoadPromise: Promise<boolean> | null = null;
let aacRegistered = false;

export function isAacWasmRegistered(): boolean {
  return aacRegistered;
}

/**
 * Lazily loads and registers Mediabunny's WASM AAC-LC encoder exactly once.
 * Only called when native WebCodecs cannot encode any compatible audio codec.
 */
export function ensureAacWasmEncoder(): Promise<boolean> {
  if (aacRegistered) return Promise.resolve(true);
  if (aacLoadPromise) return aacLoadPromise;

  aacLoadPromise = (async () => {
    try {
      const mod = await import('@mediabunny/aac-encoder');
      if (typeof mod.registerAacEncoder === 'function') {
        mod.registerAacEncoder();
        aacRegistered = true;
        return true;
      }
      return false;
    } catch {
      aacLoadPromise = null;
      return false;
    }
  })();

  return aacLoadPromise;
}
