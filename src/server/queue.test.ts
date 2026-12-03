import { describe, expect, it } from "vitest";

import { sleep } from "../core/util.ts";
import { Queue } from "./queue.ts";

describe(Queue, () => {
	it("runs jobs one at a time, in order, past a failure, and drains", async () => {
		const queue = new Queue();
		const order: string[] = [];
		const slow = queue.run(async () => {
			await sleep(20);
			order.push("slow");
		});
		const failing = queue.run(() => Promise.reject(new Error("boom")));
		const fast = queue.run(() => {
			order.push("fast");
			return Promise.resolve("done");
		});
		expect(queue.pending).toBe(3);
		await expect(failing).rejects.toThrow("boom");
		await slow;
		expect(await fast).toBe("done");
		await queue.drain();
		expect(order).toEqual(["slow", "fast"]);
		expect(queue.pending).toBe(0);
	});
});
