# AGENTS.md

迷宫弓箭手（Archer Maze）本地开发与测试约定。

## 项目命令

| 用途 | 命令 |
| --- | --- |
| 启动开发服务器（Vite，默认 http://localhost:5173/） | `npm run dev` |
| 单元测试（Vitest） | `npm test` |
| 构建（类型检查 + 打包） | `npm run build` |
| 单机离线包 | `npm run portable` |
| 局域网双人原型（需 Bun） | `npm run lan` |

依赖安装：`npm install`。

## 开发与测试必须使用 browser-skill

浏览器相关的开发验证与实机测试一律使用 **browser-skill**（`bsk` CLI，见 `skill://browser-skill`），不要另起 Playwright/Puppeteer 或直接调用 Chrome CDP。

- 先读 skill 的 `references/cooperation.md`，按流程 `bsk session start --json` → `bsk navigate` → `bsk cooperate sync --session <id>`，把返回的 `context_id` 传给后续 `click`/`fill`/`press` 等命令。
- 验证本地页面用开发服务器地址（`http://localhost:5173/`），操作前先 `snapshot`/`screenshot` 读取页面；Canvas/WebGL 交互按 `references/screenshots-and-canvas.md` 处理。
- 结束时执行 `bsk session stop <id>`，除非用户要求保留会话。
- 实机 QA 脚本位于 `scripts/qa/`（如 `live-match.mjs`、`cleave.mjs`、`startup.mjs`），在本地 Vite 开发页上通过 DOM 输入驱动，不改分数、计时、伤害或 AI。

## 其他约定

- 纯逻辑改动用 `npm test`（可指定单个测试文件：`npx vitest run src/__tests__/<name>.test.ts`）验证；`npm run build` 做类型检查。
- 性能/平衡对照脚本位于 `scripts/qa/*.ts`，用 Bun 运行（如 `bun scripts/qa/player-duel.ts --seeds=20 --detail`）。
- 保持 `docs/` 下的实测记录与代码行为一致；新增玩法或平衡改动同步更新对应文档。
