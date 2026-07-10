import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api, type ApiError, type AuthUser } from "../lib/api.ts";
import { Login } from "./Login.tsx";

type Status = "loading" | "local" | "unauthenticated" | AuthUser;

/**
 * Decides between three states by calling GET /api/auth/me once at boot:
 * 404 (route doesn't exist) → local/token mode, render the app unchanged;
 * 401 → team mode, no session yet → Login; 200 → team mode, logged in →
 * the app with a thin identity bar on top. Local-mode users see zero change.
 */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<Status>("loading");

  const check = useCallback(() => {
    api.auth
      .me()
      .then((u) => setStatus(u))
      .catch((e: ApiError) => setStatus(e.code === "PGX_UNAUTHORIZED" ? "unauthenticated" : "local"));
  }, []);

  useEffect(check, [check]);

  if (status === "loading") return null;
  if (status === "unauthenticated") return <Login onLogin={check} />;
  if (status === "local") return <>{children}</>;

  const logout = () => api.auth.logout().finally(() => setStatus("unauthenticated"));
  return (
    <>
      <div className="flex items-center gap-2 border-b px-3 py-1 text-xs text-muted-foreground">
        <span>
          Signed in as <b>{status.username}</b> ({status.role})
        </span>
        <Button size="sm" variant="ghost" className="ml-auto h-6 px-2" onClick={logout}>
          Log out
        </Button>
      </div>
      {children}
    </>
  );
}
