import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

type ClientOptions = { onConnect: () => void; onWebSocketClose: () => void };

const { mockSubscribe, mockActivate, mockDeactivate, created } = vi.hoisted(() => ({
  mockSubscribe: vi.fn(),
  mockActivate: vi.fn(),
  mockDeactivate: vi.fn(),
  created: [] as ClientOptions[],
}));

vi.mock("@stomp/stompjs", () => {
  class MockClient {
    subscribe = mockSubscribe;
    activate = mockActivate;
    deactivate = mockDeactivate;
    connectHeaders = {};

    constructor(opts: ClientOptions) {
      created.push(opts);
    }
  }
  return { Client: MockClient };
});

const { subscribe } = await import("@/lib/stomp");

const current = () => created[created.length - 1];

describe("stomp reconnect", () => {
  const unsubscribers: Array<() => void> = [];

  function sub(topic: string, onReconnect?: () => void) {
    const unsubscribe = subscribe(topic, vi.fn(), onReconnect);
    unsubscribers.push(unsubscribe);
    return unsubscribe;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    created.length = 0;
  });

  afterEach(() => {
    while (unsubscribers.length) unsubscribers.pop()!();
  });

  it("the first connect subscribes and refreshes nothing", () => {
    const onReconnect = vi.fn();
    sub("/topic/a", onReconnect);

    current().onConnect();

    expect(mockSubscribe).toHaveBeenCalledWith("/topic/a", expect.any(Function));
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it("a connect after a close re-subscribes, then calls each entry's onReconnect once", () => {
    const onA = vi.fn();
    const onB = vi.fn();
    sub("/topic/a", onA);
    sub("/topic/b", onB);
    current().onConnect();
    mockSubscribe.mockClear();

    current().onWebSocketClose();
    current().onConnect();

    expect(onA).toHaveBeenCalledTimes(1);
    expect(onB).toHaveBeenCalledTimes(1);
    const subscribeOrder = (topic: string) => {
      const i = mockSubscribe.mock.calls.findIndex((c) => c[0] === topic);
      return mockSubscribe.mock.invocationCallOrder[i];
    };
    expect(subscribeOrder("/topic/a")).toBeLessThan(onA.mock.invocationCallOrder[0]);
    expect(subscribeOrder("/topic/b")).toBeLessThan(onB.mock.invocationCallOrder[0]);
  });

  it("a fresh client after the last unsubscribe does not count its first connect as a reconnect", () => {
    const first = sub("/topic/a");
    current().onConnect();
    first();
    unsubscribers.pop();

    const onReconnect = vi.fn();
    sub("/topic/a", onReconnect);
    expect(created).toHaveLength(2);
    current().onConnect();

    expect(onReconnect).not.toHaveBeenCalled();
  });

  it("a first connect that follows a failed attempt refreshes", () => {
    const onReconnect = vi.fn();
    sub("/topic/a", onReconnect);

    current().onWebSocketClose();
    current().onConnect();

    expect(onReconnect).toHaveBeenCalledTimes(1);
  });

  it("a late close from a torn-down client does not make the next client's first connect refresh", () => {
    const first = sub("/topic/a");
    const staleClient = current();
    staleClient.onConnect();
    first();
    unsubscribers.pop();

    const onReconnect = vi.fn();
    sub("/topic/a", onReconnect);
    staleClient.onWebSocketClose();
    current().onConnect();

    expect(onReconnect).not.toHaveBeenCalled();
  });

  it("an entry with no onReconnect is re-subscribed and nothing throws", () => {
    sub("/topic/a");
    current().onConnect();
    mockSubscribe.mockClear();

    current().onWebSocketClose();
    expect(() => current().onConnect()).not.toThrow();

    expect(mockSubscribe).toHaveBeenCalledWith("/topic/a", expect.any(Function));
  });
});
