import { createEnvelope, parseEnvelope } from "@/lib/ws-envelope";
import type { WsConnection } from "@/lib/ws-connection";
import { openLifecycleSocket, registerSocketRetry, retireSocket } from "@/lib/ws-lifecycle";
import { isAxiosError } from "axios";
import { classifyMachineFailure, type MachineFailure } from "@/lib/mesh/machine-state";
import { createMachineClient, type MachineClient } from "@/lib/mesh/machine-client";
import { listMachineActiveFeatures, listMachineProjects } from "@/lib/mesh/machine-api";
import {
  dispatchMachineEvent,
  readMachine,
  readSnapshot,
  setMachineSnapshot,
} from "@/lib/mesh/machine-registry-actions";
import { writeCachedSnapshot } from "@/lib/mesh/snapshot-cache";
import type { Feature, Project } from "@/api/generated";
import { applyRemoteStatusEnvelope } from "@/stores/remote-status-store";
import { invalidateMachinePromptQueue } from "@/lib/mesh/machine-prompt-queue";
import { invalidateMachineRemoteFollows } from "@/lib/mesh/remote-follow";

/** Several feature events in a row (a prompt, its title) cost one refetch. */
const SNAPSHOT_DEBOUNCE_MS = 750;
/** Never ask one machine for its lists more often than this. */
const SNAPSHOT_MIN_INTERVAL_MS = 2_000;
/** A read that failed for now (no answer, busy, a server error) is tried again, backing off… */
const SNAPSHOT_RETRY_BASE_MS = 2_000;
const SNAPSHOT_RETRY_MAX_MS = 30_000;
/** …this many times; after that the socket's next open reads them again. */
const SNAPSHOT_RETRY_LIMIT = 6;

/** A failed read worth trying again: the machine may answer in a moment. */
function isTransientFailure(error: unknown, failure: MachineFailure): boolean {
  if (failure.connection === "offline" || failure.connection === "connecting") return true;
  const status = isAxiosError(error) ? error.response?.status : undefined;
  return status !== undefined && status >= 500;
}

/**
 * Keep what a machine answered. Most refetches (a feature event of another
 * conversation's turn) bring the same lists: those leave the sidebar and
 * this device's cache untouched.
 */
function storeSnapshot(nodeId: string, projects: Project[], features: Feature[]): void {
  const previous = readSnapshot(nodeId);
  const unchanged =
    previous !== undefined &&
    JSON.stringify(previous.projects) === JSON.stringify(projects) &&
    JSON.stringify(previous.features) === JSON.stringify(features);
  if (unchanged) {
    if (previous.cached) setMachineSnapshot(nodeId, { ...previous, cached: false });
    return;
  }
  const snapshot = { projects, features, fetchedAt: Date.now(), cached: false };
  setMachineSnapshot(nodeId, snapshot);
  writeCachedSnapshot(nodeId, snapshot);
}

export interface MachineLinkOptions {
  nodeId: string;
  baseUrl: string;
  token: string;
  /** A browser, which cannot pin certificates: an unreachable machine may need its certificate accepted. */
  browser: boolean;
  /** The machine refused this device's token: ask the bundle for a new one. */
  onAuthRejected: (nodeId: string) => void;
  /** Nothing answered at this address: the registry may try the machine's others. */
  onUnreachable?: (nodeId: string) => void;
  /** Its socket opened at this address: an address search starts afresh next time. */
  onReachable?: (nodeId: string) => void;
}

/**
 * This client's line to one other machine: its API client, its app socket
 * (live status and feature events, the same subscriptions and reconnect
 * backoff as this machine's), and its projects and conversations fetched
 * once on open and again only when a feature event or a reconnect says they
 * moved. Nothing polls.
 */
export class MachineLink {
  readonly client: MachineClient;
  readonly baseUrl: string;
  readonly token: string;
  private readonly nodeId: string;
  private readonly browser: boolean;
  private readonly socketKey: string;
  private readonly onUnreachable: (nodeId: string) => void;
  private readonly onReachable: (nodeId: string) => void;
  private socket: WsConnection | null = null;
  private closed = false;
  private fetchTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the pending read (`fetchTimer`) fires, in `Date.now()` time. */
  private fetchDueAt = 0;
  private fetching: AbortController | null = null;
  private dirty = false;
  private lastFetchAt = 0;
  private openedOnce = false;
  /** Failed reads of the lists in a row: transient ones are retried up to `SNAPSHOT_RETRY_LIMIT`. */
  private failedReads = 0;

  constructor(options: MachineLinkOptions) {
    this.nodeId = options.nodeId;
    this.baseUrl = options.baseUrl;
    this.token = options.token;
    this.browser = options.browser;
    this.socketKey = `mesh-machine:${options.nodeId}`;
    this.onUnreachable = options.onUnreachable ?? (() => undefined);
    this.onReachable = options.onReachable ?? (() => undefined);
    this.client = createMachineClient({
      nodeId: options.nodeId,
      baseUrl: options.baseUrl,
      token: options.token,
      onAuthRejected: () => options.onAuthRejected(options.nodeId),
    });
  }

  /** Fetch the lists and open the socket; a refused token shows on the fetch, not the socket. */
  start(): void {
    registerSocketRetry(this.socketKey, () => this.reconnect(), undefined, {
      reportsStatus: false,
    });
    this.scheduleSnapshot(0);
    this.openSocket();
  }

  /** Reconnect now (a retry, the mesh says the machine is back): the socket's open refetches. */
  reconnect(): void {
    if (this.closed) return;
    const previous = this.socket;
    this.socket = null;
    previous?.close();
    this.openSocket();
  }

  /** Whether the socket is up or on its way (a paused one needs `reconnect`). */
  isSocketLive(): boolean {
    return this.socket !== null && (this.socket.isOpen() || this.socket.isConnecting());
  }

  /**
   * Read the lists after `delayMs` (never sooner than the minimum interval).
   * One read is pending at a time; a request due before it (a reconnect, a
   * launch waiting for its conversation) moves it earlier, so a retry's long
   * backoff never delays them.
   */
  scheduleSnapshot(delayMs = SNAPSHOT_DEBOUNCE_MS): void {
    if (this.closed) return;
    const now = Date.now();
    const wait = Math.max(delayMs, this.lastFetchAt + SNAPSHOT_MIN_INTERVAL_MS - now);
    if (this.fetchTimer) {
      if (this.fetchDueAt <= now + wait) return;
      clearTimeout(this.fetchTimer);
    }
    this.fetchDueAt = now + wait;
    this.fetchTimer = setTimeout(() => {
      this.fetchTimer = null;
      void this.fetchSnapshot();
    }, wait);
  }

  close(): void {
    this.closed = true;
    if (this.fetchTimer) clearTimeout(this.fetchTimer);
    this.fetchTimer = null;
    this.fetching?.abort();
    retireSocket(this.socketKey);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private openSocket(): void {
    const { url, protocols, createSocket } = this.client.socket();
    this.socket = openLifecycleSocket({
      key: this.socketKey,
      url,
      protocols,
      createSocket,
      peer: true,
      isCurrent: (connection) => this.socket === connection,
      onConnected: () => {
        dispatchMachineEvent(this.nodeId, { type: "answered" });
        this.onReachable(this.nodeId);
      },
      replay: (connection) => {
        connection.sendJson(createEnvelope("app", "subscribe.session_status", {}));
        connection.sendJson(createEnvelope("app", "subscribe.feature_events", {}));
        // Queued follow-ups of its conversations (`prompt_queue_changed` pings).
        connection.sendJson(createEnvelope("app", "subscribe.prompt_queue_events", {}));
        // Follows of its conversations (`mesh_follow_changed`), as cards in its transcripts show them.
        connection.sendJson(createEnvelope("app", "subscribe.mesh_events", {}));
      },
      // What changed while the socket was down: the session-status snapshot
      // answers the subscription, the lists and queues are fetched again
      // (`start` fetched the lists for the first open).
      resync: () => {
        // The first open follows `start`'s read, unless that one failed.
        if (this.openedOnce || this.failedReads > 0) {
          this.scheduleSnapshot(0);
          invalidateMachinePromptQueue(this.nodeId, undefined);
          invalidateMachineRemoteFollows(this.nodeId);
        }
        this.openedOnce = true;
      },
      onMessage: (data) => this.handleMessage(data),
      onDrop: (drop) => {
        this.socket = null;
        dispatchMachineEvent(this.nodeId, {
          type: "socket_dropped",
          opened: drop.opened,
          browser: this.browser,
          bundleOnline: readMachine(this.nodeId)?.bundleOnline ?? false,
        });
        if (!drop.opened && !this.closed) this.onUnreachable(this.nodeId);
      },
      reconnect: () => {
        if (!this.closed) this.openSocket();
      },
      // A revoked device stops knocking: a new bundle brings a new link.
      shouldRetry: () => !this.closed && readMachine(this.nodeId)?.connection !== "revoked",
    });
  }

  private handleMessage(data: string): void {
    let envelope: ReturnType<typeof parseEnvelope>;
    try {
      envelope = parseEnvelope(data);
    } catch {
      // Same as this machine's app socket: a frame that is not an envelope carries nothing to apply.
      return;
    }
    if (envelope.domain !== "app") return;
    const payload = (envelope.payload ?? {}) as Record<string, unknown>;
    if (envelope.action.startsWith("session_status.")) {
      applyRemoteStatusEnvelope(this.nodeId, envelope.action, payload);
    } else if (envelope.action === "feature_event") {
      this.scheduleSnapshot();
    } else if (envelope.action === "prompt_queue_changed") {
      const sessionId = typeof payload.session_id === "number" ? payload.session_id : undefined;
      invalidateMachinePromptQueue(this.nodeId, sessionId);
    } else if (envelope.action === "mesh_follow_changed") {
      const featureId = typeof payload.feature_id === "number" ? payload.feature_id : undefined;
      invalidateMachineRemoteFollows(this.nodeId, featureId);
    }
  }

  private async fetchSnapshot(): Promise<void> {
    if (this.closed) return;
    if (this.fetching) {
      this.dirty = true;
      return;
    }
    const abort = new AbortController();
    this.fetching = abort;
    this.lastFetchAt = Date.now();
    try {
      const [projects, features] = await Promise.all([
        listMachineProjects(this.client, abort.signal),
        listMachineActiveFeatures(this.client, abort.signal),
      ]);
      if (this.closed) return;
      this.failedReads = 0;
      storeSnapshot(this.nodeId, projects, features);
      dispatchMachineEvent(this.nodeId, { type: "answered" });
    } catch (error) {
      if (this.closed || abort.signal.aborted) return;
      this.readFailed(error);
    } finally {
      if (this.fetching === abort) this.fetching = null;
      if (this.dirty && !this.closed) {
        this.dirty = false;
        this.scheduleSnapshot();
      }
    }
  }

  /** Say what the failed read means, and try again later when it may pass then. */
  private readFailed(error: unknown): void {
    const failure = classifyMachineFailure(error, {
      browser: this.browser,
      bundleOnline: readMachine(this.nodeId)?.bundleOnline ?? false,
    });
    dispatchMachineEvent(this.nodeId, { type: "failed", failure });
    if (failure.connection === "offline" || failure.connection === "cert_untrusted") {
      this.onUnreachable(this.nodeId);
    }
    this.failedReads += 1;
    if (!isTransientFailure(error, failure) || this.failedReads > SNAPSHOT_RETRY_LIMIT) return;
    const delay = SNAPSHOT_RETRY_BASE_MS * 2 ** (this.failedReads - 1);
    // `close` cancels it with the timer it shares with every read.
    this.scheduleSnapshot(Math.min(delay, SNAPSHOT_RETRY_MAX_MS));
  }
}
