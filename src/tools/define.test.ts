import { describe, expect, it } from "vitest";

import type { ToolSpec } from "./define.ts";

import { KeepError } from "../core/errors.ts";
import { must } from "../testing/fakeKeep.ts";
import { normalize, validate } from "./define.ts";
import { BY_NAME } from "./index.ts";

const tool = (name: string): ToolSpec => must(BY_NAME.get(name), name);

describe(normalize, () => {
	it("forgives the usual slips", () => {
		expect(
			normalize(tool("keep_append"), { items: "milk", list: "shopping" }),
		).toEqual({ lines: ["milk"], title: "shopping" });
		expect(
			normalize(tool("keep_check_item"), { lines: ["milk"], name: "shopping" }),
		).toEqual({ items: ["milk"], title: "shopping" });
		expect(
			normalize(tool("keep_append"), { lines: ["milk", " "], title: "x" }),
		).toEqual({ lines: ["milk"], title: "x" });
	});

	it("drops null and blank values", () => {
		expect(
			normalize(tool("keep_check_item"), { all_except: null, title: "x" }),
		).toEqual({ title: "x" });
		expect(
			normalize(tool("keep_update_note"), { color: " ", title: "x" }),
		).toEqual({ title: "x" });
		expect(
			normalize(tool("keep_move_item"), {
				item: "a",
				position: "",
				title: "x",
			}),
		).toEqual({ item: "a", title: "x" });
	});

	it("keeps a real argument, and leaves a second name for the same one to be refused", () => {
		expect(normalize(tool("keep_labels"), { name: "x" })).toEqual({
			name: "x",
		});
		expect(() => {
			validate(
				tool("keep_read"),
				normalize(tool("keep_read"), { list: "A", note: "B" }),
			);
		}).toThrow(/Unknown arguments/);
	});
	it("refuses names that would reach an object's prototype", () => {
		expect(() =>
			normalize(
				tool("keep_read"),
				JSON.parse('{"__proto__": {"x": 1}, "title": "a"}') as Record<
					string,
					unknown
				>,
			),
		).toThrow(KeepError);
	});

	it("drops an empty list as not given, and keeps a blank where blank means something", () => {
		expect(
			normalize(tool("keep_check_item"), { all_except: [" "], title: "x" }),
		).toEqual({ title: "x" });
		expect(
			normalize(tool("keep_create"), { body: "hi", items: " ", title: "x" }),
		).toEqual({ body: "hi", title: "x" });
		expect(
			normalize(tool("keep_update_note"), { new_title: "", title: "x" }),
		).toEqual({ new_title: "", title: "x" });
	});
});

describe(validate, () => {
	it("refuses unknown and missing arguments, and values outside an enum", () => {
		expect(() => {
			validate(tool("keep_read"), { bogus: 1 });
		}).toThrow(/Unknown arguments/);
		expect(() => {
			validate(tool("keep_append"), { title: "x" });
		}).toThrow(/lines is required/);
		expect(() => {
			validate(tool("keep_convert"), { title: "x", to: "x" });
		}).toThrow(/one of/);
	});

	it("refuses control characters, except newlines and tabs in note text", () => {
		expect(() => {
			validate(tool("keep_append"), { lines: ["a\rb"], title: "x" });
		}).toThrow(KeepError);
		expect(() => {
			validate(tool("keep_create"), { body: "a\n\tb", title: "x" });
		}).not.toThrow();
		expect(() => {
			validate(tool("keep_create"), { body: "a\u0007b", title: "x" });
		}).toThrow(KeepError);
	});
});

describe("tool descriptions", () => {
	it("hold no unfilled template text", () => {
		for (const spec of BY_NAME.values()) {
			expect([spec.name, spec.description]).not.toEqual([
				spec.name,
				expect.stringContaining("${"),
			]);
		}
	});
});
