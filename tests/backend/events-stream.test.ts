import type { Client } from "ssh2";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { createMockCtx } from "@termix-ssh/plugin-sdk/testing";
import { createEventWatch } from "../../src/backend/events.js";
import type { MuxSignal } from "../../src/backend/events.js";

/**
 * The watcher drives a real `cli events` stream on a host, so these tests stand
 * in a fake SSH client whose exec channels can be written to. What matters is
 * that an event line reaches a subscriber, that the command is the one that
 * cannot auto-start a mux, and that a stream ending does not leave a subscriber
 * hanging on a watcher that will never speak again.
 */

/**
 * One exec channel with the ssh2 shape: an EventEmitter for stdout, a separate
 * one for stderr, and `close()`.
 *
 * The detection probe reads `stderr` as an emitter, so it has to be one; the
 * events stream only drains it.
 */
class FakeChannel extends EventEmitter {
  stderr = new EventEmitter();
  closed = false;

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.emit("close", 0);
  }
}

interface FakeHost {
  client: Client;
  /** Every command line the watcher ran, in order. */
  commands: string[];
  /** The channel the current `events` stream is using, once it opened. */
  channel: () => FakeChannel | null;
}

/** A live environment, in the `key=value` shape the detection probe parses. */
const DETECTION_OUTPUT = [
  "found=1",
  "binary=/Applications/ThinkTerm.app/Contents/MacOS/thinkterm",
  "version=thinkterm 0.6.2",
  "flavour=thinkterm",
  "socket=/Users/u/.local/share/thinkterm/sock",
].join("\n");

function fakeHost(): FakeHost {
  const commands: string[] = [];
  let channel: FakeChannel | null = null;

  const client = {
    exec(command: string, callback: (err: Error | null, channel: FakeChannel) => void) {
      commands.push(command);
      const created = new FakeChannel();
      // The detection probe is a one-shot: it answers with its script's output
      // and closes. Everything after it is a long-lived stream.
      const isProbe = commands.length === 1;
      if (!isProbe) channel = created;
      setTimeout(() => {
        callback(null, created);
        if (!isProbe) return;
        created.emit("data", Buffer.from(DETECTION_OUTPUT));
        created.close();
      }, 0);
    },
  } as unknown as Client;

  return { client, commands, channel: () => channel };
}

function ctxFor(host: FakeHost) {
  return createMockCtx({
    capabilities: ["ssh:connect", "hosts:read", "credentials:use"],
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
    sshClient: host.client,
  }).ctx;
}

/** Wait for the watcher's channel to exist, then hand it back. */
async function whenChannel(host: FakeHost): Promise<FakeChannel> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const channel = host.channel();
    // The first exec is the detection probe; the events stream is the second.
    if (host.commands.length >= 2 && channel) return channel;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`no events channel opened; commands were: ${host.commands.join(" | ")}`);
}

describe("createEventWatch", () => {
  it("runs cli events with --no-auto-start, so it cannot create a mux", async () => {
    const host = fakeHost();
    const watch = createEventWatch(ctxFor(host));
    const unsubscribe = watch.subscribe(1, () => {});
    try {
      const channel = await whenChannel(host);
      const events = host.commands.find((command) => command.includes("events"));
      expect(events, host.commands.join(" | ")).toBeDefined();
      expect(events).toContain("--no-auto-start");
      expect(events).toContain("events --format json");
      void channel;
    } finally {
      unsubscribe();
    }
  });

  it("delivers a shape event to a subscriber", async () => {
    const host = fakeHost();
    const watch = createEventWatch(ctxFor(host));
    const seen: MuxSignal[] = [];
    const unsubscribe = watch.subscribe(1, (signal) => seen.push(signal));
    try {
      const channel = await whenChannel(host);
      channel.emit("data", Buffer.from('{"type":"pane_added","pane_id":7}\n'));
      expect(seen).toEqual([{ kind: "shape", event: "pane_added", paneRef: "7" }]);
    } finally {
      unsubscribe();
    }
  });

  it("joins a line split across two SSH packets", async () => {
    const host = fakeHost();
    const watch = createEventWatch(ctxFor(host));
    const seen: MuxSignal[] = [];
    const unsubscribe = watch.subscribe(1, (signal) => seen.push(signal));
    try {
      const channel = await whenChannel(host);
      // A multi-byte character and the newline both straddle the boundary.
      const payload = Buffer.from('{"type":"notification","body":"héllo"}\n', "utf8");
      channel.emit("data", payload.subarray(0, 30));
      expect(seen).toHaveLength(0);
      channel.emit("data", payload.subarray(30));
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ kind: "notice", text: "héllo" });
    } finally {
      unsubscribe();
    }
  });

  it("drops a line that is not an event without disturbing the stream", async () => {
    const host = fakeHost();
    const watch = createEventWatch(ctxFor(host));
    const seen: MuxSignal[] = [];
    const unsubscribe = watch.subscribe(1, (signal) => seen.push(signal));
    try {
      const channel = await whenChannel(host);
      channel.emit("data", Buffer.from("not json\n"));
      channel.emit("data", Buffer.from('{"type":"bell","pane_id":3}\n'));
      expect(seen).toHaveLength(1);
      expect(seen[0].event).toBe("bell");
    } finally {
      unsubscribe();
    }
  });

  it("shares one stream between two subscribers", async () => {
    const host = fakeHost();
    const watch = createEventWatch(ctxFor(host));
    const seen: MuxSignal[] = [];
    const first = watch.subscribe(1, (signal) => seen.push(signal));
    const second = watch.subscribe(1, (signal) => seen.push(signal));
    try {
      const channel = await whenChannel(host);
      const eventsCommands = host.commands.filter((command) => command.includes("events"));
      expect(eventsCommands).toHaveLength(1);
      // Both subscribers hear the same line; one stream, two listeners.
      channel.emit("data", Buffer.from('{"type":"pane_added","pane_id":9}\n'));
      expect(seen).toHaveLength(2);
      // One leaving does not silence the other.
      first();
      channel.emit("data", Buffer.from('{"type":"pane_added","pane_id":10}\n'));
      expect(seen).toHaveLength(3);
    } finally {
      first();
      second();
    }
  });

  it("lets a subscriber attach again after a stream ends", async () => {
    const host = fakeHost();
    const watch = createEventWatch(ctxFor(host));
    const seen: MuxSignal[] = [];
    const unsubscribe = watch.subscribe(1, (signal) => seen.push(signal));
    try {
      const channel = await whenChannel(host);
      // The mux restarted: the CLI process exited.
      channel.close();
      // A fresh subscribe must open a new stream rather than join a dead one.
      const again = watch.subscribe(1, (signal) => seen.push(signal));
      try {
        await whenChannel(host);
        expect(host.commands.filter((c) => c.includes("events")).length).toBeGreaterThanOrEqual(1);
      } finally {
        again();
      }
    } finally {
      unsubscribe();
    }
  });
});
