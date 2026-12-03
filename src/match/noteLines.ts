/** Lines of a note's text treated like list items: bullets, check marks, and finding the line someone means. */
import { bestMatch, doneState, stateNoun } from "./words.ts";

/** A line's bullet: "• ", "- ", "* ", "◦ ", "▪ ", "1. ", "☐ ". Whitespace must follow, so "-5 degrees" isn't one. */
const BULLET_MARK = String.raw`[-*•·◦▪☐]|\d+[.)]`;
export const BULLET = new RegExp(String.raw`^(\s*)(${BULLET_MARK})\s+`);
/** A line marked done: "✓ ", "✔ ", "☑ ", "[x] ". */
const DONE_MARK = String.raw`[✓✔☑]|\[[xX]\]`;
const DONE = new RegExp(String.raw`^(\s*)(${DONE_MARK})\s*`);
/** What comes before a line's text: its indent, bullet and check mark. */
const LINE_PREFIX = new RegExp(
	String.raw`^\s*(?:(?:${BULLET_MARK})\s+)?(?:(?:${DONE_MARK})\s*)?`,
);
/** How much deeper a sub-line sits than its line. */
const SUB_INDENT = "  ";
/** The mark checking a line off puts in front of it. */
export const CHECK_MARK = "✓ ";
/** The bullet for a list-like note with none of its own (only checked-off lines), or one that numbers its lines. */
const DEFAULT_BULLET = "• ";

/** A line without its bullet or check mark. */
export function bareLine(line: string): string {
	return line.replace(BULLET, "$1").replace(DONE, "$1").trim();
}

/**
 * Insert lines under a heading line, at the end of what sits under it, indented like that. Under a plain heading,
 * that's the bulleted run after it; under a line that's itself a list line ("• groceries"), its sub-lines (the lines
 * indented deeper), and the new lines become sub-lines too.
 */
export function insertUnderHeading(
	rows: string[],
	heading: number,
	lines: string[],
): void {
	const anchor = rows[heading] ?? "";
	const nested = isListLine(anchor);
	const depth = indentOf(anchor).length;
	let end = heading + 1;
	while (
		end < rows.length &&
		isListLine(rows[end]) &&
		(!nested || indentOf(rows[end] ?? "").length > depth)
	) {
		end++;
	}
	const first = end > heading + 1 ? rows[heading + 1] : undefined;
	const indent =
		first !== undefined
			? indentOf(first)
			: nested
				? `${indentOf(anchor)}${SUB_INDENT}`
				: "";
	rows.splice(end, 0, ...lines.map((l) => indent + l));
}

/** Whether a line is marked done, behind a bullet or not ("✓ milk", "• ✓ milk"). */
export function isDone(line: string): boolean {
	return DONE.test(line.replace(BULLET, "$1"));
}

/** A line checked off: its bullet swapped for a check mark. */
export function markDone(line: string): string {
	return line.replace(BULLET, "$1").replace(/^(\s*)/, `$1${CHECK_MARK}`);
}

/**
 * The bullet for a note's lines: the one most of them use ("• "), or "" when most lines are plain text. Checked-off
 * lines count as list lines; a numbered note, or one with only checked-off lines, gets "• ".
 */
export function noteBullet(lines: string[]): string {
	const counts = new Map<string, number>();
	let listLines = 0; // bulleted or checked off: after a shopping trip most lines are checked
	for (const line of lines) {
		const mark = BULLET.exec(line)?.[2];
		if (mark) {
			counts.set(mark, (counts.get(mark) ?? 0) + 1);
		}
		if (mark || isDone(line)) {
			listLines++;
		}
	}
	if (listLines * 2 < lines.filter((l) => l.trim()).length) {
		return "";
	}
	const [top] = [...counts.entries()].sort(([, a], [, b]) => b - a);
	return !top || /^\d/.test(top[0]) ? DEFAULT_BULLET : `${top[0]} `;
}

/** The index of the one line that `asked` names (bullets and check marks aside); only done or open ones if asked. */
export function notePick(
	lines: string[],
	asked: string,
	options: { done?: boolean } = {},
): number {
	const candidates = lines
		.map((line, index) => ({
			bare: bareLine(line),
			done: isDone(line),
			index,
		}))
		.filter((c) => c.bare);
	const { done } = options;
	return bestMatch(candidates, asked, (c) => c.bare, {
		noun: stateNoun("line", done, ["open", "checked"]),
		pickAmong: ([first]) => first,
		place: "the note",
		state: doneState((c) => c.done, done),
	}).index;
}

/** A checked-off line opened again with the note's bullet. */
export function reopen(line: string, bullet: string): string {
	return line
		.replace(BULLET, "$1")
		.replace(DONE, (_match, indent: string) => indent + bullet);
}

/** A line with new text after its indent, bullet and check mark ("• Milk" -> "• 2 gallons of milk"). */
export function withText(row: string, text: string): string {
	return (LINE_PREFIX.exec(row)?.[0] ?? "") + text;
}

/** A line's leading whitespace. */
function indentOf(line: string): string {
	return /^\s*/.exec(line)?.[0] ?? "";
}

/** Whether a line is part of a bulleted run (a bullet, a check mark, or indented under one). */
function isListLine(line: string | undefined): boolean {
	return (
		line !== undefined &&
		Boolean(line.trim()) &&
		(BULLET.test(line) || isDone(line) || /^\s/.test(line))
	);
}
