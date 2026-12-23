<!-- haots-template: 21 -->
# __NAME__ 项目开发约定

- 游戏逻辑位于 `games/__SLUG__/src/`，资源位于 `assets/`。
- 项目扩展放在 `extensions/src/`，通过 `@project/<模块名>` 引用。
- 项目设计和业务约定保存在 `docs/`，重要说明请在此文件补充链接。
- 先读 [项目上下文](docs/PROJECT-CONTEXT.md)。

## 框架资料

读取 `.haots/framework.json` 的 `path`，从该目录的 `docs/ai/AGENTS.md` 阅读通用规范，查阅 `docs/ai/FRAMEWORK.md`、`docs/ai/AI-RECIPES.md` 和 `docs/haots-api/README.md`。

需要实现细节时按该路径查看 `packages/` 和 `tools/`。共享目录由 Studio 管理，请在框架仓库中修改框架代码。

如存在 `docs/haots-shared/`，可直接从其中的 `ai/AGENTS.md` 和 `haots-api/README.md` 阅读。无法访问 Studio 目录时，可在项目概览启用离线资料。项目专属规则请写在 `docs/PROJECT-RULES.md`。此入口由 Studio 在打开项目时重新生成。
