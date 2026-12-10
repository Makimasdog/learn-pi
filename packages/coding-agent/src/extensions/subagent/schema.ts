/**
 * Parameters of the `task` tool. Kept separate from the implementation so renderer-only processes
 * do not load the subagent runtime.
 */

import { Type } from "typebox";

export const taskSchema = Type.Object({
	agent: Type.Optional(
		Type.String({
			description:
				"Agent definition name from ~/.pi/agent/agents (or .pi/agents in a trusted project). Omit for a general-purpose subagent.",
		}),
	),
	task: Type.String({
		description:
			"Self-contained instructions for the subagent. It does not see this conversation, so include the goal, relevant paths, constraints, and what the final report must contain.",
	}),
});
