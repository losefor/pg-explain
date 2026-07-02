import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ErrorCard } from "./App.tsx";
import type { ApiError } from "./lib/api.ts";

describe("ErrorCard", () => {
  it("renders the 401 diagnostic with its remediation", () => {
    const err: ApiError = {
      code: "PGX_UNAUTHORIZED",
      title: "Missing or invalid studio token",
      detail: "This studio API requires the per-session token.",
      remediation: { summary: "Open the exact URL printed by `pg-explain studio`." },
    };
    render(<ErrorCard err={err} />);
    expect(screen.getByText("Missing or invalid studio token")).toBeDefined();
    expect(screen.getByText(/Open the exact URL printed/)).toBeDefined();
  });
});
