/**
 * The parts of Python's difflib that name matching relies on, ported exactly (CPython 3.13, isjunk=None, autojunk on),
 * so fuzzy matches score the same as they did in the Python version.
 */

import { byCodePoint } from "../core/util.ts";

interface Block {
	a: number;
	b: number;
	size: number;
}

/** get_close_matches(word, options, n, cutoff): the best scores first, ties broken by the larger string. */
export function closeMatches(
	word: string,
	options: string[],
	n: number,
	cutoff: number,
): string[] {
	return options
		.map((option) => ({ option, score: ratio(option, word) }))
		.filter(({ score }) => score >= cutoff)
		.sort((x, y) => y.score - x.score || byCodePoint(y.option, x.option))
		.slice(0, n)
		.map(({ option }) => option);
}

/** SequenceMatcher(None, a, b).ratio(): twice the matched characters over both lengths. */
export function ratio(aText: string, bText: string): number {
	const a = Array.from(aText); // code points, like Python's str
	const b = Array.from(bText);
	if (!a.length && !b.length) {
		return 1;
	}
	const positions = charPositions(b);
	let matched = 0;
	const queue: [number, number, number, number][] = [
		[0, a.length, 0, b.length],
	];
	for (let range = queue.pop(); range; range = queue.pop()) {
		const [alo, ahi, blo, bhi] = range;
		const block = longestMatch(a, b, positions, alo, ahi, blo, bhi);
		if (block.size) {
			matched += block.size;
			if (alo < block.a && blo < block.b) {
				queue.push([alo, block.a, blo, block.b]);
			}
			if (block.a + block.size < ahi && block.b + block.size < bhi) {
				queue.push([block.a + block.size, ahi, block.b + block.size, bhi]);
			}
		}
	}
	return (2 * matched) / (a.length + b.length);
}

/** For each character of b, where it occurs, leaving out characters too common to be useful in long strings. */
function charPositions(b: string[]): Map<string, number[]> {
	const positions = new Map<string, number[]>();
	b.forEach((ch, j) => {
		positions.set(ch, [...(positions.get(ch) ?? []), j]);
	});
	if (b.length >= 200) {
		// autojunk: a character in more than 1% of a long string isn't a useful anchor
		const limit = Math.floor(b.length / 100) + 1;
		for (const [ch, at] of positions) {
			if (at.length > limit) {
				positions.delete(ch);
			}
		}
	}
	return positions;
}

/** The longest block a[alo:ahi] and b[blo:bhi] share (difflib's find_longest_match, with no junk function). */
function longestMatch(
	a: string[],
	b: string[],
	positions: Map<string, number[]>,
	alo: number,
	ahi: number,
	blo: number,
	bhi: number,
): Block {
	let best: Block = { a: alo, b: blo, size: 0 };
	let runs = new Map<number, number>();
	for (let i = alo; i < ahi; i++) {
		const next = new Map<number, number>();
		for (const j of positions.get(a[i] ?? "") ?? []) {
			if (j < blo) {
				continue;
			}
			if (j >= bhi) {
				break;
			}
			const size = (runs.get(j - 1) ?? 0) + 1;
			next.set(j, size);
			if (size > best.size) {
				best = { a: i - size + 1, b: j - size + 1, size };
			}
		}
		runs = next;
	}
	// grow the block over characters autojunk left out of the index
	while (best.a > alo && best.b > blo && a[best.a - 1] === b[best.b - 1]) {
		best = { a: best.a - 1, b: best.b - 1, size: best.size + 1 };
	}
	while (
		best.a + best.size < ahi &&
		best.b + best.size < bhi &&
		a[best.a + best.size] === b[best.b + best.size]
	) {
		best = { ...best, size: best.size + 1 };
	}
	return best;
}
