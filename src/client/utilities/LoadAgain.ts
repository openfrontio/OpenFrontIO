/** How long to wait before each new try, in seconds. */
const WAITS = [2, 5, 15, 60];

/**
 * Loads something once for everyone who asks, such as the code behind a kind of card.
 * While it fails it is tried again, so what is on screen gets it too, with one warning
 * for all tries. After the last one it is given up, until somebody asks again.
 */
export function loadAgain<T>(
  what: string,
  load: () => Promise<T>,
): () => Promise<T> {
  let loading: Promise<T> | undefined;
  let hasWarned = false;
  const attempt = async (tries: number): Promise<T> => {
    try {
      return await load();
    } catch (error) {
      if (!hasWarned) console.warn(`Failed to load ${what}:`, error);
      hasWarned = true;
      if (tries === WAITS.length) {
        loading = undefined;
        throw error;
      }
      await new Promise((done) => setTimeout(done, WAITS[tries] * 1000));
      return attempt(tries + 1);
    }
  };
  return () => (loading ??= attempt(0));
}
