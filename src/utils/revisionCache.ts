/** Small in-memory cache: share pending loads and forget failed/stale entries. */
export class RevisionCache<T> {
	private entries = new Map<string, Promise<T>>();
	private pending = new Map<string, Promise<T>>();

	constructor(private readonly capacity = 2) {
		if (!Number.isSafeInteger(capacity) || capacity < 1) {
			throw new RangeError("Cache capacity must be a positive safe integer");
		}
	}

	get(key: string, load: () => Promise<T>): Promise<T> {
		const existing = this.entries.get(key);
		if (existing) {
			this.entries.delete(key);
			this.entries.set(key, existing);
			return existing;
		}
		const inFlight = this.pending.get(key);
		if (inFlight) return inFlight;
		const pending = Promise.resolve()
			.then(load)
			.then(
				(value) => {
					// clear() can invalidate a load while its promise is still settling.
					// Only the current load may publish or remove this key's entry.
					if (this.pending.get(key) === pending) {
						this.pending.delete(key);
						this.entries.set(key, pending);
						while (this.entries.size > this.capacity) {
							this.entries.delete(this.entries.keys().next().value!);
						}
					}
					return value;
				},
				(error: unknown) => {
					if (this.pending.get(key) === pending) this.pending.delete(key);
					throw error;
				},
			);
		// Pending loads are not LRU entries: evicting an unfinished parse would
		// start duplicate work when more documents are open than the capacity.
		this.pending.set(key, pending);
		return pending;
	}

	clear(): void {
		this.entries.clear();
		this.pending.clear();
	}
}
