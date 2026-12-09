/** Coordinates flushing auxiliary asset/preference stores (background, characters, sounds) before desktop window close. */
type Flusher = () => Promise<void>;

const flushers = new Set<Flusher>();

export function registerCloseFlush(flusher: Flusher): () => void {
  flushers.add(flusher);
  return () => { flushers.delete(flusher); };
}

export async function flushPendingStores(timeoutMs = 8_000): Promise<void> {
  if (!flushers.size) return;
  const work = Promise.allSettled([...flushers].map((fn) => fn()));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work,
      new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
