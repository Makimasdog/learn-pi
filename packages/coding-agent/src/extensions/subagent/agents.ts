/**
 * Agent definitions for the built-in subagent tool.
 *
 * An agent is a markdown file with YAML frontmatter (`name`, `description`, optional `model` and
 * `tools`) and a system prompt body. User agents live in `~/.pi/agent/agents`. Project agents live
 * in the nearest `.pi/agents` directory and are read only when the session trusts the project.
 * Project agents override user agents with the same name.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "../../config.ts";
import { parseFrontmatter } from "../../utils/frontmatter.ts";

export interface AgentConfig {
	name: string;
	description: string;
	/** Tool names the subagent may use. Undefined means every callable tool except `task`. */
	tools?: string[];
	/** Model as `provider/id`, or a bare id when it is unambiguous. */
	model?: string;
	systemPrompt: string;
	source: "user" | "project";
	filePath: string;
}

type AgentFrontmatter = {
	name?: unknown;
	description?: unknown;
	tools?: unknown;
	model?: unknown;
};

function parseToolList(value: unknown): string[] | undefined {
	const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
	const tools = raw
		.filter((tool): tool is string => typeof tool === "string")
		.map((tool) => tool.trim())
		.filter(Boolean);
	return tools.length > 0 ? tools : undefined;
}

function loadAgentsFromDir(dir: string, source: AgentConfig["source"]): AgentConfig[] {
	const agents: AgentConfig[] = [];

	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return agents;
	}

	for (const entry of entries) {
		if (!entry.name.endsWith(".md")) continue;
		if (!entry.isFile() && !entry.isSymbolicLink()) continue;

		const filePath = path.join(dir, entry.name);
		let content: string;
		try {
			content = fs.readFileSync(filePath, "utf-8");
		} catch {
			continue;
		}

		let frontmatter: AgentFrontmatter;
		let body: string;
		try {
			({ frontmatter, body } = parseFrontmatter<AgentFrontmatter>(content));
		} catch {
			continue;
		}
		if (typeof frontmatter.name !== "string" || typeof frontmatter.description !== "string") continue;

		agents.push({
			name: frontmatter.name,
			description: frontmatter.description,
			tools: parseToolList(frontmatter.tools),
			model: typeof frontmatter.model === "string" ? frontmatter.model : undefined,
			systemPrompt: body,
			source,
			filePath,
		});
	}

	return agents;
}

function findNearestProjectAgentsDir(cwd: string): string | null {
	let currentDir = cwd;
	while (true) {
		const candidate = path.join(currentDir, CONFIG_DIR_NAME, "agents");
		try {
			if (fs.statSync(candidate).isDirectory()) return candidate;
		} catch {
			// Keep walking up.
		}

		const parentDir = path.dirname(currentDir);
		if (parentDir === currentDir) return null;
		currentDir = parentDir;
	}
}

/** Load user agents, plus project agents when `includeProject` is true. */
export function discoverAgents(cwd: string, includeProject: boolean): AgentConfig[] {
	const agents = new Map<string, AgentConfig>();
	for (const agent of loadAgentsFromDir(path.join(getAgentDir(), "agents"), "user")) {
		agents.set(agent.name, agent);
	}

	if (includeProject) {
		const projectAgentsDir = findNearestProjectAgentsDir(cwd);
		if (projectAgentsDir) {
			for (const agent of loadAgentsFromDir(projectAgentsDir, "project")) {
				agents.set(agent.name, agent);
			}
		}
	}

	return Array.from(agents.values()).sort((left, right) => left.name.localeCompare(right.name));
}

/** One-line agent list for an error message. */
export function formatAgentList(agents: readonly AgentConfig[]): string {
	if (agents.length === 0) return "none";
	return agents.map((agent) => `${agent.name} (${agent.source})`).join(", ");
}
