/**
 * Built-in subagent extension: registers the `task` tool, which delegates one self-contained job to
 * an in-process child agent with an isolated context window.
 *
 * The CLI loads this extension as built-in; SDK users add `createSubagentExtension()` to their
 * extension factories.
 */

import type { ExtensionFactory } from "../../core/extensions/types.ts";
import { subagentRenderers } from "./renderer.ts";
import { createSubagentToolDefinition } from "./tool.ts";

export function createSubagentExtension(): ExtensionFactory {
	return (pi) => {
		pi.registerTool({ ...createSubagentToolDefinition(), ...subagentRenderers });
	};
}

export default createSubagentExtension();
