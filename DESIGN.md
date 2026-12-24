# DESIGN.md — 湘典 SiongDict 前端设计规范

> 本文件为湘典 SiongDict Android 客户端（Kotlin + Jetpack Compose + Material 3）的**统一前端设计系统规范**。
> 所有页面、弹窗、卡片与数据可视化画布的新增与重构均须遵守本规范；开发协作与红线请见 [AGENTS.md](./AGENTS.md)。

## 1. 设计理念：当代典籍 · 墨韵朱砂

湘典是一款面向汉语方言学与音韵学研究的离线工具书与研究工作台。界面设计遵循四项核心原则：

1. **学术克制，内容为王**：以汉字字头、国际音标（IPA）、释义注释与方言分布为视觉主角，界面控件退居二线，杜绝默认 Material 3 紫灰容器与高饱和纯色造成的视觉噪音。
2. **纸面层次（Surface Hierarchy）**：通过宣纸画布底色、卡片表面、嵌套容器与 `1.dp` 细腻描边建立清晰的空间层次，在浅色、护眼与深色三套模式下均保持锐利区隔。
3. **护眼与夜读一等公民**：护眼模式（古籍暖纸）与系统深色模式（松烟夜读）均拥有独立设计的完整语义色板，覆盖顶栏、卡片、弹窗与三维／地理画布，禁止在业务组件中散落 `Color.White`、`Color.Black` 或裸十六进制色值。
4. **可触达与高效率**：所有交互控件遵循最小触控尺寸规范，高频设置（护眼、简体渲染、更新）前置，复杂列表提供即时检索与状态反馈。

---

## 2. 色彩系统（Color Tokens）

唯一真源：`app/src/main/java/org/siongdict/app/ui/theme/Theme.kt`。

### 2.1 三套基础 Material 3 语义色板

| 语义 Token | 浅色模式（宣纸白） | 护眼模式（古籍暖纸） | 深色模式（松烟夜读） | 用途 |
| --- | --- | --- | --- | --- |
| `primary` | `#8C1D18` | `#8A221C` | `#E26660` | 品牌主色、选中态、主按钮、强调链接 |
| `onPrimary` | `#FFFFFF` | `#FFFFFF` | `#330A08` | 主色上的文字与图标 |
| `primaryContainer` | `#FCEAE8` | `#EDD8D3` | `#5E1B18` | 主色柔和容器（图标底盘、徽章） |
| `onPrimaryContainer` | `#5C100C` | `#55120E` | `#FFDAD6` | 主色容器上的文字与图标 |
| `background` | `#FAF8F5` | `#F2EEE6` (`EyeCareBackground`) | `#131211` | 页面画布底层背景 |
| `surface` | `#FFFFFF` | `#F9F6EF` | `#1C1A18` | 词条卡片、弹窗主体、控制面板表面 |
| `surfaceContainerLow` | `#F5F2EC` | `#ECE6D9` | `#211F1C` | 搜索栏槽、分组设置卡片、嵌套同源词区 |
| `surfaceContainer` | `#EFECE5` | `#E5DFD1` | `#272420` | 模式分段槽、弱强调容器 |
| `surfaceContainerHigh` | `#E8E4DB` | `#DDD6C6` | `#302C28` | 按压态、次级浮层 |
| `onBackground` / `onSurface` | `#1C1917` | `#2B2620` | `#ECE7DF` | 正文、字头、主标题墨色 |
| `onSurfaceVariant` | `#5C5752` | `#61584D` | `#A8A095` | 注释、副标题、辅助说明 |
| `outline` | `#D5CFC5` | `#CBBFA9` | `#4A443E` | 输入框边框、控件轮廓 |
| `outlineVariant` | `#E8E3DA` | `#DDD5C4` | `#332F2B` | 细分隔线、卡片次级分隔 |

### 2.2 扩展语义色（`SiongTheme.colors`）

业务组件应优先读取 `SiongTheme.colors`，严禁直接硬编码顶栏或画布颜色：

| 扩展 Token | 用途 | 主题适配策略 |
| --- | --- | --- |
| `headerContainer` / `headerContent` | 顶栏（主界面、聚类分析、地理地图） | 浅色/护眼用温润朱砂底 + 纯白字；深色用深松烟底 + 暖白字，避免刺眼大红 |
| `ipaText` | 国际音标（IPA）读音 | 高对比墨色，保证声调符号与音标细节清晰 |
| `cardBorder` | 卡片、弹窗、画布外框 `1.dp` 描边 | 随三套主题自适应的暖灰/棕灰/暗褐细线 |
| `badgeContainer` / `badgeContent` | 点数徽章、版本标签、参数数值胶囊 | 柔和中性/淡暖底色配深色字 |
| `canvasBackground` / `canvasGrid` | 三维聚类画布与地理地图底色及辅助线 | 浅色/护眼为柔和纸面画布，深色为低眩光暗墨画布 |
| `selectionHalo` / `selectionRing` | 画布选中节点外晕与描边环 | 随底色自动反转对比度，避免纯白/纯黑硬编码 |
| `warningContainer` / `warningContent` | 聚类结构偏弱警示、版本更新提示 | 柔和琥珀暖底配深棕/浅金字 |

---

## 3. 排版规范（Typography）

统一在 `SiongTypography` 定义，兼顾汉字笔画密度与 IPA 声调上标可读性：

| 角色 | 字号 / 行高 | 字重 | 典型场景 |
| --- | --- | --- | --- |
| 字头（Headword） | `24.sp` / `30.sp` | Bold | `ResultCard` 词条汉字主标题 |
| `titleLarge` | `20.sp` / `26.sp` | Bold | 顶栏标题、弹窗标题 |
| `titleMedium` | `16.sp` / `22.sp` | SemiBold | 分组标题、研究入口标题、卡片子标题 |
| `titleSmall` | `14.sp` / `20.sp` | SemiBold | 方言点名称、控制项标签 |
| `bodyLarge` | `15.sp` / `22.sp` | Normal | IPA 读音行、主输入文本 |
| `bodyMedium` | `14.sp` / `21.sp` | Normal | 释义注释、说明文档正文 |
| `bodySmall` | `12.5.sp` / `18.sp` | Normal | 辅助提示、副标题说明、同源词元信息 |
| `labelLarge` | `13.5.sp` / `18.sp` | Medium | 按钮文案、模式切换标签 |
| `labelMedium` | `12.sp` / `16.sp` | Medium | 胶囊徽章（`X 點`、数值标签）、聚类芯片 |
| `labelSmall` | `11.sp` / `14.sp` | Medium | 快速跳转条条目、图例微标 |

- **语言约束**：所有用户可见字符串必须为**繁体中文**，且经由 `disp(...)` 渲染以响应「簡體渲染」开关。

---

## 4. 圆角、间距与触控规范

### 4.1 圆角层级（`SiongShapes`）

- **胶囊 / 药丸（Pill）**：`28.dp`（搜索栏）、`20.dp`（模式分段项）、`50%`（点数徽章、聚类图例芯片）。
- **弹窗外框**：`24.dp`（统一由 `SiongDialogShell` 提供）。
- **画布容器**：`20.dp`（三维聚类画布、地理地图面板）。
- **主卡片**：`16.dp`（`ResultCard`、参数控制卡片、分组设置卡片）。
- **嵌套区块**：`12.dp`（同源词展开区、警示条、小按钮）。

### 4.2 间距网格（4dp 基准）

- 页面水平边距：`16.dp`；卡片内边距：`16.dp`；卡片垂直间距：`10.dp`。
- 区块内元素间距：`8.dp`–`12.dp`；紧凑行内间距：`4.dp`–`6.dp`。

### 4.3 触控目标与无障碍

- 所有可点击行（如方言筛选行、设置开关行、研究入口行）最小高度 `48.dp`。
- 所有图标按钮与卡片头部操作按钮（折叠、复制、清除）最小触控区 `40.dp`–`48.dp`。
- 开关行必须使用 `Modifier.toggleable(...)` + `Switch(onCheckedChange = null)`，禁止行 `clickable` 与 `Switch` `onCheckedChange` 双重绑定。
- 仅用于文本选择换行的不可见辅助元素须添加 `Modifier.clearAndSetSemantics {}`，避免朗读噪音。

---

## 5. 共享组件规范（`ui/components/SiongComponents.kt`）

所有页面优先复用以下共享组件，禁止各页面自行拼装风格不一的弹窗或文档渲染：

| 组件 | 职责 | 使用范围 |
| --- | --- | --- |
| `SiongDialogShell` | 统一弹窗框架（`24.dp` 圆角、`surface` 背景、`cardBorder` 描边、标准标题栏与分隔线） | `DialectFilterDialog`、`InfoDialog`、`ResearchDialog` |
| `SiongEmptyState` | 统一居中欢迎态、空结果态与错误态（柔和圆形图标底盘 + 标题 + 副标题） | `SearchScreen`、`ClusterAnalysisScreen` |
| `SiongPillBadge` | 统一胶囊微标签 | 点数统计、版本号、滑块数值、筛选提示 |
| `MarkdownDocument` | 轻量纯 Compose Markdown 渲染器（标题、列表、分隔线、粗体、行内代码） | `InfoDialog`（更新记录与使用说明） |

---

## 6. 图标与依赖约束

- 本项目**不引入** `material-icons-extended`（避免 APK 体积膨胀 ~34 MB）。
- 仅允许使用 `Icons.Default.*`（`material-icons-core` 内置集合）以及 `app/src/main/java/org/siongdict/app/ui/icons/SiongIcons.kt` 中的内联矢量图标。

---

## 7. 页面级交互约定与测试契约

重构或新增 UI 时，必须保持与 `app/src/androidTest/java/org/siongdict/app/UiSmokeTest.kt` 及 `app/src/test/java/org/siongdict/app/ui/*Test.kt` 的契约兼容：

1. **主界面（`SearchScreen`）**：
   - 顶栏标题包含 `"湘典"`；按钮 `contentDescription` 保持 `"研究"`、`"方言篩選"`、`"關於"`。
   - 当存在方言筛选时，顶栏筛选图标显示激活圆点，且搜索控制区下方展示可一键重设的筛选提示条。
   - 右侧快速跳转条（`ResultNavRail`）高亮当前可见条目，保持舒适点击区。
2. **方言筛选弹窗（`DialectFilterDialog`）**：
   - 保留 `testTag`：`filter_dialog`、`filter_select_all`、`filter_select_none`、`filter_close`。
   - 提供弹窗内按节点名即时过滤搜索框，辅助快速定位方言点。
3. **关于面板（`InfoDialog`）**：
   - 高频设置（護眼模式、簡體渲染、檢查更新）置于顶部卡片；更新记录与说明使用 `MarkdownDocument` 渲染；重置数据库置于底部维护区。
   - 保留 `testTag`：`info_update_row`、`eye_care_switch`、`info_close`，并保持内部 `verticalScroll` 容器。
4. **研究入口与聚类／地图（`ResearchDialog` / `ClusterAnalysisScreen` / `ClusterMapScreen`）**：
   - 保留 `testTag`：`research_dialog`、`research_close`、`cluster_screen`、`cluster_close`、`cluster_map_open`、`cluster_map_screen`、`map_labels_switch`、`map_voronoi_switch`、`cluster_map_close`。
   - 聚类摘要严格使用 `ClusterPresentation.combinedLine`（含 `"模組度"`），**不得**引入已废弃文案 `"可見方言點"` 或 `"自動分群 K"`。
   - 地理地图底图须在 `Dispatchers.IO` 异步加载，加载期显示进度指示，禁止阻塞主线程。
