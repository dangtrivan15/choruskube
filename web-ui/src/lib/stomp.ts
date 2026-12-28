import { Client } from "@stomp/stompjs";
import type { IMessage, StompSubscription } from "@stomp/stompjs";
import { config } from "@/config";
import { getToken, refreshToken } from "@/lib/oidc";

// ---------------------------------------------------------------------------
// Shared, reference-counted STOMP client
//
// Instead of each hook creating its own Client (and its own WebSocket),
// all subscriptions go through a single connection.  The connection is
// activated when the first subscriber appears and deactivated when the
// last one leaves.
// ---------------------------------------------------------------------------

interface SubscriptionEntry {
  topic: string;
  callback: (msg: IMessage) => void;
  onReconnect?: () => void;
  stompSub: StompSubscription | null;
}

let client: Client | null = null;
let connected = false;
const entries: SubscriptionEntry[] = [];

function getWsUrl(): string {
  const apiBase = config.apiBaseUrl;
  if (apiBase.startsWith("http")) {
    const url = new URL(apiBase);
    const protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${url.host}/ws`;
  }
  // Dev mode — apiBaseUrl is relative (e.g. "/api/v1"), use current host
  return `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}/ws`;
}

function buildAuthHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function ensureClient(): Client {
  if (!client) {
    let closedBefore = false;
    const stompClient: Client = new Client({
      brokerURL: getWsUrl(),
      reconnectDelay: 1000,
      heartbeatIncoming: 10000,
      heartbeatOutgoing: 10000,
      connectHeaders: buildAuthHeaders(),
      beforeConnect: async () => {
        await refreshToken(30).catch(() => {});
        stompClient.connectHeaders = buildAuthHeaders();
      },
      onConnect: () => {
        // A torn-down client's late events would overwrite the shared state its successor owns.
        if (client !== stompClient) return;
        connected = true;
        // (Re-)subscribe every entry — previous STOMP subscriptions are
        // invalid after a reconnect because the server-side session is new.
        for (const entry of entries) {
          entry.stompSub = stompClient.subscribe(entry.topic, entry.callback);
        }
        // Only after every entry is subscribed, so no refresh is sent before its subscription.
        if (closedBefore) {
          for (const entry of entries) {
            try {
              entry.onReconnect?.();
            } catch (err) {
              console.error("STOMP reconnect refresh failed", err);
            }
          }
        }
      },
      onWebSocketClose: () => {
        if (client !== stompClient) return;
        connected = false;
        closedBefore = true;
        for (const entry of entries) {
          entry.stompSub = null;
        }
      },
    });
    client = stompClient;
  }
  return client;
}

/**
 * Subscribe to a STOMP topic on the shared client.
 * Returns an unsubscribe function — call it to remove the subscription.
 * `onReconnect` runs on each connect that follows a socket close (not a clean first connect), once the
 * subscription is live again, so the caller can refresh what it missed.
 */
export function subscribe(
  topic: string,
  callback: (msg: IMessage) => void,
  onReconnect?: () => void,
): () => void {
  const entry: SubscriptionEntry = { topic, callback, onReconnect, stompSub: null };
  entries.push(entry);

  const c = ensureClient();

  // First subscriber — activate the connection.
  if (entries.length === 1) {
    c.activate();
  }

  // Already connected — subscribe immediately.
  if (connected) {
    entry.stompSub = c.subscribe(topic, callback);
  }

  return () => {
    entry.stompSub?.unsubscribe();
    const idx = entries.indexOf(entry);
    if (idx !== -1) entries.splice(idx, 1);

    // Last subscriber gone — tear down the connection.
    if (entries.length === 0 && client) {
      client.deactivate();
      client = null;
      connected = false;
    }
  };
}
