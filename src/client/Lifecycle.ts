import type { ReactiveControllerHost } from "lit";

/** Undoes one piece of setup: removes a listener, clears a timer, drops a subscription. */
export type Cleanup = () => void;

/**
 * Runs `setup` each time `host` connects and the cleanup it returns each time
 * the host disconnects.
 *
 * This is the one way a component holds onto something outside itself (a
 * window listener, a timer, a settings subscription): setup and teardown are
 * written together, so neither can be forgotten, and a host that reconnects
 * gets exactly one subscription, never two.
 */
export function whileConnected(
  host: ReactiveControllerHost,
  setup: () => Cleanup | void,
): void {
  let cleanup: Cleanup | void;
  const stop = () => {
    const previous = cleanup;
    cleanup = undefined;
    previous?.();
  };
  host.addController({
    hostConnected() {
      stop();
      cleanup = setup();
    },
    hostDisconnected: stop,
  });
}

/**
 * `target.addEventListener(type, handler)`, removed again when it is undone.
 * A missing target (an optional AbortSignal) listens to nothing.
 */
export function on<K extends keyof WindowEventMap>(
  target: Window,
  type: K,
  handler: (event: WindowEventMap[K]) => void,
  options?: boolean | AddEventListenerOptions,
): Cleanup;
export function on<K extends keyof DocumentEventMap>(
  target: Document,
  type: K,
  handler: (event: DocumentEventMap[K]) => void,
  options?: boolean | AddEventListenerOptions,
): Cleanup;
export function on<K extends keyof HTMLElementEventMap>(
  target: HTMLElement,
  type: K,
  handler: (event: HTMLElementEventMap[K]) => void,
  options?: boolean | AddEventListenerOptions,
): Cleanup;
export function on<E extends Event = Event>(
  target: EventTarget | null | undefined,
  type: string,
  handler: (event: E) => void,
  options?: boolean | AddEventListenerOptions,
): Cleanup;
export function on(
  target: EventTarget | null | undefined,
  type: string,
  handler: (event: Event) => void,
  options?: boolean | AddEventListenerOptions,
): Cleanup {
  if (!target) return () => {};
  target.addEventListener(type, handler, options);
  return () => target.removeEventListener(type, handler, options);
}

/** Runs every cleanup, for a setup that holds more than one thing. */
export function all(...cleanups: (Cleanup | void)[]): Cleanup {
  return () => {
    const errors: unknown[] = [];
    for (const cleanup of cleanups.splice(0)) {
      try {
        cleanup?.();
      } catch (error) {
        errors.push(error);
      }
    }
    for (const error of errors.slice(1)) console.error(error);
    if (errors.length > 0) throw errors[0];
  };
}
