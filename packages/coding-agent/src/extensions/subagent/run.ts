/**
 * Runs one subagent turn in-process.
 *
 * The child is a plain `Agent` with its own transcript and a system prompt rebuilt for the tools it
 * may call. Its tool calls go back through the parent session's pipeline (`ctx.executeTool`), so
 * permissions, hooks, and nested-call events behave as if the parent model had issued them.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { Agent, type AgentMessage, type AgentTool, type AgentToolResult } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Model, Usage } from "@earendil-works/pi-ai";
import type { ExtensionToolContext } from "../../core/extensions/types.ts";
import { type BuildSystemPromptOptions, buildSystemPrompt } from "../../core/system-prompt.ts";
import { combineUsage } from "../../core/usage-totals.ts";
import type { AgentConfig } from "./agents.ts";
import type { SubagentToolDetails } from "./types.ts";

/** Marks work that runs inside a child agent, so a nested `task` call can be refused. */
const subagentRunScope = new AsyncLocalStorage<true>();

/** Whether the current async call chain belongs to a running subagent. */
export function isSubagentRunActive(): boolean {
	return subagentRunScope.getStore() === true;
}

const SUBAGENT_INSTRUCTIONS = [
	"You are a subagent running under a parent coding agent.",
	"Work autonomously and do not ask the user questions.",
	"You cannot delegate to another subagent.",
	"When done, reply with a self-contained report: what you found or changed, file paths, commands run, and anything the parent must know.",
	"The parent sees only your final message, so keep it concise and include the facts it needs.",
].join("\n");

export interface RunSubagentOptions {
	ctx: ExtensionToolContext;
	agent: AgentConfig | undefined;
	task: string;
	toolCallId: string;
	signal: AbortSignal | undefined;
	onUpdate: ((partial: AgentToolResult<SubagentToolDetails>) => void) | undefined;
}

export interface SubagentRunResult {
	report: string;
	status: "completed" | "failed" | "aborted";
	turns: number;
	model: string;
	lastTool?: string;
	error?: string;
	usage?: Usage;
}

/** Tool names the child may call: every callable parent tool except the subagent tool itself. */
function resolveChildToolNames(ctx: ExtensionToolContext, agent: AgentConfig | undefined): string[] {
	const available = ctx.tools.filter((tool) => tool.name !== "task");
	if (agent?.tools === undefined) return available.map((tool) => tool.name);

	const availableNames = new Set(available.map((tool) => tool.name));
	const missing = agent.tools.filter((name) => !availableNames.has(name));
	if (missing.length > 0) {
		throw new Error(
			`Agent "${agent.name}" requests tools this session cannot call: ${missing.join(", ")}. Available: ${
				available.map((tool) => tool.name).join(", ") || "none"
			}`,
		);
	}
	return agent.tools;
}

/** Wrap a parent tool so the child delegates execution to the parent's tool pipeline. */
function wrapChildTool(tool: AgentTool, ctx: ExtensionToolContext): AgentTool {
	return {
		name: tool.name,
		label: tool.label,
		description: tool.description,
		parameters: tool.parameters,
		// The child validates before execution; keep shims like the edit tool's legacy input handling
		// so the child accepts the same arguments the parent tool does.
		...(tool.prepareArguments === undefined ? {} : { prepareArguments: tool.prepareArguments }),
		...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
		...(tool.constrainedSampling === undefined ? {} : { constrainedSampling: tool.constrainedSampling }),
		...(tool.executionMode === undefined ? {} : { executionMode: tool.executionMode }),
		execute: async (_toolCallId, args, signal, onUpdate) => {
			const outcome = await ctx.executeTool(tool.name, args, { signal, onUpdate });
			return { ...outcome.result, isError: outcome.isError || outcome.result.isError === true };
		},
	};
}

/** Rebuild the session prompt for the child's exact tool set. */
function buildChildSystemPrompt(
	ctx: ExtensionToolContext,
	agent: AgentConfig | undefined,
	tools: readonly AgentTool[],
): string {
	const base: BuildSystemPromptOptions = ctx.getSystemPromptOptions();
	const names = new Set(tools.map((tool) => tool.name));
	const appendSystemPrompt = [base.appendSystemPrompt, agent?.systemPrompt.trim(), SUBAGENT_INSTRUCTIONS]
		.filter((part): part is string => Boolean(part?.trim()))
		.join("\n\n");

	return buildSystemPrompt({
		...base,
		selectedTools: [...names],
		hiddenTools: [],
		toolSnippets: Object.fromEntries(Object.entries(base.toolSnippets ?? {}).filter(([name]) => names.has(name))),
		toolGuidelines: Object.fromEntries(Object.entries(base.toolGuidelines ?? {}).filter(([name]) => names.has(name))),
		appendSystemPrompt,
	});
}

type ResolvedModel = { model: Model<any> } | { error: string };

function resolveModel(ctx: ExtensionToolContext, requested: string | undefined): ResolvedModel {
	if (requested === undefined) {
		if (!ctx.model) return { error: "No model is selected for this session." };
		return { model: ctx.model };
	}

	const slash = requested.indexOf("/");
	if (slash > 0) {
		const model = ctx.modelRegistry.find(requested.slice(0, slash), requested.slice(slash + 1));
		return model
			? { model }
			: { error: `Model "${requested}" was not found. Use "provider/id" or set a configured model.` };
	}

	const matches = ctx.modelRegistry.getModelsOfType("chat").filter((model) => model.id === requested);
	if (matches.length === 1) return { model: matches[0] };
	if (matches.length === 0) return { error: `Model "${requested}" was not found.` };
	return {
		error: `Model id "${requested}" is ambiguous; use "provider/${requested}" (${matches
			.map((model) => model.provider)
			.join(", ")}).`,
	};
}

function assistantText(message: AssistantMessage): string {
	return message.content
		.filter((part): part is { type: "text"; text: string } => part.type === "text")
		.map((part) => part.text)
		.join("\n")
		.trim();
}

function isAssistantMessage(message: AgentMessage): message is AssistantMessage {
	return message.role === "assistant";
}

export async function runSubagent(options: RunSubagentOptions): Promise<SubagentRunResult> {
	const { ctx, agent, task, signal, onUpdate } = options;
	if (signal?.aborted) {
		return { report: "", status: "aborted", turns: 0, model: "", error: "Subagent was aborted before starting." };
	}

	const resolved = resolveModel(ctx, agent?.model);
	if ("error" in resolved) {
		return { report: "", status: "failed", turns: 0, model: agent?.model ?? "", error: resolved.error };
	}
	const model = resolved.model;
	const modelName = `${model.provider}/${model.id}`;
	const toolNames = resolveChildToolNames(ctx, agent);
	const parentTools = new Map(ctx.tools.map((tool) => [tool.name, tool]));
	const childTools = toolNames.map((name) => {
		const tool = parentTools.get(name);
		if (!tool) throw new Error(`Tool "${name}" is not callable in this session.`);
		return wrapChildTool(tool, ctx);
	});
	const systemPrompt = buildChildSystemPrompt(ctx, agent, childTools);

	const child = new Agent({
		initialState: {
			systemPrompt,
			model,
			thinkingLevel: ctx.thinkingLevel ?? "off",
			tools: childTools,
		},
		streamFn: (childModel, context, streamOptions) =>
			ctx.modelRegistry.streamSimple(childModel, context, streamOptions),
		sessionId: `${ctx.sessionManager.getSessionId()}:subagent:${options.toolCallId}`,
	});

	let latestText = "";
	let lastTool: string | undefined;
	const emitUpdate = (): void => {
		if (!onUpdate) return;
		const details: SubagentToolDetails = {
			...(agent ? { agent: agent.name } : {}),
			status: "running",
			turns: child.state.messages.filter(isAssistantMessage).length,
			model: modelName,
			...(lastTool ? { lastTool } : {}),
		};
		const text = latestText.trim() || `${agent?.name ?? "Subagent"} is working...`;
		onUpdate({
			content: [{ type: "text", text: text.length > 2000 ? text.slice(-2000) : text }],
			details,
		});
	};

	const unsubscribe = child.subscribe((event) => {
		if (event.type === "tool_execution_start") {
			lastTool = event.toolName;
			emitUpdate();
		} else if (event.type === "message_end" && event.message.role === "assistant") {
			const text = assistantText(event.message as AssistantMessage);
			if (text) latestText = text;
			emitUpdate();
		}
	});

	const onAbort = (): void => child.abort();
	signal?.addEventListener("abort", onAbort, { once: true });
	try {
		if (signal?.aborted) {
			return { report: "", status: "aborted", turns: 0, model: modelName, error: "Subagent was aborted." };
		}
		await subagentRunScope.run(true, () => child.prompt(task));
	} finally {
		signal?.removeEventListener("abort", onAbort);
		unsubscribe();
	}

	const assistantMessages = child.state.messages.filter(isAssistantMessage);
	const usage = assistantMessages.reduce<Usage | undefined>(
		(total, message) => (total ? combineUsage(total, message.usage) : message.usage),
		undefined,
	);
	const lastAssistant = assistantMessages.at(-1);
	const report = latestText.trim();
	const aborted = signal?.aborted === true || lastAssistant?.stopReason === "aborted";
	const failed = !aborted && (lastAssistant?.stopReason === "error" || lastAssistant?.errorMessage !== undefined);
	const error = failed ? (lastAssistant?.errorMessage ?? "Subagent failed without an error message.") : undefined;
	const status = aborted ? "aborted" : failed || report.length === 0 ? "failed" : "completed";

	return {
		report,
		status,
		turns: assistantMessages.length,
		model: modelName,
		...(lastTool ? { lastTool } : {}),
		...(error ? { error } : {}),
		...(status === "failed" && report.length === 0 && !error
			? { error: "Subagent finished without a text report." }
			: {}),
		...(usage ? { usage } : {}),
	};
}
