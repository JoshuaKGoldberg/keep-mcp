import type { CallContext } from "../core/context.ts";
import type { Result } from "../tools/define.ts";

import { BRIDGE } from "../core/context.ts";
import { errorDetail, errorText, Internal, KeepError } from "../core/errors.ts";
import { log, quote } from "../core/util.ts";
import { BY_NAME } from "../tools/index.ts";

/** How much of a KeepError's message the log keeps. */
const LOGGED_MESSAGE = 200;
/** How much of an unexpected error's message the caller sees. */
const SHOWN_ERROR = 150;

/** Run one tool call in the daemon: refuse what the caller may not do, then call it. */
export async function runTool(
	name: string,
	raw: Record<string, unknown>,
	caller: string | undefined,
): Promise<Result> {
	const tool = BY_NAME.get(name);
	if (!tool) {
		throw new KeepError(`No tool ${quote(name)}.`);
	}
	const ctx: CallContext = { caller: caller ?? "unknown", tool: name };
	if (ctx.caller === BRIDGE && tool.refuseFromBridge) {
		throw new KeepError(
			`${name} isn't available from a remote connector (it also reads web pages, which could try to steer it). The user can do it in the Keep app, or ask in Claude Code.`,
		);
	}
	const started = Date.now();
	try {
		const result = await tool.call(raw, ctx);
		log(`${name} ok ${String(Date.now() - started)}ms (${ctx.caller})`);
		return result;
	} catch (error) {
		if (error instanceof KeepError) {
			log(
				`${name} ${error.code} ${String(Date.now() - started)}ms: ${error.message.slice(0, LOGGED_MESSAGE)}`,
			);
			throw error;
		}
		log(`${name} failed: ${errorDetail(error)}`);
		if (tool.write) {
			throw new Internal(
				`Something went wrong partway (${errorText(error).slice(0, SHOWN_ERROR)}). Read the note before retrying; keep_history shows what was saved.`,
			);
		}
		throw new Internal(
			`Something went wrong (${errorText(error).slice(0, SHOWN_ERROR)}). Try again.`,
		);
	}
}
