# 基础玩法 MOD

包标识 `ww:mechanics`。`index.ts` 导出 `mechanics` 描述符。`simulation.json` 定义公共设置、经济和地形参数。`apps/rules/field.ts` 定义纯逻辑地图，`settings.ts` 解析对局选项，`modes.ts` 解释玩法，`placement.ts` 负责出生点与障碍物，`world.ts` 编译地图和实例覆盖。

先加载本包，再加载阵营内容。替换数值可让后续包在 `patches` 中覆盖 `settings` 或 `terrain`。物体数值与科技树保留在内容包，地图覆盖在普通插件之后应用。检查规则时可运行父级 `npm run test:maps`。

`bots.ts` 提供“生产测试”策略 `showcase`。它按当前科技和可用生产列表补充各类单位，普通单位目标为 2 个，限造 1 个的单位目标为 1 个。建成生产设施后会继续扩建基地，不下达进攻或超武指令。关闭 `lab:bots` 后仍可使用。

## 构建与迁移

包名 `@ra2remake/mechanics`。声明的运行和类型依赖包括 `@ra2remake/engine`。使用 Node.js 22 以上版本和 npm。多库工作区先在根目录执行 `npm ci` 和 `npm run build`。单独迁移时保留源码层级，将内部依赖按包名放入目标 npm workspace，先构建依赖，再在本库运行 `npm run build`。`dist` 提供 ESM，导入路径使用 `.js`。

本库有独立的 Git 历史，允许通过 npm 发布代码和规则，官方地图正文与媒体不进入发布包。迁移时核对依赖版本和本地资源，发布前检查授权及 `npm pack --dry-run` 清单。
