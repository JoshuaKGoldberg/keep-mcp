import { parseTime } from "../core/util.ts";
import { JsonLinesLog } from "./jsonLines.ts";

export interface ActivityEvent {
	/** For changes made elsewhere: the sync before, so the change happened between `after` and `t`. */
	after: null | string | undefined;
	by: "claude" | "elsewhere";
	event: "added" | "checked" | "deleted" | "edited" | "unchecked";
	id: string;
	item: string;
	list: string;
	list_id: string;
	t: string;
	v?: 1;
}

/** The record of list items checked, added and deleted, as syncs noticed them (Keep stores no times for list items). */
export class ActivityLog {
	/** When each item was last seen checked off. */
	#lastChecked: Map<string, string> | undefined;
	readonly #log: JsonLinesLog<ActivityEvent>;

	/** When tracking began (the model's first sync): the time given an item checked before then. */
	readonly #trackingSince: () => string;

	constructor(file: string, trackingSince: () => string) {
		this.#trackingSince = trackingSince;
		this.#log = new JsonLinesLog(file, { bytes: 3_000_000, lines: 10_000 });
	}

	/** When each of these items was checked off: as noticed by a sync, or else when tracking began. */
	checkedAt(items: readonly { id: string }[]): Map<string, string> {
		const last = this.#checkTimes();
		const since = this.#trackingSince();
		return new Map(items.map(({ id }) => [id, last.get(id) ?? since]));
	}

	read(since?: Date): ActivityEvent[] {
		const events = this.#log.entries();
		return since
			? events.filter((e) => (parseTime(e.t) ?? since) >= since)
			: [...events];
	}

	record(events: ActivityEvent[]): void {
		const versioned = events.map((e) => ({ ...e, v: 1 as const }));
		this.#log.append(versioned);
		for (const e of versioned) {
			if (e.event === "checked") {
				this.#checkTimes().set(e.id, e.t);
			}
		}
	}

	#checkTimes(): Map<string, string> {
		this.#lastChecked ??= new Map(
			this.#log
				.entries()
				.flatMap((e) => (e.event === "checked" ? [[e.id, e.t] as const] : [])),
		);
		return this.#lastChecked;
	}
}
