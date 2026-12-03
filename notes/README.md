# 学习笔记索引

这个目录存放 learn-pi 仓库的全部学习记录、笔记和译文。官方 `docs/` 目录保持原样，避免与上游 merge 冲突。

## 文档

| 文件                                       | 内容                                                                              | 状态     |
| ------------------------------------------ | --------------------------------------------------------------------------------- | -------- |
| [LEARNING.md](./LEARNING.md)               | 学习路线图：架构分层、包职责、分阶段阅读顺序、改造练习清单、仓库开发规矩          | 持续更新 |
| [how-pi-works.zh.md](./how-pi-works.zh.md) | `docs/how-pi-works.md` 中文翻译：agent 循环、上下文、会话树、接口、扩展、信任模型 | 已完成   |

## 待读原文（`packages/coding-agent/docs/`）

按学习路线图的建议顺序：

- [x] `how-pi-works.md` — 工作原理（已有译文）
- [ ] `usage.md` + `session-format.md` — 会话是 JSONL 树
- [ ] `extensions.md` — 扩展机制
- [ ] `sdk.md` / `rpc.md` — 编程方式控制 pi

## 学习进度

- 2026-11-18：仓库结构梳理，产出 LEARNING.md 与 how-pi-works 译文
- 2026-11-18：依赖安装 + 全量构建通过，`node packages/coding-agent/dist/bundle/cli.js --version` 输出 v1.5.2

## 命名约定

- `xxx.zh.md` — 官方文档的中文翻译，与原文一一对应
- `xxx.md` — 自己写的笔记/总结
