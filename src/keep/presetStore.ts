import * as fs from "node:fs";

import { errorText, KeepError } from "../core/errors.ts";
import { privateWrite } from "../core/util.ts";

/** A saved way of reading a list: "groceries" is the shopping list's food aisles. */
export interface Preset {
	categories?: string[];
	detail?: boolean;
	group_by?: "aisle";
	include_checked?: boolean;
	title?: string;
}

/** A preset's name as stored: what the user calls it, case and surrounding spaces aside. */
export const presetKey = (name: string): string => name.trim().toLowerCase();

/**
 * Presets by name, read from their file (again whenever it changes, say by hand) and written back whole on each
 * change. A file that doesn't read as presets is never written over: fixing it is the user's call.
 */
export class PresetStore {
	readonly #file: string;
	#loaded: undefined | { mtimeMs: number; presets: Map<string, Preset> };

	constructor(file: string) {
		this.#file = file;
	}

	/** Every preset by name. */
	all(): ReadonlyMap<string, Preset> {
		return this.#read();
	}

	delete(name: string): boolean {
		const presets = new Map(this.#read());
		const found = presets.delete(presetKey(name));
		if (found) {
			this.#write(presets);
		}
		return found;
	}

	get(name: string): Preset | undefined {
		return this.#read().get(presetKey(name));
	}

	set(name: string, preset: Preset): void {
		this.#write(new Map(this.#read()).set(presetKey(name), preset));
	}

	#read(): Map<string, Preset> {
		const mtimeMs =
			fs.statSync(this.#file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
		if (this.#loaded?.mtimeMs !== mtimeMs) {
			this.#loaded = {
				mtimeMs,
				presets: mtimeMs ? parse(this.#file) : new Map<string, Preset>(),
			};
		}
		return this.#loaded.presets;
	}

	#write(presets: Map<string, Preset>): void {
		privateWrite(
			this.#file,
			JSON.stringify(Object.fromEntries(presets), null, 1),
		);
		this.#loaded = undefined;
	}
}

/** The presets in a file, or a KeepError saying why it can't be used. */
function parse(file: string): Map<string, Preset> {
	let data: unknown;
	try {
		data = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch (error) {
		throw new KeepError(
			`The presets file (${file}) doesn't read as JSON (${errorText(error)}); fix it by hand.`,
		);
	}
	if (typeof data !== "object" || data === null || Array.isArray(data)) {
		throw new KeepError(
			`The presets file (${file}) should hold an object of presets; fix it by hand.`,
		);
	}
	return new Map(
		Object.entries(data as Record<string, Preset>).map(([name, preset]) => [
			presetKey(name),
			preset,
		]),
	);
}
