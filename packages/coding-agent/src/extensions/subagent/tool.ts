/**
 * The `task` tool: delegate one self-contained job to a subagent and return its final report.
 *
 * v1 runs one task per call. The model can issue several `task` calls in parallel; this tool caps
 * how many subagents run at once so a burst cannot exhaust rate limits or the context budget.
 */

import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ExtensionToolContext, ToolDefinition } from "../../core/extensions/types.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, truncateHead } from "../../core/tools/truncate.ts";
import { type AgentConfig, discoverAgents, formatAgentList } from "./agents.ts";
import { isSubagentRunActive, runSubagent } from "./run.ts";
import { taskSchema } from "./schema.ts";
import type { SubagentToolDetails } from "./types.ts";

const SUBAGENT_TOOL_NAME = "task";
const MAX_CONCURRENT_SUBAGENTS = 4;

function failureResult(
	text: string,
	details: SubagentToolDetails,
	agent?: string,
): AgentToolResult<SubagentToolDetails> {
	return {
		content: [{ type: "text", text }],
		details: { ...details, ...(agent ? { agent } : {}) },
		isError: true,
	};
}

export function createSubagentToolDefinition(): ToolDefinition<typeof taskSchema, SubagentToolDetails> {
	let active = 0;
	const waiters: Array<{ start: () => void; cancel: () => void }> = [];

	const acquire = (signal: AbortSignal | undefined): Promise<void> => {
		if (signal?.aborted) return Promise.reject(new Error("Subagent aborted"));
		if (active < MAX_CONCURRENT_SUBAGENTS) {
			active++;
			return Promise.resolve();
		}
		const { promise, resolve, reject } = Promise.withResolvers<void>();
		const waiter = {
			start: () => {
				cleanup();
				active++;
				resolve();
			},
			cancel: () => {
				cleanup();
				reject(new Error("Subagent aborted"));
			},
		};
		function onAbort(): void {
			const index = waiters.indexOf(waiter);
			if (index >= 0) waiters.splice(index, 1);
			waiter.cancel();
		}
		const cleanup = (): void => {
			signal?.removeEventListener("abort", onAbort);
		};
		waiters.push(waiter);
		signal?.addEventListener("abort", onAbort, { once: true });
		return promise;
	};

	const release = (): void => {
		active--;
		waiters.shift()?.start();
	};

	return {
		name: SUBAGENT_TOOL_NAME,
		label: "Task",
		description: [
			"Delegate a self-contained task to a subagent with its own context window and return its final report.",
			"The subagent does not see this conversation; put every needed detail in `task`.",
			"`agent` names a definition from ~/.pi/agent/agents (or .pi/agents in a trusted project); omit it for a general-purpose subagent.",
		].join(" "),
		promptSnippet: "Delegate a self-contained task to a subagent with its own context window",
		promptGuidelines: [
			"Use task for self-contained research, exploration, or implementation whose intermediate steps should not fill the main context.",
			"Give the subagent all needed context in task; it does not see this conversation.",
			"Do not use task for a single quick tool call or for work that depends on details only this conversation has.",
		],
		parameters: taskSchema,
		async execute(_toolCallId, params, signal, onUpdate, ctx: ExtensionToolContext) {
			if (isSubagentRunActive()) {
				return failureResult("Subagents cannot delegate to another subagent.", {
					status: "failed",
					turns: 0,
					error: "Subagents cannot delegate to another subagent.",
				});
			}

			const agents = discoverAgents(ctx.cwd, ctx.isProjectTrusted());
			let agent: AgentConfig | undefined;
			if (params.agent !== undefined) {
				agent = agents.find((candidate) => candidate.name === params.agent);
				if (!agent) {
					return failureResult(`Unknown agent "${params.agent}". Available agents: ${formatAgentList(agents)}.`, {
						status: "failed",
						turns: 0,
						error: `Unknown agent "${params.agent}".`,
					});
				}
			}

			try {
				await acquire(signal);
			} catch {
				return failureResult(
					"Subagent was aborted before starting.",
					{ status: "aborted", turns: 0, error: "Subagent was aborted before starting." },
					agent?.name,
				);
			}

			try {
				const result = await runSubagent({
					ctx,
					agent,
					task: params.task,
					toolCallId: _toolCallId,
					signal,
					onUpdate,
				});
				const truncation = truncateHead(result.report);
				const notice =
					result.report.length > 0 && result.status !== "completed" && result.error
						? `[Subagent ${result.status}: ${result.error}]\n\n`
						: "";
				const body =
					result.report.length === 0
						? (result.error ?? "Subagent finished without a text report.")
						: truncation.truncated
							? `${truncation.content}\n\n[Truncated: ${formatSize(DEFAULT_MAX_BYTES)} / ${DEFAULT_MAX_LINES} lines limit]`
							: truncation.content;
				const text = notice + body;
				const details: SubagentToolDetails = {
					...(agent ? { agent: agent.name } : {}),
					status: result.status,
					turns: result.turns,
					...(result.model ? { model: result.model } : {}),
					...(result.lastTool ? { lastTool: result.lastTool } : {}),
					...(result.error ? { error: result.error } : {}),
					...(truncation.truncated ? { truncated: true } : {}),
				};
				return {
					content: [{ type: "text", text }],
					details,
					...(result.usage ? { usage: result.usage } : {}),
					isError: result.status !== "completed",
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return failureResult(
					`Subagent failed: ${message}`,
					{ status: "failed", turns: 0, error: message },
					agent?.name,
				);
			} finally {
				release();
			}
		},
	};
}
