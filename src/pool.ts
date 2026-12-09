// Mehmet Mert Kaya - 2024502147

/** Generic connection pool that bounds concurrent access to a fixed list of resources. */
export class Pool<T> {
  #idle: T[];
  #waiting: ((item: T) => void)[] = [];

  constructor(items: T[]) {
    if (items.length === 0) {
      throw new Error("Pool requires at least one item");
    }
    this.#idle = [...items];
  }

  /** Borrow an idle item or wait in FIFO order until one is released. */
  acquire(): Promise<T> {
    const item = this.#idle.pop();
    if (item !== undefined) return Promise.resolve(item);
    return new Promise((resolve) => this.#waiting.push(resolve));
  }

  /** Return an item to the next waiting caller or back to the idle list. */
  release(item: T): void {
    const next = this.#waiting.shift();
    if (next) next(item);
    else this.#idle.push(item);
  }

  /** Borrow an item for the duration of `fn`, always releasing it in `finally`. */
  async use<R>(fn: (item: T) => Promise<R>): Promise<R> {
    const item = await this.acquire();
    try {
      return await fn(item);
    } finally {
      this.release(item);
    }
  }
}
