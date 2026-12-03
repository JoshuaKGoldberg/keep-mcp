/** Who is making a call and with which tool, passed down to everything that records or gates a change. */
export interface CallContext {
	/**
	 * "cc:<pid>:<id>" for a Claude Code session, "cli" from a shell, and "bridge" for a remote connector (one that
	 * claude.ai and the Claude apps reach): all of its conversations together, since claude.ai opens a new MCP session
	 * for every call and sends nothing that tells its conversations apart (so those chats can undo each other's
	 * changes, which all belong to the same person anyway).
	 */
	caller: string;
	tool: string;
}

/** A remote connector's caller: every claude.ai conversation at once. */
export const BRIDGE = "bridge";

/** Whether a change was made by the conversation asking (which the bridge can't tell). */
export function byThisConversation(
	caller: string | undefined,
	ctx: CallContext,
): boolean {
	return caller === ctx.caller && ctx.caller !== BRIDGE;
}

/** Where a call came from, for keep_history: "Claude app" (a remote connector), "Claude Code" or "shell". */
export function callerKind(caller: string | undefined): string | undefined {
	if (caller === BRIDGE || caller?.startsWith(`${BRIDGE}:`)) {
		return "Claude app"; // "bridge:<id>": a few changes logged while trying to tell its chats apart
	}
	if (caller?.startsWith("cc:")) {
		return "Claude Code";
	}
	return caller === "cli" ? "shell" : undefined;
}
