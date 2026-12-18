# 图标体系

`web/src/icons/index.ts` 是前端唯一的图标入口，底层来自 `lucide-react`（Lucide 线性轮廓图标，ISC 许可）。

- 业务与组件代码只从 `@/icons` 导入，不直接依赖图标库。
- 图标语义、尺寸和别名：指标图标 14px、导航 16px、分组 17–18px；`ImageIcon` 是 `Image` 的别名，`ServerIcon` 是 `Server` 的别名。
- 图标默认使用 `currentColor` 描边，继承文字颜色；装饰图标保持 `aria-hidden`，可交互图标必须有可访问名称或 Tooltip。
- 新增图标：先在 `web/src/icons/index.ts` 中从 `lucide-react` 导出，再在业务侧通过 `@/icons` 使用；禁止页面自行引入第二个图标库。
