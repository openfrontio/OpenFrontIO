export type GameEvent = object;

export interface EventConstructor<T extends GameEvent = GameEvent> {
  new (...args: any[]): T;
}

type Callback = (event: GameEvent) => void;

interface Listener {
  callback: Callback;
}

export class EventBus {
  private listeners = new Map<EventConstructor, Listener[]>();

  get ended(): boolean {
    return false;
  }

  emit<T extends GameEvent>(event: T): void {
    const listeners = this.listeners.get(event.constructor as EventConstructor);
    if (!listeners?.length) return;
    // Snapshot so unsubscribing mid-emit does not skip the next listener.
    for (const { callback } of listeners.slice()) {
      callback(event);
    }
  }

  on<T extends GameEvent>(
    eventType: EventConstructor<T>,
    callback: (event: T) => void,
  ): () => void {
    const listener: Listener = { callback: callback as Callback };
    const listeners = this.listeners.get(eventType) ?? [];
    listeners.push(listener);
    this.listeners.set(eventType, listeners);
    return () => this.remove(eventType, (l) => l === listener);
  }

  off<T extends GameEvent>(
    eventType: EventConstructor<T>,
    callback: (event: T) => void,
  ): void {
    this.remove(eventType, (l) => l.callback === callback);
  }

  private remove(
    eventType: EventConstructor,
    match: (listener: Listener) => boolean,
  ): void {
    const listeners = this.listeners.get(eventType);
    if (!listeners) return;
    const index = listeners.findIndex(match);
    if (index > -1) listeners.splice(index, 1);
  }

  /** A bus on the same events whose subscriptions all end with dispose(). */
  scope(): ScopedEventBus {
    return new ScopedEventBus(this);
  }
}

interface Subscription {
  eventType: EventConstructor;
  callback: unknown;
  unsubscribe: () => void;
}

export class ScopedEventBus extends EventBus {
  private subscriptions = new Set<Subscription>();
  private disposed = false;

  constructor(private readonly parent: EventBus) {
    super();
  }

  get ended(): boolean {
    return this.disposed || this.parent.ended;
  }

  emit<T extends GameEvent>(event: T): void {
    if (!this.ended) this.parent.emit(event);
  }

  on<T extends GameEvent>(
    eventType: EventConstructor<T>,
    callback: (event: T) => void,
  ): () => void {
    if (this.ended) return () => {};
    const subscription = {
      eventType,
      callback,
      unsubscribe: this.parent.on(eventType, (event) => {
        if (!this.ended) callback(event);
      }),
    };
    this.subscriptions.add(subscription);
    return () => this.drop(subscription);
  }

  off<T extends GameEvent>(
    eventType: EventConstructor<T>,
    callback: (event: T) => void,
  ): void {
    for (const subscription of this.subscriptions) {
      if (
        subscription.eventType === eventType &&
        subscription.callback === callback
      ) {
        this.drop(subscription);
        return;
      }
    }
  }

  private drop(subscription: Subscription): void {
    if (this.subscriptions.delete(subscription)) subscription.unsubscribe();
  }

  dispose(): void {
    this.disposed = true;
    for (const subscription of this.subscriptions) this.drop(subscription);
  }
}
