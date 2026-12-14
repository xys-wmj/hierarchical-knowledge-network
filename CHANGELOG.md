# 修改日志

本文件记录用户可见的变化，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.0.2] - 2026-12-14

处理 Obsidian 社区目录自动审查报告的全部错误与警告。

### 修复

- 移除设置页中以插件名命名的标题，改用通用分组标题；实现 `getSettingDefinitions()` 声明式设置，使设置项可在 Obsidian 1.13+ 的设置中搜索，并保留旧版本可用的 `display()` 回退。
- 删除多余的类型断言与 `TFile` 类型转换，改用 TypeScript 的类型收窄。
- 删除操作统一使用 `FileManager.trashFile()`，遵循 Obsidian 自身的“删除文件”偏好；移除插件内重复的“删除原笔记时使用回收站”选项，并同步更新文档。
- 在 `package.json` 的 `dependencies` 中声明 `@codemirror/state` 与 `@codemirror/view`。
- 重写相关样式选择器：移除全部 `!important` 与 `:has`，通过提高选择器特异性以及为文件浏览器树节点添加标记类来保持原有隐藏效果。
- 版本号提升至 `1.0.2`；最低 Obsidian 版本仍为 `1.8.0`。

## [1.0.1] - 2026-12-14

修复 Obsidian 社区目录自动审查发现的问题。

### 修复

- 将 `minAppVersion` 从 `1.5.0` 调整为实际支持的 `1.8.0`，并同步 `versions.json`，解决「使用了高于最低版本要求的 Obsidian API」错误。
- 设置页标题改用 `new Setting(...).setHeading()`，不再直接创建 HTML 标题元素。
- 清除正则中的 BOM 字符，修复「Irregular whitespace」警告。
- 清理未使用的变量和导入，滑块不再调用已弃用的 `setDynamicTooltip()`。
- 动画帧统一使用 `window.requestAnimationFrame()` / `window.cancelAnimationFrame()`，兼容弹出窗口。
- 移除 `builtin-modules` 依赖，构建脚本改用 Node.js 内置的 `module.builtinModules`。

### 变更

- 版本号提升至 `1.0.1`。

## [1.0.0] - 2026-12-14

首个公开发布版本，可作为 Obsidian 社区插件分发。

### 新增

- 通过 GitHub Releases 发布 `main.js`、`manifest.json`、`styles.css`，支持社区商店、BRAT 和手动安装，并由 Obsidian / BRAT 自动检查更新。
- 完整的开源与创作者保护文件：MIT [LICENSE](LICENSE)、版权声明、[CONTRIBUTING.md](CONTRIBUTING.md)、[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)、[SECURITY.md](SECURITY.md)、[RELEASING.md](RELEASING.md)，以及 Issue / PR 模板。
- GitHub Actions：CI 执行类型检查与生产构建；推送标签时自动校验版本一致性、生成构建证明（artifact attestation）并创建草稿 Release，审阅后再发布。
- 提交说明对齐官方最新流程：通过 [community.obsidian.md](https://community.obsidian.md) 提交，不再向 `obsidian-releases` 提 PR。

### 变更

- 版本号从 `0.1.0` 提升至 `1.0.0`。
- 构建产物 `main.js` 不再提交到仓库，改由发布工作流从标签处的源码构建并附加到 Release。
- README 增加社区商店 / BRAT / 手动安装、隐私与数据安全、兼容性、自动更新、支持与贡献等说明，并提供英文版。

### 修复

- 将 `src/main.ts` 和 `src/core/graph.ts` 中的原始 NUL 分隔符改为 `\u0000` 转义，避免文件被识别为二进制，影响 GitHub 审阅和静态扫描。

## [0.1.0] - 2026-11-27

首个可用的本地版本：把 Obsidian 原生 Graph view 升级为分层、有向、可筛选的知识网络。

### 新增

- **有向箭头与三层画布**：链接从来源指向目标；上层白色、中层浅灰、下层深蓝黑，分界线为缓慢起伏的曲线，拖动分界线可调整三层比例。
- **无边界自由拖拽**：去掉固定世界边界和网络虚线分隔；光点可跨网络、跨层带自由移动，只有跨过曲线分隔线并松开时才改变层级。
- **动态初始区间**：初次布局按每个知识网络的节点数量估算横向区间宽度，只影响自动摆放，不绘制分隔线，也不限制用户操作。
- **位置持久化 v2**：手动位置保存为绝对世界 X + 层带内相对 Y；旧版网络内相对位置自动迁移。
- **框选与多选**：`Ctrl/Cmd+点击`逐项切换选择；空白处 `Ctrl/Cmd+左键`拉框加选，长按右键拉框替换选择；拖动任一选中光点可整体移动。
- **按多数层统一换层**：多选移动后统计成员所在的视觉层，以多数层作为目标层，平票时参考拖动的主光点；少数层成员被收拢进目标层带。
- **书架式网络筛选**：按链接总数排序展示全部弱连通网络，支持改名、多选显示和层级过滤。
- **原生式搜索**：支持名称、路径、标签、别名、正文，以及引号短语、否定词和 `file:` / `path:` / `tag:` / `content:` 前缀。
- **右键长按建链**：在光点上右键长按后拖向目标光点，松开即在源笔记正文开头插入链接；支持 `Ctrl+Z` / `Ctrl+Y` 撤销和重做。
- **remember / subconscious 存档**：中层和下层自动建立镜像副本，保留原目录结构；支持屏蔽、同步和文件管理器非法拖拽修复。
- **隐藏元数据**：每篇笔记写入一行 HTML 注释元数据，在 Live Preview 和阅读模式中隐藏，源码模式可编辑。
- **空白单击重置**：左键单击空白背景清除所有光点选择，以及框选预览、悬停和提示等临时状态；搜索、书架和层级筛选保持不变。

### 修复

- 修复拖动节点或平移画布后，空白单击无法取消选择的问题：`dragMoved` 在不同手势间残留，现在每次按下鼠标都会重置。
- 修复空白单击的微小抖动被误判为拖拽的问题：平移超过 4px 才真正启动，未超过阈值不移动相机，并按单击处理。
- `Ctrl/Cmd+左键`在空白处快速单击或长按但未拉框时，也会清除选择；只有真正拖动才作为加选框选。
- 修复启动时相机偶尔缩放异常：在布局初始化、视图扫描和存档协调后重新执行自适应视图。
- 修复适配视图仍按固定范围计算的问题：现在根据当前全部光点的实际位置动态计算范围。

### 文档

- 更新 README 中的交互表、无边界拖拽、多选/整体移动、位置持久化和适配视图说明。
- 新增本修改日志。
