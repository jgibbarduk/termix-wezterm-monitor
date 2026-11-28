import express from "express";
import { createMockCtx } from "@termix-ssh/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import { activate } from "../../src/backend/index.js";

/**
 * Routes must reject bad input before it reaches a shell or the CLI. These use
 * the SDK's mock context with a real Express router, so the assertions are on
 * the same stack the server runs.
 *
 * The mock's ssh client is a stub that throws on exec, which is exactly what
 * makes these tests useful: a request that gets past validation fails there
 * rather than silently succeeding.
 */

async function serverFor(permissions?: string[]) {
  const router = express.Router();
  const fake = createMockCtx({
    capabilities: [
      "hosts:read",
      "credentials:use",
      "ssh:connect",
      "network:serve",
      "ui:surface",
      "operations:provide",
    ],
    router: () => router,
    ...(permissions ? { permissions } : {}),
    hosts: [
      {
        id: 1,
        userId: "u",
        name: "host",
        ip: "127.0.0.1",
        port: 22,
        username: "u",
        tags: null,
        folder: null,
        authType: "credential",
      },
    ],
  });

  await activate(fake.ctx);

  const app = express();
  app.use(express.json());
  app.use("/plugin-api/wezterm-monitor", router);
  const server = app.listen(0);
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected the test server to bind a TCP port");
  }
  const base = `http://127.0.0.1:${address.port}/plugin-api/wezterm-monitor`;

  return {
    base,
    close: () => server.close(),
  };
}

describe("route validation", () => {
  it("refuses every route to a user without the plugin permission", async () => {
    // A frame can reach these routes even when the UI is hidden, so the gate
    // has to be on the backend. Hiding the tab is not a permission check.
    const { base, close } = await serverFor([]);
    try {
      for (const path of ["/summary", "/1/overview", "/1/panes", "/1/panes/18/text"]) {
        const res = await fetch(`${base}${path}`);
        expect(res.status, path).toBe(403);
      }
    } finally {
      close();
    }
  });

  it("lets a user who holds the permission through to validation", async () => {
    const { base, close } = await serverFor(["use"]);
    try {
      const res = await fetch(`${base}/abc/overview`);
      expect(res.status).toBe(400);
    } finally {
      close();
    }
  });

  it("rejects a host id that is not a positive integer", async () => {
    const { base, close } = await serverFor();
    try {
      for (const bad of ["abc", "0", "-1", "1.5"]) {
        const res = await fetch(`${base}/${bad}/overview`);
        expect(res.status, `host id ${bad}`).toBe(400);
        expect((await res.json()).error).toBe("Invalid host id");
      }
    } finally {
      close();
    }
  });

  it("rejects a pane id that could reach the shell", async () => {
    const { base, close } = await serverFor();
    try {
      const res = await fetch(`${base}/1/panes/1%3B%20rm%20-rf%20%2F/text`);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("Invalid pane id");
    } finally {
      close();
    }
  });

  it("requires text on the send route", async () => {
    const { base, close } = await serverFor();
    try {
      const res = await fetch(`${base}/1/panes/18/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("Missing text");
    } finally {
      close();
    }
  });

  it("accepts pane id 0 as a real pane", async () => {
    const { base, close } = await serverFor();
    try {
      // Reaches the SSH layer rather than failing validation, so the status is
      // not 400. The mock client throws, which surfaces as a server error.
      const res = await fetch(`${base}/1/panes/0/text`);
      expect(res.status).not.toBe(400);
    } finally {
      close();
    }
  });

  it("clamps an oversized lines value instead of trusting it", async () => {
    const { base, close } = await serverFor();
    try {
      const res = await fetch(`${base}/1/panes/18/text?lines=999999`);
      expect(res.status).not.toBe(400);
    } finally {
      close();
    }
  });

  it("returns a structured error when the host has no mux", async () => {
    const { base, close } = await serverFor();
    try {
      const res = await fetch(`${base}/1/overview`);
      // The mock client throws on exec, so detection cannot succeed. A 500 with
      // a message is the contract; a 200 with empty panes would be a lie.
      expect([409, 500]).toContain(res.status);
      expect(typeof (await res.json()).error).toBe("string");
    } finally {
      close();
    }
  });
});

describe("pane navigation routes", () => {
  it("rejects a bad pane id on activate before reaching the shell", async () => {
    const { base, close } = await serverFor();
    try {
      const res = await fetch(`${base}/1/panes/not%20a%20pane/activate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction: "Next" }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("Invalid pane id");
    } finally {
      close();
    }
  });

  it("rejects a bad host id on active-pane", async () => {
    const { base, close } = await serverFor();
    try {
      const res = await fetch(`${base}/0/active-pane`);
      expect(res.status).toBe(400);
    } finally {
      close();
    }
  });

  it("falls back to Next for a direction it does not know", async () => {
    const { base, close } = await serverFor();
    try {
      // The mock client throws on exec, so this reaches the SSH layer: the
      // point is that an unknown direction is not a 400.
      const res = await fetch(`${base}/1/panes/18/activate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction: "sideways" }),
      });
      expect(res.status).not.toBe(400);
    } finally {
      close();
    }
  });
});
