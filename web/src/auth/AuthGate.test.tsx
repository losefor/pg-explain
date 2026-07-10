import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AuthGate } from "./AuthGate.tsx";

vi.mock("../lib/api.ts", () => ({
  api: { auth: { me: vi.fn(), login: vi.fn(), logout: vi.fn() } },
}));

import { api } from "../lib/api.ts";

const mockMe = vi.mocked(api.auth.me);
const mockLogin = vi.mocked(api.auth.login);
const mockLogout = vi.mocked(api.auth.logout);

describe("AuthGate", () => {
  it("renders children unchanged in local mode (me() 404s)", async () => {
    mockMe.mockRejectedValueOnce({ code: "PGX_NOT_FOUND", title: "No such API route" });
    render(<AuthGate>Studio content</AuthGate>);
    await waitFor(() => expect(screen.getByText("Studio content")).toBeTruthy());
    expect(screen.queryByText(/Sign in/)).toBeNull(); // no login screen, no identity bar
  });

  it("shows the login screen when unauthenticated (me() 401s)", async () => {
    mockMe.mockRejectedValueOnce({ code: "PGX_UNAUTHORIZED", title: "Not logged in" });
    render(<AuthGate>Studio content</AuthGate>);
    await waitFor(() => expect(screen.getByPlaceholderText("Username")).toBeTruthy());
    expect(screen.queryByText("Studio content")).toBeNull(); // children gated out
  });

  it("logs in and reveals the app with an identity bar", async () => {
    mockMe
      .mockRejectedValueOnce({ code: "PGX_UNAUTHORIZED", title: "Not logged in" })
      .mockResolvedValueOnce({ username: "alice", role: "admin" });
    mockLogin.mockResolvedValueOnce({ username: "alice", role: "admin" });

    render(<AuthGate>Studio content</AuthGate>);
    await waitFor(() => expect(screen.getByPlaceholderText("Username")).toBeTruthy());

    fireEvent.change(screen.getByPlaceholderText("Username"), { target: { value: "alice" } });
    fireEvent.change(screen.getByPlaceholderText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByText("Sign in"));

    await waitFor(() => expect(screen.getByText("Studio content")).toBeTruthy());
    expect(screen.getByText("alice")).toBeTruthy();
    expect(screen.getByText(/admin/)).toBeTruthy();
  });

  it("logout returns to the login screen", async () => {
    mockMe.mockResolvedValueOnce({ username: "bob", role: "readonly" });
    mockLogout.mockResolvedValueOnce({ ok: true });

    render(<AuthGate>Studio content</AuthGate>);
    await waitFor(() => expect(screen.getByText("Studio content")).toBeTruthy());

    fireEvent.click(screen.getByText("Log out"));
    await waitFor(() => expect(screen.getByPlaceholderText("Username")).toBeTruthy());
  });
});
