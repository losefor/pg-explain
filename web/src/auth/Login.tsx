import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, type ApiError } from "../lib/api.ts";

/** Team-mode login screen: shown only when GET /api/auth/me returns 401 (a
 *  user account exists but this browser has no session yet). */
export function Login({ onLogin }: { onLogin: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.auth.login(username, password);
      onLogin();
    } catch (e) {
      setErr((e as ApiError).title ?? "Login failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-screen flex items-center justify-center">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-lg border p-6" style={{ background: "var(--card)" }}>
        <div>
          <div className="font-semibold text-lg">pgexplain studio</div>
          <div className="text-sm text-muted-foreground">Sign in to continue</div>
        </div>
        {err && (
          <div className="text-sm rounded border-l-4 p-2" style={{ borderColor: "var(--sev-error)" }}>
            {err}
          </div>
        )}
        <div className="space-y-2">
          <Input
            autoFocus
            placeholder="Username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
          />
          <Input
            type="password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </div>
        <Button type="submit" className="w-full" disabled={busy || !username || !password}>
          {busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </div>
  );
}
