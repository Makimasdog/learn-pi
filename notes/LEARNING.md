# Pi 学习指南（learn-pi）

> 这是 earendil-works/pi 的 fork。Pi 是一个**极简、可扩展的 coding agent 骨架（harness）**。
> 它的设计哲学：核心只做"agent 循环 + 会话 + 工具"，其他一切（sub-agent、plan mode 等）都靠扩展自己长出来。
> 非常适合学习"一个 coding agent 到底是怎么工作的"。

## 一、整体架构（自底向上）

```
┌─────────────────────────────────────────────┐
│  apps/ (p2, p2-mac, p3)  实验性应用          │
├─────────────────────────────────────────────┤
│  packages/coding-agent   ← pi CLI 本体       │
│    modes/ (interactive TUI / print / rpc)    │
│    core/  (会话、系统提示词、工具、压缩...)   │
│    extensions/ (内置扩展: mcp, codemode...)  │
├──────────────┬──────────────────────────────┤
│ packages/tui │  终端 UI 组件库（编辑器、布局）│
├──────────────┴──────────────────────────────┤
│  packages/agent   ← agent 循环（心脏,~2500行）│
├─────────────────────────────────────────────┤
│  packages/ai      ← 统一多厂商 LLM API        │
├─────────────────────────────────────────────┤
│  支撑包: mcp / schema / telemetry / env      │
│  chord / durable / codemode / evals          │
└─────────────────────────────────────────────┘
```

| 包 | 作用 | 学习优先级 |
|---|---|---|
| `packages/agent` | agent 循环：发消息→模型流式回复→执行工具→再循环 | ★★★ 必读 |
| `packages/ai` | 把 OpenAI/Anthropic/Google 等 API 统一成一套接口 | ★★★ 必读 |
| `packages/coding-agent` | pi CLI：会话管理、系统提示词、内置工具、扩展加载 | ★★★ 必读 |
| `packages/tui` | 终端渲染、编辑器、键绑定、主题 | ★★ 按需 |
| `packages/mcp` | MCP 协议支持 | ★★ 按需 |
| `packages/chord` / `durable` | 跨进程对象运行时 / 持久化执行（新基建） | ★ 先跳过 |
| `packages/evals` | 评测 | ★ 先跳过 |

## 二、一次对话的生命周期（先建立心智模型）

1. 你在编辑器输入 → prompt 模板展开 → 变成 user 消息
2. `agent-session` 把**会话树的当前分支**转成模型消息（user/assistant/toolResult）
3. 拼系统提示词（基础指令 + AGENTS.md 等上下文文件）+ 工具定义 + skill 描述
4. `packages/ai` 把请求发给具体厂商，流式返回
5. 模型要调工具 → `agent-loop` 执行（bash/read/edit...）→ 结果回填 → 继续循环
6. 所有事件写入 JSONL 会话文件（树形结构，每条有 id/parent，可分支、可回溯）
7. 上下文太长 → compaction 插入摘要条目，替代旧消息（原始记录仍在树里）

官方文档：`packages/coding-agent/docs/how-pi-works.md`（强烈建议第一篇精读）

## 三、分阶段路线

### 阶段 0：跑起来（半天）
```bash
# 需要 Node.js >= 22.19
npm install
npm run build
node packages/coding-agent/dist/bundle/cli.js   # 从源码构建的 pi
```
- Windows 注意事项看 `docs/windows.md`
- 进去后 `/login` 配一个模型，随便给它个任务，感受交互
- 跑测试用根目录 `pi-test.bat`（会屏蔽真实 API key，防止误跑 e2e）
- **不要直接 `npm test`**：包含会烧钱的 e2e 测试

### 阶段 1：读文档建立全貌（1 天）
按顺序读 `packages/coding-agent/docs/` 下：
1. `how-pi-works.md` — 工作原理
2. `usage.md` + `session-format.md` — 会话是 JSONL 树，理解分支/回溯
3. `extensions.md` — 扩展机制（pi 的灵魂）
4. `sdk.md` / `rpc.md` — 编程方式控制 pi

### 阶段 2：精读 agent 循环（2-3 天，核心中的核心）
`packages/agent/src/` 只有 6 个文件，共 ~2500 行，按此顺序：
1. `types.ts`（551 行）— 消息、事件、工具的类型定义，先看懂数据形状
2. `agent.ts`（623 行）— Agent 类：状态机、事件发射、 steering/follow-up 队列
3. `agent-loop.ts`（952 行）— 真正的循环：流式消费、工具调用、错误处理、重试

读法：在 `agent-loop.ts` 里找到"收到 toolCall → 执行 → 回填 toolResult → 再次请求"的主干，
其他分支（abort、steering、overflow）第一遍先跳过。

### 阶段 3：精读 pi-ai（2 天）
`packages/ai/src/`：
- `types.ts` — 统一的 Message/Model/Usage 抽象
- `api/` — 各 API 协议（openai-completions、anthropic-messages...）的适配
- `providers/` — 厂商配置
- 注意：`models.generated.ts` 是生成的，**永远不要手改**（改 `catalog/` 再重新生成）

关键问题带着读：不同厂商的流式格式差异是如何被抹平成一套事件的？

### 阶段 4：精读 coding-agent 核心（3-5 天）
`packages/coding-agent/src/core/` 按主题挑着读：
- 会话：`agent-session.ts` → `session-manager.ts`（JSONL 树怎么存取）
- 提示词：`system-prompt.ts`（系统提示词怎么拼出来的）
- 工具：`tools/`（bash/read/edit/grep 等内置工具的实现与权限）
- 压缩：`compaction/`（上下文满了怎么办）
- 扩展加载：`extensions/` + `resource-loader.ts`
- 入口链路：`cli.ts` → `main.ts` → `modes/interactive/`

### 阶段 5：动手改造（学习的真正开始）
见下面练习清单。扩展开发看 `examples/extensions/` 里的现成例子。

## 四、改造练习（由易到难）

1. **改主题**：`src/modes/interactive/theme/*.json`，做个自己的配色 → 熟悉资源加载
2. **写个 slash command 扩展**：如 `/todo`，参考 `examples/extensions/` → 熟悉扩展 API
3. **写个自定义工具扩展**：如查询本地笔记的工具 → 理解工具注册与 schema 校验
4. **改系统提示词**：在 `system-prompt.ts` 加一段自己的规则，观察行为变化
5. **写 skill / prompt template**：`docs/skills.md`、`docs/prompt-templates.md`
6. **实现 sub-agent 扩展**：官方故意不内置，用 SDK + 自定义工具做一个 → 综合大练习
7. **实现 plan mode 扩展**：同上，社区有现成包可对照
8. **接一个自定义 provider**：`docs/custom-provider.md`，比如接本地 ollama/llama.cpp

每做一个练习：`npm run check` 必须全绿；相关测试用
`node node_modules/vitest/dist/cli.js --run test/xxx.test.ts`（在包目录下）。

## 五、这个仓库的开发规矩（改代码前必看 AGENTS.md）

- 只用 **erasable TypeScript**（Node strip-only）：禁 `enum`、`namespace`、参数属性、`import =`
- 禁 inline import（`await import()`），只用顶层 import
- 禁 `any`；类型已保证的东西不做运行时检查
- coding-agent 里取资源路径用 `src/config.ts` 的 helper，别直接用 `__dirname`
- 改完代码跑 `npm run check`（不是 build，build 不做类型检查）
- 键绑定必须走 `DEFAULT_*_KEYBINDINGS`，不许硬编码按键
- 供应链很严格：依赖精确锁版本，lockfile 变更要 `PI_ALLOW_LOCKFILE_CHANGE=1`

## 六、学习心法

- **trace 一条消息**：从敲下回车到工具执行完，用断点/日志跟一遍完整链路，胜过读十遍代码
- 会话文件在 `~/.pi/agent/sessions/`（JSONL），直接打开看树结构，理解会具象很多
- pi 作者 badlogic 定期公开自己开发 pi 的真实 session（HuggingFace: badlogicgames/pi-mono），
  看"作者怎么用 pi 改 pi"是最快的进阶方式
- 遇到不懂的设计先查 `docs/`，这个仓库文档密度非常高
