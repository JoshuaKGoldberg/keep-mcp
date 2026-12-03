/** Runs jobs one at a time (Keep calls and background syncs never overlap), and says how many are waiting. */
export class Queue {
	pending = 0;
	#tail: Promise<unknown> = Promise.resolve();

	/** Resolves once everything queued so far has finished. */
	drain(): Promise<void> {
		return this.run(() => Promise.resolve());
	}

	run<T>(job: () => Promise<T>): Promise<T> {
		this.pending++;
		const next = this.#tail.then(job, job).finally(() => {
			this.pending--;
		});
		this.#tail = next.catch(() => undefined);
		return next;
	}
}
