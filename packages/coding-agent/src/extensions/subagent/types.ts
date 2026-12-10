/**
 * Data the `task` tool puts in its model-visible result details.
 *
 * The full subagent transcript stays out of the session file; details only carry the fields the
 * TUI and later tooling need.
 */

export type SubagentStatus = "running" | "completed" | "failed" | "aborted";

export interface SubagentToolDetails {
	/** Agent definition name, or undefined for a generic subagent. */
	agent?: string;
	status: SubagentStatus;
	/** Assistant turns the subagent took. */
	turns: number;
	/** `provider/id` of the model the subagent ran on. */
	model?: string;
	/** Tool the subagent called most recently. */
	lastTool?: string;
	/** Whether the report returned to the parent was truncated. */
	truncated?: boolean;
	/** Failure or abort message. */
	error?: string;
}
