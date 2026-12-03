import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { LOG } from "./paths.ts";

const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** How Keep writes an unset time. */
export const EPOCH = "1970-01-01T00:00:00.000Z";

/** A whole number from a number or a numeric string (Keep sends sortValues as strings, and takes numbers back). */
export function asInt(v: unknown): number {
	if (typeof v === "number") {
		return Math.trunc(v);
	}
	if (typeof v === "string" && /^-?\d+$/.test(v.trim())) {
		return Number.parseInt(v, 10);
	}
	return 0;
}

/** Compare strings by code point, like Python (localeCompare would sort accents and punctuation differently). */
export function byCodePoint(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

/** value, kept within [min, max], or the fallback when there's none. */
export function clamp(
	value: number | undefined,
	min: number,
	max: number,
	fallback: number,
): number {
	return Math.max(min, Math.min(value ?? fallback, max));
}

/** A comparator for newest-first (or largest-first) by a string key; equal keys keep their order (sort is stable). */
export function descending<T>(
	keyOf: (item: T) => string,
): (a: T, b: T) => number {
	return (a, b) => byCodePoint(keyOf(b), keyOf(a));
}

/** A duration for a message: "30 seconds", "10 minutes", "an hour". */
export function duration(ms: number): string {
	const [unit, size] =
		ms % HOUR_MS === 0
			? ["hour", HOUR_MS]
			: ms % MINUTE_MS === 0
				? ["minute", MINUTE_MS]
				: ["second", SECOND_MS];
	const count = Math.round(ms / size);
	return count === 1
		? `${unit === "hour" ? "an" : "a"} ${unit}`
		: `${String(count)} ${unit}s`;
}

/** Whether a time is before `cut` (an unknown time never is). */
export function isBefore(time: string | undefined, cut: Date): boolean {
	const t = parseTime(time);
	return t !== undefined && t < cut;
}

export function loadJson<T>(file: string, fallback: T): T {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8")) as T;
	} catch {
		return fallback;
	}
}

/** This computer's time zone ("America/New_York"), which localTime's times are in. */
export const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** "the last hour", "the last 10 minutes": the span of time before now. */
export function lastSpan(ms: number): string {
	return `the last ${duration(ms).replace(/^an? /, "")}`;
}

/** "2026-12-02 21:14" in this computer's time zone. */
export function localTime(s: unknown): string | undefined {
	const d = parseTime(s);
	if (!d) {
		return undefined;
	}
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function log(line: string): void {
	try {
		fs.appendFileSync(
			LOG,
			`${logTime(new Date())} [${String(process.pid)}] ${line}\n`,
			{ mode: 0o600 },
		);
	} catch {
		// logging must never break a call
	}
}

/** A node id the way Keep's clients make them: milliseconds, then 64 random bits, in hex. */
export function newId(): string {
	return `${Date.now().toString(16)}.${crypto.randomBytes(8).toString("hex")}`;
}

/** A label id the way Keep's clients make them: "tag.", 12 random characters, then milliseconds in hex. */
export function newLabelId(): string {
	const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
	const random = Array.from({ length: 12 }, () =>
		alphabet.charAt(crypto.randomInt(alphabet.length)),
	).join("");
	return `tag.${random}.${Date.now().toString(16)}`;
}

export function now(): string {
	return new Date().toISOString();
}

/**
 * A time Keep or this tool wrote ("2026-12-02T21:14:05.123Z"), to the second. Keep's times are always UTC; a few
 * carry a millisecond (EPOCH plus 1 ms marks some tombstones), so only the first 19 characters count.
 */
export function parseTime(s: unknown): Date | undefined {
	if (typeof s !== "string" || s.length < 19) {
		return undefined;
	}
	const d = new Date(s.slice(0, 19) + "Z");
	return Number.isNaN(d.getTime()) ? undefined : d;
}

export function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** A positive number, or the fallback for anything else (0 included, like Python's `x or default`). */
export function positiveOr(
	value: number | undefined,
	fallback: number,
): number {
	return value !== undefined && value > 0 ? value : fallback;
}

/**
 * Write a file only the user can read, whole or not at all, making its folder if need be (one daemon owns each file, so
 * the temporary name can't collide).
 */
export function privateWrite(file: string, text: string): void {
	fs.mkdirSync(path.dirname(file), { mode: 0o700, recursive: true });
	const tmp = `${file}.tmp`;
	fs.writeFileSync(tmp, text, { mode: 0o600 });
	fs.renameSync(tmp, file);
}

/** A value quoted for a message: "Milk", or "" when there's none. */
export function quote(text: string | undefined): string {
	return JSON.stringify(text ?? "");
}

/** A random ten-digit number, the size Keep's clients use for sortValues and session ids. */
export function randomTenDigits(): number {
	return crypto.randomInt(1_000_000_000, 10_000_000_000);
}

export function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A log line's time, local like the rest of the log: "2026-12-03T01:32:19". */
function logTime(d: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
