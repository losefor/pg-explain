---
"pgexplain": minor
---

Studio server: per-session bearer auth on every `/api` request, a host allowlist (DNS-rebinding) and Origin check (CSRF), strict CSP plus nosniff/DENY/no-referrer/COOP headers, and a path-traversal fix in static file serving.

Credentials: saved connection passwords now go to the OS keychain (optional dependency, with a 0700/0600 file fallback and an actionable `PGX_KEYCHAIN_UNAVAILABLE` diagnostic when a keychain reference can't be resolved); existing plaintext rows migrate automatically on startup.

CI/supply chain: `pnpm audit` gate, a CodeQL workflow, and all GitHub Actions pinned by commit SHA.
