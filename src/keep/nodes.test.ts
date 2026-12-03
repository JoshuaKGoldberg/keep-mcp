import { describe, expect, it } from "vitest";

import {
	type Annotation,
	displayName,
	hasAttachments,
	type KeepNode,
} from "./nodes.ts";

describe(displayName, () => {
	it("names a recorded node by its text, its title, else its id", () => {
		expect(displayName({ id: "x", text: "milk" })).toBe("milk");
		expect(displayName({ id: "x", text: null, title: "Shopping" })).toBe(
			"Shopping",
		);
		expect(displayName({ id: "x" })).toBe("x");
	});
});

describe(hasAttachments, () => {
	const note = (annotations: Annotation[]): KeepNode => ({
		annotationsGroup: { annotations },
		id: "n",
		type: "NOTE",
	});

	it("ignores Keep's own tags", () => {
		expect(
			hasAttachments(
				note([
					{ id: "a", topicCategory: { category: "FOOD" } },
					{ taskAssist: {} },
				]),
				[],
			),
		).toBe(false);
	});

	it("counts a link, unless it was removed", () => {
		expect(hasAttachments(note([{ webLink: { url: "u" } }]), [])).toBe(true);
		expect(
			hasAttachments(
				note([{ deleted: "2026-12-03T14:00:00.000Z", webLink: { url: "u" } }]),
				[],
			),
		).toBe(false);
	});

	it("counts an image or drawing", () => {
		expect(
			hasAttachments(note([]), [
				{ id: "b", parentId: "n", type: "BLOB" } as unknown as KeepNode,
			]),
		).toBe(true);
	});
});
