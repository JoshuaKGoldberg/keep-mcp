import * as fs from "node:fs";

import { privateWrite } from "../core/util.ts";

/**
 * A log kept as one JSON object per line: read once, then appended to in memory and on disk, and cut back to its
 * newest lines past a size. The daemon is its only writer.
 */
export class JsonLinesLog<T> {
	#entries: T[] | undefined;
	readonly #file: string;
	readonly #keep: { bytes: number; lines: number };

	constructor(file: string, keep: { bytes: number; lines: number }) {
		this.#file = file;
		this.#keep = keep;
	}

	append(entries: T[]): void {
		const all = this.entries();
		all.push(...entries);
		fs.appendFileSync(this.#file, toLines(entries), { mode: 0o600 });
		if (fs.statSync(this.#file).size > this.#keep.bytes) {
			this.#entries = all.slice(-this.#keep.lines);
			privateWrite(this.#file, toLines(this.#entries));
		}
	}

	/** Every entry, oldest first (the log's own array: don't change it). */
	entries(): T[] {
		this.#entries ??= readLines<T>(this.#file);
		return this.#entries;
	}
}

/** The records of a JSON-lines file, skipping a line torn by a crash. */
function readLines<T>(file: string): T[] {
	let text: string;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch {
		return [];
	}
	return text.split("\n").flatMap((line) => {
		try {
			return line.trim() ? [JSON.parse(line) as T] : [];
		} catch {
			return [];
		}
	});
}

function toLines(entries: unknown[]): string {
	return entries.map((e) => JSON.stringify(e) + "\n").join("");
}
