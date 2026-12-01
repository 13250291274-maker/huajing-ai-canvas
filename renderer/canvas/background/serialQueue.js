/** Per-key promise serialization used by the worker and tab grouping. */
export class KeyedSerialQueue {
  tails = new Map();
  run(key, work) {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const current = previous.catch(() => void 0).then(work);
    const settled = current.then(() => void 0, () => void 0);
    this.tails.set(key, settled);
    void settled.then(() => {
      if (this.tails.get(key) === settled) this.tails.delete(key);
    });
    return current;
  }
}
