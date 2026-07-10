import { describe, expect, it } from "vitest";
import { refuseNonLoopbackWithoutAuth } from "../../../src/server/start.ts";

describe("refuseNonLoopbackWithoutAuth", () => {
  it("refuses a non-loopback bind with zero users and no override", () => {
    expect(refuseNonLoopbackWithoutAuth(false, 0, false)).toMatch(/Refusing to bind/);
  });

  it("allows a loopback bind regardless of users or the override", () => {
    expect(refuseNonLoopbackWithoutAuth(true, 0, false)).toBeNull();
    expect(refuseNonLoopbackWithoutAuth(true, 1, false)).toBeNull();
  });

  it("allows a non-loopback bind once a user exists (team mode)", () => {
    expect(refuseNonLoopbackWithoutAuth(false, 1, false)).toBeNull();
  });

  it("allows a non-loopback bind with the explicit --unsafe-no-auth override", () => {
    expect(refuseNonLoopbackWithoutAuth(false, 0, true)).toBeNull();
  });
});
