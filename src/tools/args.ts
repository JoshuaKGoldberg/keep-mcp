/** Reading the values callers pass: colors by name, dates absolute or relative. */
import type { Position } from "../keep/positions.ts";

import { KeepError } from "../core/errors.ts";
import { DAY_MS, HOUR_MS } from "../core/util.ts";
import { DEFAULT_COLOR } from "../keep/nodes.ts";

const UNIT_MS = { d: DAY_MS, h: HOUR_MS, w: 7 * DAY_MS };

/** Keep's colors by the names the user uses for them. */
const COLORS = new Map([
	["blue", "BLUE"],
	["brown", "BROWN"],
	["dark blue", "CERULEAN"],
	["default", DEFAULT_COLOR],
	["gray", "GRAY"],
	["green", "GREEN"],
	["orange", "ORANGE"],
	["pink", "PINK"],
	["purple", "PURPLE"],
	["red", "RED"],
	["teal", "TEAL"],
	["white", DEFAULT_COLOR],
	["yellow", "YELLOW"],
]);
const COLOR_ALIASES = new Map([
	["cerulean", "CERULEAN"],
	["darkblue", "CERULEAN"],
	["grey", "GRAY"],
	["none", DEFAULT_COLOR],
]);
const KEEP_COLORS = new Set(COLORS.values());

/** Keep's name for a color the caller names ("dark blue" is CERULEAN). */
export function colorValue(name: string): string {
	const want = name.trim();
	const value =
		COLORS.get(want.toLowerCase()) ??
		COLOR_ALIASES.get(want.toLowerCase()) ??
		(KEEP_COLORS.has(want.toUpperCase()) ? want.toUpperCase() : undefined);
	if (!value) {
		throw new KeepError(`Colors: ${[...COLORS.keys()].join(", ")}.`);
	}
	return value;
}

/** A date argument: like 2026-11-30 (local midnight), or relative like 7d, 12h or 2w. */
export function parseDateArg(value: string): Date {
	const relative = /^\s*(\d+)\s*([dhw])\s*$/.exec(value);
	if (relative) {
		return new Date(
			Date.now() -
				Number(relative[1]) * UNIT_MS[relative[2] as keyof typeof UNIT_MS],
		);
	}
	const day = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(value);
	const date = day
		? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]))
		: new Date(value);
	if (Number.isNaN(date.getTime())) {
		throw new KeepError(
			`Dates are like 2026-11-30 or 7d (7 days ago), not ${JSON.stringify(value)}.`,
		);
	}
	return date;
}

/** A position argument: 'top', 'bottom', or a 0-based index (as a number or a string of digits). */
export function parsePosition(value: number | string | undefined): Position {
	if (value === undefined || value === "top" || value === "bottom") {
		return value ?? "top";
	}
	const index =
		typeof value === "number"
			? value
			: /^\d+$/.test(value)
				? Number(value)
				: Number.NaN;
	if (!Number.isInteger(index) || index < 0) {
		throw new KeepError(
			"position is 'top', 'bottom', or a 0-based position (a number).",
		);
	}
	return index;
}
