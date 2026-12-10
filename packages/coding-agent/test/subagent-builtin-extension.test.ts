/**
 * Tests for the built-in subagent extension: agent discovery, prompt isolation, and the real
 * parent-session tool pipeline (nested tool calls) through the test harness.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_DIR_NAME } from "../src/config.ts";
import { discoverAgents } from "../src/extensions/subagent/agents.ts";
import { createSubagentExtension } from "../src/extensions/subagent/index.ts";
import type { SubagentToolDetails } from "../src/extensions/subagent/types.ts";
import { createHarness, getToolResult, type Harness } from "./suite/harness.ts";

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
	return result.content
		.filter((part): part is { type: "text"; text: string } => part.type === "text")
		.map((part) => part.text)
		.join("\n");
}

function createProjectAgent(cwd: string, name: string, body = ""): void {
	const dir = join(cwd, CONFIG_DIR_NAME, "agents");
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, `${name}.md`),
		["---", `name: ${name}`, `description: ${name} test agent`, "tools: read", "---", body].join("\n"),
	);
}

describe("built-in subagent agent discovery", () => {
	it("loads project agents only when the project is trusted", () => {
		const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		const root = mkdtempSync(join(tmpdir(), "pi-subagent-agents-"));
		process.env.PI_CODING_AGENT_DIR = join(root, "agent");
		try {
			const project = join(root, "project");
			createProjectAgent(project, "worker", "You inspect files.");
			writeFileSync(join(project, CONFIG_DIR_NAME, "agents", "bad.md"), "---\n[unclosed\n---\nignored");

			expect(discoverAgents(project, false)).toEqual([]);
			const agents = discoverAgents(project, true);
			expect(agents.map((agent) => agent.name)).toEqual(["worker"]);
			expect(agents[0].source).toBe("project");
			expect(agents[0].tools).toEqual(["read"]);
			expect(agents[0].systemPrompt.trim()).toBe("You inspect files.");
		} finally {
			if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
			rmSync(root, { recursive: true });
		}
	});
});

describe("built-in subagent task tool", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	async function createSubagentHarness(): Promise<Harness> {
		const harness = await createHarness({ extensionFactories: [createSubagentExtension()] });
		harnesses.push(harness);
		harness.settingsManager.setProjectTrusted(true);
		return harness;
	}

	it("runs the child in the parent tool pipeline and returns its report", async () => {
		const harness = await createSubagentHarness();
		expect(harness.session.getActiveToolNames()).toContain("task");
		expect(harness.session.systemPrompt).toContain("- task:");
		createProjectAgent(harness.tempDir, "worker", "Use read to inspect files.");
		writeFileSync(join(harness.tempDir, "note.txt"), "alpha");

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("task", { agent: "worker", task: "read note.txt" }), {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage(fauxToolCall("read", { path: "note.txt" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("The note says alpha."),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("delegate");

		const result = getToolResult(harness, "task");
		expect(result.isError).not.toBe(true);
		expect(textOf(result)).toContain("The note says alpha.");
		const details = result.details as unknown as SubagentToolDetails;
		expect(details.agent).toBe("worker");
		expect(details.status).toBe("completed");
		expect(details.turns).toBeGreaterThanOrEqual(2);

		const nestedRead = harness
			.eventsOfType("tool_execution_start")
			.find((event) => event.parentToolCallId !== undefined && event.toolName === "read");
		expect(nestedRead).toBeDefined();
	});

	it("rebuilds the child prompt for the tools the child can call", async () => {
		const harness = await createSubagentHarness();
		createProjectAgent(harness.tempDir, "worker", "Only inspect files.");
		const childContexts: string[] = [];

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("task", { agent: "worker", task: "inspect" }), {
				stopReason: "toolUse",
			}),
			(context) => {
				childContexts.push(JSON.stringify(context.messages));
				return fauxAssistantMessage("child report");
			},
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("delegate");

		expect(childContexts).toHaveLength(1);
		// The child has `read` but not `task`, so the parent's tool declarations cannot leak through.
		expect(childContexts[0]).toContain("Only inspect files.");
		expect(childContexts[0]).toContain("read");
		expect(childContexts[0]).not.toContain('"name":"bash"');
		expect(childContexts[0]).not.toContain("Delegate a self-contained task");
	});

	it("runs a general subagent without an agent definition", async () => {
		const harness = await createSubagentHarness();
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("task", { task: "say hello" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("hello from the child"),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("delegate");

		const result = getToolResult(harness, "task");
		expect(textOf(result)).toContain("hello from the child");
		const details = result.details as unknown as SubagentToolDetails;
		expect(details.agent).toBeUndefined();
		expect(details.status).toBe("completed");
	});

	it("aborts the child when the parent run is aborted", async () => {
		const harness = await createSubagentHarness();
		createProjectAgent(harness.tempDir, "worker");
		const childStarted = Promise.withResolvers<void>();
		let releaseChild: (() => void) | undefined;

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("task", { agent: "worker", task: "inspect" }), {
				stopReason: "toolUse",
			}),
			() => {
				childStarted.resolve();
				return new Promise((resolve) => {
					releaseChild = () => resolve(fauxAssistantMessage("late report"));
				});
			},
			fauxAssistantMessage("done"),
		]);

		const run = harness.session.prompt("delegate");
		await childStarted.promise;
		harness.session.abort();
		releaseChild?.();
		await run;

		const result = getToolResult(harness, "task");
		expect(result.isError).toBe(true);
		expect((result.details as unknown as SubagentToolDetails).status).toBe("aborted");
	});

	it("reports an unknown agent as a failed tool result", async () => {
		const harness = await createSubagentHarness();
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("task", { agent: "missing", task: "inspect" }), {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("delegate");

		const result = getToolResult(harness, "task");
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("Unknown agent");
		expect((result.details as unknown as SubagentToolDetails).status).toBe("failed");
	});
});
