# 给 Pi 加一个内置工具（可操作清单）

> 参照实现：`packages/coding-agent/src/core/tools/git.ts`（结构照抄，内容别抄）。
> 渲染器参照：`packages/coding-agent/src/core/tools/renderers/git.ts`。

---

## 第 0 步：先定三件事

写代码前先能一句话说清：

1. **工具名** — 小写、无空格，这就是模型调用时看到的名字（`git`、`ls`、`grep`）。
2. **参数 schema** — 用 TypeBox 的 `Type.Object`。模型只能按这个填参数。
3. **两个返回值分别装什么**
   - `content` — 模型读到的文本
   - `details` — 给 UI 渲染、给后续逻辑判断用的结构化数据（**会进会话 JSONL，别塞大对象**）

---

## 第 1 步：写实现 `src/core/tools/<name>.ts`

一个文件里导出四类东西，缺一个后面都会别扭：

| 导出 | 作用 | 注意 |
| --- | --- | --- |
| `<name>Schema` | 参数 schema | `Type.Object({...})` |
| `<name>ToolSystemPromptContribution` | `{ snippet, guidelines }` | `snippet` 决定模型知不知道这工具存在 |
| `<name>Operations` + `defaultXxxOperations` | 副作用抽成可注入 | 以后要跑在远端（SSH）就换这一个实现 |
| `create<Name>ToolDefinition(cwd, options?)` | 返回 `ToolDefinition` | 主体 |
| `create<Name>Tool(cwd, options?)` | 包一层 `wrapToolDefinition` | 给 SDK 用的 `AgentTool` 形态 |

`execute` 的签名固定：

```ts
async execute(toolCallId, params, signal, onUpdate, ctx) {
  // ctx.cwd 优先于构造时传进来的 cwd（会话中途可能切目录）
  return { content: [{ type: "text", text }], details };
}
```

三条实践纪律：

- **长输出要截断**：`truncateHead(text)`（2000 行 / 50KB），命中就写进 `details.truncation`，渲染器靠它画 `[Truncated]`。
- **abort 要处理**：`signal` 被置位就把子进程 kill 掉、Promise reject `Operation aborted`。
- **期望内的失败**（不是 git 仓库、文件不存在）想给模型一句人话，就别 throw 得莫名其妙；`throw new Error(...)` 的信息模型看得见，写清楚。

---

## 第 2 步：注册（`src/core/tools/index.ts`，9 处）

漏一处 tsconfig 不一定报，运行时才炸，所以按顺序过一遍：

1. 顶部 `export { ... } from "./<name>.ts"` 块
2. 中段 `import { ... } from "./<name>.ts"`
3. `export type ToolName = ... | "<name>"`
4. `allToolNames` 的 Set 里加一行
5. `ToolsOptions` 加 `<name>?: XxxToolOptions`
6. `createToolDefinition` 的 `switch` 加 `case`
7. `createTool` 的 `switch` 加 `case`
8. `createAllToolDefinitions` 的对象字面量加一项
9. `createAllTools` 的对象字面量加一项

额外两处（可选，只影响 SDK 用户能不能直接拿到工厂）：

- `createReadOnlyToolDefinitions` / `createReadOnlyTools` —— 工具是只读的才加
- `src/index.ts` 与 `src/core/sdk.ts` 的 factory 导出列表

---

## 第 3 步：渲染器（可选，但大概率会被编译器逼着做）

写 `src/core/tools/renderers/<name>.ts`，导出 `<name>Renderers`，然后去 `renderers/index.ts` 补三处：import、export 列表、`createAllToolRenderers()` 的 map。

为什么说「被逼着做」：那个函数返回 `Record<ToolName, ToolRenderers>`。你一旦把 `"<name>"` 加进 `ToolName` 联合，这里不补就编译报错。**这是设计意图，不是麻烦**——它保证「注册了工具但忘了渲染」这种事不会漏。

不想要自定义外观也可以只写个空的 `{}`，会回落默认样式。

---

## 第 4 步：会被顶红的测试（3 处 + 1 处该主动加）

内置工具清单是**硬断言**的：

- `test/default-tools-setting.test.ts:66` 和 `:472` —— 期望数组 `["bash","edit","find","grep","ls","powershell","read","write"]`
- `test/suite/regressions/3592-no-builtin-tools-keeps-extension-tools.test.ts:81` —— 多了个 `dynamic_tool`
- `test/tool-system-prompt-contributions.test.ts` 的 `cases` 表 —— **不会自己红**，主动加一行，它校验 `promptSnippet`/`promptGuidelines` 和 definition 一致

`plan-mode-extension.test.ts` 里的清单不会红，因为那是 example 扩展自己硬编码的只读白名单。

---

## 第 5 步：验证

```bash
# 1. 类型（最常抓出漏注册）
npx tsc --noEmit

# 2. 格式
./node_modules/.bin/biome check --write packages/coding-agent/src/core/tools/<name>.ts

# 3. 定向测试
cd packages/coding-agent && npx vitest --run test/tool-system-prompt-contributions.test.ts test/default-tools-setting.test.ts

# 4. 真正跑一次
cd ../.. && ./pi-test.sh --tools +<name>
```

**不接模型也能单测工具本体**（写代码阶段最省时间的一招）：

```bash
RESOLVER_URL=$(node -p 'require("node:url").pathToFileURL(process.argv[1]).href' \
  "$PWD/packages/coding-agent/src/experimental/source-resolver.ts")
node --import "$RESOLVER_URL" --input-type=module -e '
import { createXxxToolDefinition } from "./packages/coding-agent/src/core/tools/xxx.ts";
const def = createXxxToolDefinition(process.cwd());
const r = await def.execute("t", { /* 参数 */ }, undefined, undefined, { cwd: process.cwd() });
console.log(r.content[0].text);
'
```

`execute` 的第 5 个参数是 `ExtensionToolContext`，必传，最小可用值 `{ cwd } as unknown as ExtensionToolContext`。

---

## 两个必踩的坑

**1. 新工具默认不激活。** `DEFAULT_TOOL_NAMES = ["read","bash","edit","write"]`，写在 `core/settings-manager.ts:87`。注册了不等于模型能用，要么启动时 `--tools +<name>`，要么 settings 里 `{"defaultTools": ["+<name>"]}`。这是「我明明写了工具它怎么不用」的第一嫌疑人。

**2. `ToolName` 是联合类型，不是字符串。** 任何 `Record<ToolName, ...>` 的地方（渲染器表、工具表）在你扩容后都必须补齐。反过来，这也是你确认「9 处都注册完了」的最快方式：tsc 干净基本就齐了。

---

## 提交前自检

- [ ] `tsc --noEmit` 0 错
- [ ] `biome check` 干净
- [ ] 定向测试全绿，3 处清单断言已更新
- [ ] `--tools +<name>` 实际调用一次，看到工具真的被执行
- [ ] 系统提示里出现 `- <name>: <snippet>`
- [ ] `details` 里没有大对象
