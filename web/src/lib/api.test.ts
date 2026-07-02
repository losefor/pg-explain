import { beforeEach, describe, expect, it, vi } from "vitest";

const json = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("api auth", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    window.location.hash = "";
  });

  it("captures the token from the URL fragment and attaches it as a bearer header", async () => {
    window.location.hash = "#token=deadbeef0123";
    const fetchMock = vi.fn().mockResolvedValue(json({ app: "pgexplain" }, 200));
    vi.stubGlobal("fetch", fetchMock);

    const { api } = await import("./api.ts");
    await api.meta();

    expect(localStorage.getItem("pgexplain.token")).toBe("deadbeef0123");
    expect(window.location.hash).toBe(""); // stripped from the address bar
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer deadbeef0123");
  });

  it("rejects with the server diagnostic on 401", async () => {
    const envelope = {
      error: {
        code: "PGX_UNAUTHORIZED",
        title: "Missing or invalid studio token",
        remediation: { summary: "Open the exact URL printed by `pg-explain studio`." },
      },
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(envelope, 401)));

    const { api } = await import("./api.ts");
    await expect(api.history()).rejects.toMatchObject({ code: "PGX_UNAUTHORIZED" });
  });
});
