/** What kind of failure an error is, for callers that act on it (a remote connector, tests) rather than read it. */
export type ErrorCode =
	| "ambiguous"
	| "internal"
	| "not_found"
	| "refused"
	| "signed_out"
	| "unavailable";

/** A refusal or failure to report to the caller as it is: its message is written for Claude to read. */
export class KeepError extends Error {
	readonly code: ErrorCode = "refused";
	override name = "KeepError";
}

/** A name that fits several things; the message lists the candidates. */
export class Ambiguous extends KeepError {
	override readonly code = "ambiguous";
	override name = "Ambiguous";
}

/** Something broke that shouldn't have (a bug): for a change, part of it may have been saved. */
export class Internal extends KeepError {
	override readonly code = "internal";
	override name = "Internal";
}

/** Nothing matched. */
export class NotFound extends KeepError {
	override readonly code = "not_found";
	override name = "NotFound";
}

/** The shared Chrome isn't signed in to Google. */
export class SignedOut extends KeepError {
	override readonly code = "signed_out";
	override name = "SignedOut";
}

/** Chrome, the network or Google didn't answer. */
export class Unavailable extends KeepError {
	override readonly code = "unavailable";
	override name = "Unavailable";
}

/** The stack of anything thrown (for the log), else its message. */
export function errorDetail(error: unknown): string {
	return error instanceof Error
		? (error.stack ?? error.message)
		: String(error);
}

/** The error a daemon's reply describes, as the same class on this side of the socket. */
export function errorFromCode(code: ErrorCode, message: string): KeepError {
	switch (code) {
		case "ambiguous":
			return new Ambiguous(message);
		case "internal":
			return new Internal(message);
		case "not_found":
			return new NotFound(message);
		case "refused":
			return new KeepError(message);
		case "signed_out":
			return new SignedOut(message);
		case "unavailable":
			return new Unavailable(message);
	}
}

/** The message of anything thrown. */
export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
