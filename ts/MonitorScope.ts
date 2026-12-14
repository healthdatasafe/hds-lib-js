import { pryv } from './patchedPryv.ts';

/**
 * MonitorScope — Progressive event loading with Monitor integration.
 *
 * Loading strategy:
 * - Fetches events in pages of `pageSize` (default 200), newest first
 * - Each page triggers onEvents callback → React renders progressively
 * - Continues paging until fromTime boundary reached or all events loaded
 * - Then starts Monitor for real-time updates; checks that its socket opened,
 *   and opens it again with a growing wait when it did not or when its
 *   transport gave up (`liveState`, `onLiveState`)
 *
 * Load more: On-demand older events beyond fromTime (scroll-up)
 */

type Connection = InstanceType<typeof pryv.Connection>;
type Event = any; // Pryv.Event
type Stream = any; // Pryv.Stream

export interface MonitorScopeConfig {
  /** Events per page for chunked loading (default 200) */
  pageSize: number;
  /** Start of time window (unix timestamp, seconds) */
  fromTime: number;
  /** End of time window (unix timestamp, seconds). Defaults to now. */
  toTime?: number;
  /** First wait before opening the live updates again after they failed, in ms (default 5 000); doubles on each failure. */
  liveRetryMs?: number;
  /** Longest wait between two openings of the live updates, in ms (default 300 000). */
  liveRetryMaxMs?: number;
}

/**
 * The live (socket.io) updates, as `MonitorScope.liveState` and `onLiveState` report them:
 * - `idle`: not started yet (or the live monitor's first read failed: `start()` / `resume()` / `refresh()` rejected);
 * - `connecting`: the live monitor is reading, then opening its socket;
 * - `live`: subscribed, changes arrive;
 * - `retrying`: the socket could not open, or its transport gave up; opened again after a wait (`liveRetryMs`,
 *   doubling up to `liveRetryMaxMs`), with a catch-up read of what changed meanwhile;
 * - `paused` / `stopped`: after `pause()` / `stop()`.
 */
export type MonitorScopeLiveState = 'idle' | 'connecting' | 'live' | 'retrying' | 'paused' | 'stopped';

const LIVE_RETRY_MS = 5_000;
const LIVE_RETRY_MAX_MS = 300_000;

export interface MonitorScopeCallbacks {
  /** Called with a batch of events (preferred — allows efficient bulk ingestion) */
  onEvents?: (events: Event[]) => void;
  /** Called for individual events (from Monitor real-time updates) */
  onEvent?: (event: Event) => void;
  onEventDelete?: (event: { id: string }) => void;
  onStreams?: (streams: Stream[]) => void;
  onError?: (error: Error) => void;
  /** The live updates' state changed (see `MonitorScopeLiveState`); `error` says why on `retrying`. */
  onLiveState?: (state: MonitorScopeLiveState, error?: Error) => void;
}

export class MonitorScope {
  private connection: Connection;
  private config: MonitorScopeConfig;
  private callbacks: MonitorScopeCallbacks;
  private monitor: any = null;
  private oldestLoadedTime: number = Number.MAX_VALUE;
  private _hasMoreOlder: boolean = false;
  private maxModified: number = 0;
  private stopped: boolean = false;
  private paused: boolean = false;
  private _liveState: MonitorScopeLiveState = 'idle';
  /** Bumped by each attach, pause and stop: an attach in progress whose generation is not current stops. */
  private liveGeneration: number = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelayMs: number;

  constructor (connection: Connection, config: MonitorScopeConfig, callbacks: MonitorScopeCallbacks) {
    this.connection = connection;
    this.config = config;
    this.callbacks = callbacks;
    this.retryDelayMs = this.retryFirstMs();
  }

  get hasMoreOlder (): boolean {
    return this._hasMoreOlder;
  }

  /** The live updates' state (see `MonitorScopeLiveState`). */
  get liveState (): MonitorScopeLiveState {
    return this._liveState;
  }

  /**
   * Start progressive loading:
   * 1. Fetch streams + first page of newest events
   * 2. Page backwards until fromTime boundary reached
   * 3. Start Monitor for real-time updates
   *
   * Each page triggers onEvents → UI updates progressively.
   */
  async start (): Promise<void> {
    if (this.stopped) return;

    const toTime = this.config.toTime ?? (Date.now() / 1000);

    // Step 1: First page + streams (batch call)
    const result = await this.connection.api([
      { method: 'events.get', params: { limit: this.config.pageSize, fromTime: this.config.fromTime, toTime } },
      { method: 'streams.get', params: {} },
    ]);

    if (this.stopped) return;

    // Process streams
    if (result[1] && !result[1].error && result[1].streams) {
      this.callbacks.onStreams?.(result[1].streams);
    }

    // Process first page of events
    let totalLoaded = 0;
    if (result[0] && !result[0].error && result[0].events) {
      const events: Event[] = result[0].events;
      totalLoaded = events.length;
      this.deliverEvents(events);
    }

    if (this.stopped) return;

    // Step 2: Page backwards until fromTime boundary is reached
    // Each page is a separate HTTP request → browser yields → React can re-render
    while (totalLoaded > 0 &&
           totalLoaded % this.config.pageSize === 0 &&
           this.oldestLoadedTime > this.config.fromTime) {
      if (this.stopped) return;

      const pageResult = await this.connection.api([{
        method: 'events.get',
        params: {
          fromTime: this.config.fromTime,
          toTime: this.oldestLoadedTime,
          limit: this.config.pageSize,
        },
      }]);

      if (this.stopped) return;

      if (pageResult[0] && !pageResult[0].error && pageResult[0].events) {
        const pageEvents: Event[] = pageResult[0].events;
        if (pageEvents.length === 0) break;
        const prevOldest = this.oldestLoadedTime;
        totalLoaded += pageEvents.length;
        this.deliverEvents(pageEvents);
        // Safety: stop if no progress (oldest didn't change — would loop forever)
        if (this.oldestLoadedTime >= prevOldest) break;
        // If fewer than pageSize returned, we've reached the boundary
        if (pageEvents.length < this.config.pageSize) break;
      } else {
        break;
      }
    }

    // Assume there may be older events beyond fromTime — loadMore will confirm
    this._hasMoreOlder = totalLoaded > 0;

    if (this.stopped) return;

    // Step 3: Start Monitor for real-time updates
    await this.attachLiveMonitor();
  }

  /**
   * Build + start the live Monitor with the latest `maxModified` so any
   * events created since the last seen update are caught up via the
   * `modifiedSince` trick. Used both during initial start() and on
   * resume() after a pause/visibilitychange cycle.
   */
  private async attachLiveMonitor (fromRetry: boolean = false): Promise<void> {
    if (this.stopped || this.paused) return;
    this.clearRetry();
    const generation = ++this.liveGeneration;
    const current = (): boolean => !this.stopped && !this.paused && this.liveGeneration === generation;
    const eventsGetScope: any = {
      fromTime: this.config.fromTime,
      modifiedSince: this.maxModified,
    };
    // Bound the live scope only if the consumer asked for one. A frozen
    // `toTime = now` would exclude every event created after attach time —
    // the socket's `eventsChanged` push fires, but the follow-up events.get
    // returns nothing and the UI never updates.
    if (this.config.toTime != null) eventsGetScope.toTime = this.config.toTime;

    this.setLiveState('connecting');
    const P = pryv as any;
    let monitor: any;
    let socketMethod: any = null;
    /** The last error the monitor emitted: why the socket did not open. */
    let lastError: Error | null = null;
    try {
      monitor = this.buildMonitor(eventsGetScope, (error: Error) => {
        lastError = error;
        // the socket's transport gave up (`@pryv/monitor` drops its handle, then emits the error): nothing reopens it
        if (current() && this._liveState === 'live' && socketMethod != null && socketMethod.socket == null) {
          this.liveFailed(monitor, error);
        }
      });
      this.monitor = monitor;
      // the first read (catch-up since maxModified), without update method: a failure rejects
      await monitor.start();
    } catch (err) {
      stopQuietly(monitor);
      if (!current()) return; // paused, stopped or replaced meanwhile
      if (this.monitor === monitor) this.monitor = null;
      if (fromRetry) {
        this.liveFailed(null, err as Error);
        return;
      }
      this.setLiveState('idle');
      throw err;
    }
    if (!current()) { stopQuietly(monitor); return; }

    // Added after start() (the first read is done, so the socket's catch-up read is the only one in flight). Its
    // opening failure is only emitted as `error` (we listen to it), never thrown: check that the socket is there.
    socketMethod = new P.Monitor.UpdateMethod.Socket();
    monitor.addUpdateMethod(socketMethod);
    try {
      await socketMethod.ready(); // waits for the opening addUpdateMethod started; never rejects then
    } catch (err) {
      lastError = err as Error;
    }
    // the failed opening is emitted as `error` a few microtasks after ready() settles: let it arrive, for its reason
    if (socketMethod.socket == null && lastError == null) await new Promise(resolve => setTimeout(resolve, 0));
    if (!current()) { stopQuietly(monitor); return; }
    if (socketMethod.socket == null) {
      this.liveFailed(monitor, lastError ?? new Error('MonitorScope: the live updates\' socket did not open'));
      return;
    }
    this.retryDelayMs = this.retryFirstMs();
    this.setLiveState('live');
  }

  /** The live Monitor, wired to the callbacks; `onMonitorError` sees each error after `onError`. */
  private buildMonitor (eventsGetScope: any, onMonitorError: (error: Error) => void): any {
    return new (pryv as any).Monitor(this.connection, eventsGetScope)
      .on('event', (event: Event) => {
        this.trackEvent(event);
        // Real-time updates: use onEvent for individual events
        if (this.callbacks.onEvent) {
          this.callbacks.onEvent(event);
        } else if (this.callbacks.onEvents) {
          this.callbacks.onEvents([event]);
        }
      })
      .on('eventDelete', (event: { id: string }) => {
        this.callbacks.onEventDelete?.(event);
      })
      .on('streams', (streams: Stream[]) => {
        this.callbacks.onStreams?.(streams);
      })
      .on('error', (error: Error) => {
        this.callbacks.onError?.(error);
        onMonitorError(error);
      });
  }

  /** The live updates failed: drop this monitor and open them again after a wait that doubles (up to the max). */
  private liveFailed (monitor: any, error: Error): void {
    this.liveGeneration++; // the failed attach's handlers say nothing more
    if (monitor != null) {
      if (this.monitor === monitor) this.monitor = null;
      stopQuietly(monitor);
    }
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(delay * 2, this.retryMaxMs());
    this.clearRetry();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      // a failed retry plans the next one itself; anything else is reported
      this.attachLiveMonitor(true).catch((err: Error) => { this.callbacks.onError?.(err); });
    }, delay);
    this.setLiveState('retrying', error);
  }

  private clearRetry (): void {
    if (this.retryTimer != null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private retryFirstMs (): number {
    return positiveMs(this.config.liveRetryMs, LIVE_RETRY_MS);
  }

  private retryMaxMs (): number {
    return Math.max(positiveMs(this.config.liveRetryMaxMs, LIVE_RETRY_MAX_MS), this.retryFirstMs());
  }

  private setLiveState (state: MonitorScopeLiveState, error?: Error): void {
    if (this._liveState === state && error == null) return;
    this._liveState = state;
    this.callbacks.onLiveState?.(state, error);
  }

  /**
   * Pause the live monitor: closes the socket.io transport but preserves
   * accumulated state (events, streams, oldestLoadedTime, maxModified).
   * Use when the consumer's view becomes inactive (e.g. browser tab
   * hidden) so a backgrounded session doesn't keep an open WebSocket.
   *
   * Cheap to call repeatedly — no-op if already paused or stopped.
   */
  pause (): void {
    if (this.stopped || this.paused) return;
    this.liveGeneration++;
    this.clearRetry();
    if (this.monitor) {
      try { this.monitor.stop(); } catch (_) { /* ignore */ }
      this.monitor = null;
    }
    this.paused = true;
    this.setLiveState('paused');
  }

  /**
   * Resume after a pause: rebuilds the Monitor with the current
   * `maxModified` so the catch-up `events.get` returns only events
   * created/changed during the pause. No-op if not paused or already
   * stopped.
   */
  async resume (): Promise<void> {
    if (this.stopped || !this.paused) return;
    this.paused = false;
    await this.attachLiveMonitor();
  }

  /**
   * Force a live-monitor refresh: tear down the current Monitor (if any)
   * and re-attach. The fresh `attachLiveMonitor` re-runs
   * `events.get(modifiedSince=maxModified)` to catch up any events the
   * socket may have missed, and re-subscribes the socket — picking up
   * streams that didn't exist when the previous subscription was
   * established (e.g. streams created by an embedded bridge after our
   * connection's socket attached).
   *
   * Use after a known-good external write (e.g. on `hds-bridge-done`
   * postMessage) to surface the new events without waiting for the next
   * visibility-change cycle or user-driven action.
   *
   * No-op if already stopped. If currently paused, stays paused. While
   * `retrying`, opens the live updates at once.
   */
  async refresh (): Promise<void> {
    if (this.stopped) return;
    if (this.paused) return;
    if (this.monitor) {
      try { this.monitor.stop(); } catch (_) { /* ignore */ }
      this.monitor = null;
    }
    await this.attachLiveMonitor();
  }

  /**
   * Load older events beyond current scope (triggered by scroll-up).
   * Loads pageSize events older than the oldest currently loaded.
   */
  async loadMore (): Promise<{ events: Event[]; hasMore: boolean }> {
    if (!this._hasMoreOlder) {
      return { events: [], hasMore: false };
    }

    const result = await this.connection.api([
      { method: 'events.get', params: { toTime: this.oldestLoadedTime, limit: this.config.pageSize, fromTime: 0 } },
    ]);

    const events: Event[] = [];
    if (result[0] && !result[0].error && result[0].events) {
      for (const event of result[0].events) {
        this.trackEvent(event);
        events.push(event);
      }

      if (result[0].events.length < this.config.pageSize) {
        this._hasMoreOlder = false;
      }
    } else {
      this._hasMoreOlder = false;
    }

    return { events, hasMore: this._hasMoreOlder };
  }

  /**
   * Stop monitoring and clean up.
   */
  stop (): void {
    this.stopped = true;
    this.liveGeneration++;
    this.clearRetry();
    if (this.monitor) {
      // still starting: the attach in progress stops it once its first read is done
      stopQuietly(this.monitor);
      this.monitor = null;
    }
    this.setLiveState('stopped');
  }

  /** Deliver a batch of events via onEvents (preferred) or onEvent fallback */
  private deliverEvents (events: Event[]): void {
    for (const event of events) {
      this.trackEvent(event);
    }
    if (this.callbacks.onEvents) {
      this.callbacks.onEvents(events);
    } else if (this.callbacks.onEvent) {
      for (const event of events) {
        this.callbacks.onEvent(event);
      }
    }
  }

  /** Track event timestamps for pagination bookkeeping */
  private trackEvent (event: Event): void {
    if (event.time < this.oldestLoadedTime) {
      this.oldestLoadedTime = event.time;
    }
    const mod = event.modified || event.time;
    if (mod > this.maxModified) {
      this.maxModified = mod;
    }
  }
}

/** Stop a monitor, ignoring a monitor still starting (`@pryv/monitor` throws then) or already stopped. */
function stopQuietly (monitor: any): void {
  try { monitor?.stop(); } catch (_) { /* still starting: its attach stops it once started */ }
}

/** `value` when it is a finite number > 0 (rounded, at least 1), else `fallback`. */
function positiveMs (value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.max(Math.round(value), 1);
}
