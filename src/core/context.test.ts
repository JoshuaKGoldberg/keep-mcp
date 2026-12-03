import { describe, expect, it } from "vitest";

import { byThisConversation, callerKind } from "./context.ts";

describe(callerKind, () => {
	it("names where a change came from", () => {
		expect(callerKind("bridge")).toBe("Claude app");
		expect(callerKind("bridge:672cc6e1")).toBe("Claude app");
		expect(callerKind("cc:123:abc")).toBe("Claude Code");
		expect(callerKind("cli")).toBe("shell");
		expect(callerKind(undefined)).toBeUndefined();
	});
});

describe(byThisConversation, () => {
	it("knows a Claude Code session's own changes", () => {
		expect(byThisConversation("cc:1:a", { caller: "cc:1:a", tool: "t" })).toBe(
			true,
		);
		expect(byThisConversation("cc:2:b", { caller: "cc:1:a", tool: "t" })).toBe(
			false,
		);
	});

	it("can't tell the Claude app's chats apart, so claims none", () => {
		expect(byThisConversation("bridge", { caller: "bridge", tool: "t" })).toBe(
			false,
		);
	});
});
