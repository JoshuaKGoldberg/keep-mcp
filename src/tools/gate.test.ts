import { describe, expect, it } from "vitest";

import { gate } from "./gate.ts";

const ctx = { caller: "cc:1", tool: "t" };

describe(gate, () => {
	it("hands out a token, then lets the same call through once", () => {
		const args = { items: ["a"], title: "x" };
		const token = gate(ctx, args, ["i1"], { n: 1 })?.confirm_token;
		expect(typeof token).toBe("string");
		expect(gate(ctx, { ...args, confirm: token }, ["i1"], {})).toBeUndefined();
		expect(gate(ctx, { ...args, confirm: token }, ["i1"], {})).toMatchObject({
			needs_confirm: true,
		});
	});

	it("refuses a token for other arguments, other targets, or another conversation", () => {
		const token = () => gate(ctx, { title: "x" }, ["i1"], {})?.confirm_token;
		expect(
			gate(ctx, { confirm: token(), title: "y" }, ["i1"], {}),
		).toMatchObject({ needs_confirm: true });
		expect(
			gate(ctx, { confirm: token(), title: "x" }, ["i1", "i2"], {}),
		).toMatchObject({ needs_confirm: true });
		expect(
			gate(
				{ ...ctx, caller: "cc:2" },
				{ confirm: token(), title: "x" },
				["i1"],
				{},
			),
		).toMatchObject({ needs_confirm: true });
	});

	it("never goes through on a dry run, though its token works without one", () => {
		const token = gate(
			ctx,
			{ dry_run: true, title: "x" },
			["i1"],
			{},
		)?.confirm_token;
		expect(
			gate(ctx, { confirm: token, dry_run: true, title: "x" }, ["i1"], {}),
		).toMatchObject({ needs_confirm: true });
		const again = gate(
			ctx,
			{ dry_run: true, title: "x" },
			["i1"],
			{},
		)?.confirm_token;
		expect(
			gate(ctx, { confirm: again, title: "x" }, ["i1"], {}),
		).toBeUndefined();
	});
});
