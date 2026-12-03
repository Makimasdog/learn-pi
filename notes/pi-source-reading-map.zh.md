# pi 源码阅读路线（v1）

> 目标：读完整条「一条用户消息 → 模型流式回复 → 工具执行 → 再循环」的链路，
> 而不是把 8 万行全看完。核心在 `packages/agent`，只有 2548 行。

## 原则

1. **只追一条主线**：一条用户消息进来，到工具结果回灌、模型再次被调用为止。其他分支遇到再回头看。
2. **先数据结构，后控制流**：类型定义决定了循环长什么样。
3. **不读的东西要明确写下来**：否则一天就陷进 TUI 了。
4. 每阶段结束问自己三个问题：谁持有状态？谁负责 IO？扩展点在哪？

## 阶段 0：预热（30 分钟）

- `packages/coding-agent/docs/how-pi-works.md`（已有译文 `notes/how-pi-works.zh.md`）
- `packages/coding-agent/docs/message-types.md`
- `packages/coding-agent/docs/session-format.md`

过关：能说出 `AgentMessage` / `ToolResultMessage` / `AgentEvent` 三者的区别。

## 阶段 1：心脏 `packages/agent`（2548 行，重点）

按这个顺序读：

| 顺序 | 文件 | 行数 | 读什么 |
|---|---|---|---|
| 1 | `src/types.ts` | 551 | `AgentMessage`、`AgentTool`、`AgentContext`、`AgentEvent`、`AgentLoopConfig` |
| 2 | `src/agent-loop.ts` L172-342 `runLoop` | 170 | **双层循环**：内层跑工具，外层等 follow-up |
| 3 | `agent-loop.ts` L390-488 `streamAssistantResponse` | 98 | 流式增量怎么拼成完整 message |
| 4 | `agent-loop.ts` L518-684 `executeToolCalls*` | 166 | 串行 vs 并行、`terminate` 语义 |
| 5 | `agent-loop.ts` L814-922 `runToolCall` | 108 | before/after hook、参数校验、错误兜底 |
| 6 | `src/agent.ts` | 623 | 状态机外壳：队列、abort、事件流 |
| 7 | `src/stream-fn.ts` | 20 | 一眼看完的抽象接缝 |

过关：能白板画出 `runLoop` 的双循环，并指出「模型返回 3 个 toolCall」时事件顺序。

关键点（读的时候盯住）：
- `hasMoreToolCalls` 决定内层是否继续；`terminate` 可以提前掐断整批工具。
- `stopReason === "length"` 时所有 toolCall 直接判失败，不执行 —— 防止截断参数被执行。
- `getSteeringMessages` / `getFollowUpMessages` 的区别就是 Enter 和 Alt+Enter。

## 阶段 2：模型层 `packages/ai`（只读 3 个文件，别全看）

- `src/types.ts`（925）：统一的 `StreamFn` 签名和 provider 接口
- `src/api/openai-completions.ts`（1741）**或** `anthropic-messages.ts`（1967）：挑一个你常用的
- `src/utils/streaming-json.ts`（559）：**工具参数流式拼装**，最容易写错的地方

其余 30+ provider、OAuth、bedrock、google 全部跳过。

## 阶段 3：外壳 `packages/coding-agent`（78k 行，只读 6 处）

1. `src/main.ts`（1083）：入口怎么分流到 tui / print / rpc / json
2. `src/core/agent-session.ts`（4578）：会话层，把 agent 包成「可持久化、可恢复」
3. `src/core/system-prompt.ts`：提示词是怎么拼出来的
4. `src/core/tools/read.ts` + `edit.ts` + `bash.ts`：看一个工具的定义形状（schema + execute + renderer）
5. `src/core/extensions/types.ts`（2358）+ `src/core/extensions/runner.ts`（1576）：**扩展面**，这才是「在 pi 上加东西」的接口
6. `src/core/compaction/compaction.ts`（1104）：上下文满了怎么压

过关：能说清一个 extension 能挂哪几类 hook，以及工具是怎么注册进去的。

## 明确跳过（第一轮不要碰）

- `src/modes/interactive/interactive-mode.ts`（7307）—— TUI 主循环，跟 agent 逻辑无关
- 所有 `components/*`、`theme/*`、`easter-egg-3d.ts`（1292）
- `src/modes/rpc/*`、`export-html/*`、`package-manager.ts`（3029）
- 任何 `dist/`（编译产物）、`*.test.ts`（当字典用，不当教材）
- `packages/chord` / `durable` / `evals`：新基建，等主线读完再说

## 读法建议

- 用 `git log --oneline -- packages/agent/src/agent-loop.ts` 看它怎么长出来的，比读注释快。
- 每读完一个文件，在 `notes/` 里写 5 行摘要 + 一个疑问，不要抄代码。
- 想验证理解：给 `agent-loop.ts` 的任一分支补一个测试，跑 `npx vitest run packages/agent` 看是否按你预期挂掉。
