/**
 * OS-keychain storage for saved connection passwords (macOS Keychain, Windows
 * Credential Manager, Linux Secret Service) via the optional @napi-rs/keyring
 * dependency — same lazy-optional pattern as the pg driver in db/client.ts.
 * When the module is missing or the platform store is unusable (headless Linux
 * without a Secret Service daemon), callers fall back to the SQLite column.
 */

const SERVICE = "pgexplain";

export interface Credentials {
  /** The password for a connection id, or null if none is stored. */
  get(id: string): string | null;
  /** Store/replace the password. Throws when the platform store rejects it. */
  set(id: string, password: string): void;
  delete(id: string): boolean;
}

/**
 * Load the OS keychain backend, or null to use file storage. Null when:
 * PGEXPLAIN_NO_KEYCHAIN is set, the optional module isn't installed, or a
 * probe read fails (the module loads fine on headless Linux but every
 * operation throws without a secrets daemon — the probe is the real check).
 */
export async function loadKeychain(): Promise<Credentials | null> {
  if (process.env.PGEXPLAIN_NO_KEYCHAIN) return null;
  try {
    const { Entry } = await import("@napi-rs/keyring");
    const entryFor = (id: string): InstanceType<typeof Entry> => new Entry(SERVICE, id);
    entryFor("__pgexplain_probe__").getPassword(); // throws if the store is unusable
    return {
      get: (id) => {
        try {
          return entryFor(id).getPassword();
        } catch {
          return null; // NoEntry surfaces as a throw on some platforms
        }
      },
      set: (id, password) => entryFor(id).setPassword(password),
      delete: (id) => {
        try {
          return entryFor(id).deleteCredential();
        } catch {
          return false;
        }
      },
    };
  } catch {
    return null;
  }
}
