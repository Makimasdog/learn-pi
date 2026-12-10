/**
 * TUI rendering for the `task` tool.
 *
 * While the subagent runs the result content carries its latest assistant text, so the row shows
 * progress without replaying the child transcript. The final view shows the report and usage.
 */

import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import type { ToolDefinition, ToolRenderResultOptions } from "../../core/extensions/types.ts";
import { keyHint } from "../../modes/interactive/components/keybinding-hints.ts";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import type { taskSchema } from "./schema.ts";
import type { SubagentToolDetails } from "./types.ts";

function formatTokens(count: number): string {
	if (count < 1000) return String(count);
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	return `${(count / 1000000).toFixed(1)}M`;
}

function usageLine(usage: Usage | undefined): string | undefined {
	if (!usage) return undefined;
	const parts: string[] = [];
	if (usage.input) parts.push(`↑${formatTokens(usage.input)}`);
	if (usage.output) parts.push(`↓${formatTokens(usage.output)}`);
	if (usage.cacheRead) parts.push(`R${formatTokens(usage.cacheRead)}`);
	if (usage.cacheWrite) parts.push(`W${formatTokens(usage.cacheWrite)}`);
	if (usage.cost.total) parts.push(`$${usage.cost.total.toFixed(4)}`);
	return parts.length > 0 ? parts.join(" ") : undefined;
}

function resultText(result: AgentToolResult<SubagentToolDetails>): string {
	return result.content
		.filter((part) => part.type === "text")
		.map((part) => part.text)
		.join("\n")
		.trim();
}

function statusStyle(status: SubagentToolDetails["status"] | undefined): {
	icon: string;
	color: "success" | "warning" | "error" | "muted";
} {
	switch (status) {
		case "completed":
			return { icon: "✓", color: "success" };
		case "aborted":
			return { icon: "■", color: "warning" };
		case "failed":
			return { icon: "✗", color: "error" };
		default:
			return { icon: "⏳", color: "warning" };
	}
}

export const subagentRenderers: Pick<
	ToolDefinition<typeof taskSchema, SubagentToolDetails>,
	"renderCall" | "renderResult"
> = {
	renderCall(args, theme, context) {
		const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
		const label = typeof args.agent === "string" ? `task ${args.agent}` : "task";
		const preview = typeof args.task === "string" ? args.task.replace(/\s+/g, " ").trim() : "";
		text.setText(
			theme.fg("toolTitle", theme.bold(label)) +
				(preview ? theme.fg("muted", ` ${preview.length > 80 ? `${preview.slice(0, 80)}...` : preview}`) : ""),
		);
		return text;
	},
	renderResult(result, options: ToolRenderResultOptions, theme: Theme, context) {
		const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
		const details = result.details;
		const status = statusStyle(details?.status);
		const name = details?.agent ?? "subagent";
		let body = `${theme.fg(status.color, status.icon)} ${theme.fg("toolTitle", theme.bold(name))}`;

		if (details?.status === "running") {
			if (details.lastTool) body += theme.fg("muted", ` ${details.lastTool}`);
			if (details.turns > 0) body += theme.fg("dim", ` · ${details.turns} turn${details.turns === 1 ? "" : "s"}`);
		} else if (details?.status === "failed" || details?.status === "aborted") {
			body += theme.fg("error", ` ${details.error ?? details.status}`);
		}

		const output = resultText(result);
		if (output) {
			const lines = output.split("\n");
			const limit = options.expanded ? lines.length : 10;
			const shown = lines.slice(0, limit);
			body += `\n${shown.map((line) => theme.fg("toolOutput", line)).join("\n")}`;
			if (lines.length > limit) {
				body += `${theme.fg("muted", `\n... (${lines.length - limit} more lines, `)}${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
			}
		}

		if (details?.truncated) body += `\n${theme.fg("warning", "[Report truncated]")}`;
		const usage = usageLine(result.usage);
		if (usage) body += `\n${theme.fg("dim", usage)}`;
		text.setText(body);
		return text;
	},
};
