---
name: arch-sync
description: 在新增或修改项目的 HTTP 路由、OpenAPI 契约、SQL 数据库迁移、Cloudflare 资源绑定、源码模块依赖或外部集成拓扑时，自动同步并校验 docs/architecture.md，确保项目架构图永不漂移。
---

# Architecture Sync

## 适用时机

当改动涉及以下任意一项时，收尾前必须执行本流程：

- `wrangler.jsonc` / `wrangler.json` 中的 Worker、Cron、D1/KV/R2/Service Binding 或环境变量变更
- OpenAPI 契约或 HTTP 路由增删改
- `migrations/`（或 `supabase/migrations/`、`db/migrations/`）中的表结构、外键或触发器变更
- `src/` 新增、删除模块或改变模块间 `import` 关系
- 新增外部系统集成或重大业务阶段能力

## 执行步骤

1. 若项目包含 OpenAPI 导出脚本且修改了接口契约，先运行 `npm run openapi:export`（或对应导出命令）。
2. 运行 `npm run arch:sync`（若尚未接入 `package.json`，直接运行 `node scripts/arch-sync.mjs --root <repo>`），自动刷新或初始化 `docs/architecture.md` 中 `ARCH:AUTO` 标记区的绑定、路由、ER 图与源码依赖图。
3. 检查 `docs/architecture.md` 顶部的「高层系统拓扑」Mermaid 图：
   - 仅当外部系统、核心数据流或阶段能力变化时，最小化更新该 Mermaid 图。
   - 不要手工编辑 `ARCH:AUTO` 标记内的自动生成内容。
4. 运行 `npm run arch:check`（或项目 `npm run verify`），确认架构文档与代码零漂移后再提交。
5. **可选美化联动（`archify`）**：当需要对外展示、评审或导出高清交互式 HTML/SVG/PNG 架构图时，以 `docs/architecture.md` 与源码为输入，调用全局已安装的 `archify` skill 生成独立交互图（不纳入 `npm run verify`，避免拖慢日常校验）。
