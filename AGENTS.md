# AGENTS.md — 湘典 SiongDict 开发须知

> 给在此仓库工作的 AI／开发者。**2026-12-29 汇总**，代码对应 `0.5-rc.12`。
>
> ⚠️ **本文件在仓库内、会随仓库一起公开**，所以这里只写可公开的事实：不含建置机绝对路径（`/Users/<使用者名>/…`）、
> 不含任何签名凭证或其口令、不含未公开的个人资料。动代码、资料或发版之前先读一遍。

## 0. 现状速览

- 原生 Android App（Kotlin + Jetpack Compose + Material 3），离线 SQLite FTS5 全文检索；唯一联网用途是启动时与手动「檢查更新」查 GitHub Release（不通时退到 Gitee Release；见 ADR-0009、§7.10），其余功能无需联网。
- 语言约定：**开发文档一律用简体中文**（本文件、`DESIGN.md`、`CONTEXT.md`、`docs/adr/*`、交接文档与技能文档）；**面向使用者的前端内容用繁体中文**（App 界面文案、`README.md`、`CHANGELOG.md`、义类标签）。本项目以汉字研究为主，繁体是显示层标准；开发侧用简体提升效率。
- **前端设计规范**：统一色彩、排版、圆角、间距、组件与画布规范见根目录 [DESIGN.md](./DESIGN.md)，所有 UI 新增与重构须与之保持一致。
- 当前版本 **0.5-rc.12**：`versionCode 60`、`versionName "0.5-rc.12"`，只存在于 `app/build.gradle`（发版时统一改；文档与测试同步先行）。**发版约定（2026-12-13 起）**：每次发布必须**同时推送并发布 Release（含 APK）到 GitHub 与 Gitee 两个平台**。
- 线上仓库 `xiang9916/SiongDict`；`master` 是唯一分支，**没有** `develop`、也**没有** `.github/workflows`（无 CI）。
- 资料规模：**498 个方言点**、**624,024 条读音**、**125,773 组同音字**；同源词 **294 组 / 4,254 条**（全数人工标注，无自动条目；2026-12-29 第十三轮 +140 条 / +3 组后；随 `0.5-rc.12` 发布）。
- git 仓库根 = 本文件所在目录；父目录不是仓库，所有 git 命令都在本目录内执行。
- `.git` 约 **9 MB**：2026-10-04 重写过一次历史，把非代码大档全部剔除（见 §7.8）。**该日之前的 clone 已与远端分岔，请重新 clone 后再推送。**
- 全部读音资料来自 [汉字音典 MCPDict](https://github.com/osfans/MCPDict)。本项目只做三件事：筛选湘语相关方言点、重建检索索引、人工标注同源词。
- ⚠️ **汇报必须自包含（维护者不参与本轮查库与改动，没有完整上下文）**：任何结论、遗留问题或待裁决项，都要交代清楚「这是什么 → 依据／判据 → 影响面 → 可选做法与推荐」，并用具体方言点、读音、注释、库存数字举例；**禁止**只给内部编号（如 B1／B5）、缩写或黑话，禁止只给结论不给依据。结论先行，面向用户用简体中文。

## 1. 🔴 红线：这些东西不进仓库

| 类别 | 说明 |
| --- | --- |
| 建置机绝对路径 | 被跟踪文件里的路径一律用占位写法（如 `/path/to/android-sdk`），真实建置机路径只出现在本机的未跟踪文件与命令里，**日志与例外堆叠同样按此处理**。 |
| 签名凭证 | `*.keystore`、`*.jks`、`keystore.properties`、`signingkey.jks` 全在 `.gitignore`。本仓库**不含任何签名档**；签名文件只留在本机，由 `.gitignore` 覆盖。 |
| 数据库二进制 | `*.db` 与 `*.db.bak-*` 在 `.gitignore`（理由见 §3）。V0.4.3 曾误入 5 个 `cognates.db.bak-*`，还被打进 APK；已于 V0.4-rc.4 清除。 |
| 大型中间资料 | `tools/tables/`（MCPDict 上游字表，单档最大 47 MB）、地图上游原件 `MCPDict-master/app/src/main/assets/maps/china.json`（约 928 KB）与任何原始 `*.geojson`、字型 `*.ttf/*.otf`、`*.tsv`、`*.apk`、旧 `assets/databases/` 都曾进过历史，**保持它们只在本机**（否则 `.git` 又会暴涨，得再重写一次历史，见 §7.8）。仓库里的 `app/src/main/assets/maps/` 只放需求用到的派生底图 `provinces.json`（25,332 B；12 省／20 环／1,325 顶点，由 `tools/build_map.py` 从上游 `china.json` 裁切简化，见 ADR-0010）；上游 `china.json` 与原始 geojson 一律不进库。 |
| Release notes | 它挂在 GitHub 上、不在仓库里，但同样按上表自查。 |

发版前自查（除 `.gitignore` 自身列举关键字属预期命中外，其余应零命中）：

```bash
cd SiongDict
git grep -nI -E '/(Users|home)/[A-Za-z0-9_.-]+' -- . ':!.gitignore'
git grep -nI -E 'password|passwd|secret|api[_-]?key|BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}' -- . ':!.gitignore'
git ls-files | grep -E '\.(keystore|jks)$|keystore\.properties'   # 应无输出
```

`.kotlin/errors/*.log` 是 Kotlin daemon 崩溃日志，会把机器的家目录路径写进去（历史上的 `errors-*.log` 就是这样混进仓库的），
`.gitignore` 已加 `.kotlin/`；本机重跑建置后若又生成，按 `.gitignore` 忽略即可。

## 2. 目录结构

```
app/src/main/java/org/siongdict/app/
  MainActivity.kt            入口（主题 + 首帧前初始化显示偏好与更新状态，provide CompositionLocal）
  data/AppPrefs.kt           偏好档名与键名（版本记录、简体渲染开关、护眼开关、更新缓存共用）
  data/AppInfo.kt            读取 versionName（界面标题与数据库版本记录共用）
  data/DatabaseFiles.kt      assets → 私有目录复制（延迟 + 原子 + 自愈）、只读连接、版本比对、重置
  data/DbGate.kt             数据层串行化（Mutex + IO 线程），查询与重置的唯一排序点
  data/Lexicon.kt            字音库端口与本地实现（字組 FTS 检索、註釋子串 + ~ 本字展开、info 元数据、变体展开）
  data/CognateBook.kt        同源词库端口与本地实现（可选库、组查询与显示排序）
  data/DatabaseMaintenance.kt 供给/重置端口与本地实现
  data/VariantIndex.kt       繁简/异体展开（assets/variants.json，进程内缓存）
  data/ToneSystem.kt         声调系统值对象
  data/ToneFormatter.kt      声调格式化（只接受 ToneSystem）
  data/LocalData.kt          本地数据层装配根（端口 + 共享设施）
  data/Models.kt             资料模型
  data/PrefStore.kt          偏好存储接缝（接口 + SharedPreferences 适配器，测试用内存 fake）
  data/DisplayPreferences.kt 显示偏好（繁→简渲染 + 护眼模式；Compose 状态，构造注入 PrefStore 与字表加载器）
  data/UpdateChecker.kt      更新检查（GitHub releases/latest 为主、Gitee 备用；连接 5s／读取 8s，退让逻辑纯函数可 JVM 测）
  data/UpdateStatus.kt       更新检查状态（结果/检查中 + 缓存；构造注入 PrefStore 与查询函数）
  data/MapAssets.kt          離線底圖資產載入（assets/maps/provinces.json，壞檔回空表並 Log.w）
  analysis/ClusterModels.kt  聚类分析结果模型（点含经纬度、候选分区、稀疏阈值轮廓系数 0.10）
  analysis/Similarity.kt     义项相似度 → 距离矩阵（共同义项 +1／−1／不计）
  analysis/HierarchicalClustering.kt UPGMA 平均链接 + 轮廓系数（k=2..min(10,n−1)，轮廓系数降为对照）
  analysis/CommunityDetection.kt 确定性 Louvain 社群偵測（边权 = 相似度，≤3 层，模组度增益 <1e-9 停）
  analysis/PartitionSearch.kt 候选分區搜索（UPGMA 各 k + Louvain γ 网格 0.25–4 与每 k 二分 γ；每簇 ≥ max(2, ⌈5%n⌉) 才算可接受；自動挑輪廓係數最高，平手取小 k）
  analysis/ClusterComputation.kt 一次聚类分析的完整产物（结果 + 画布连线 + 义项数上下限，复用同一份相似度矩阵）
  analysis/ClusterEdges.kt   画布连线（每点前 N 条正相似边，无向去重）
  analysis/ClusterLayout.kt  确定性三维力导向布局 + 分群锚点布局（Fibonacci 球面初值／锚点，无随机数，200 轮）
  analysis/ClusterEngine.kt  聚类入口（筛选树切片、minTags 排除、候选分區 + 自動兩參數、輪廓係數稀疏判定、經緯度帶入）
  analysis/MapModels.kt      地圖模型（LonLat、ProvinceShape 多環多邊形、MapSite、parseLonLat）
  analysis/MapProjection.kt  Web Mercator 投影與視圖變換（mercatorY／inverseMercatorY、project／unproject、fitTransform）
  analysis/Voronoi.kt        泰森多邊形（半平面裁剪，O(n²)，純函數）
  ui/SearchScreen.kt         检索主界面（搜索栏、模式切换、结果列表与右侧跳转条、方言筛选）
  ui/DialectTree.kt         方言筛选树（音典分区 → 三级节点、纯函数）
  ui/ResultCard.kt           结果卡片（字组／义项标题、方言点读音、同源词展开、复制按钮）
  ui/InfoDialog.kt           「關於」面板（说明页、檢查更新行、護眼模式开关、简体渲染开关、重置資料庫）
  ui/UiText.kt               显示层文本工具（简体渲染、字组标题；disp 读 LocalDisplayPreferences）
  ui/LocalPreferences.kt     显示偏好与更新状态的 CompositionLocal 注入点（默认降级实例）
  ui/icons/SiongIcons.kt     内联图标（两个 Material 图标 + 自绘「研究」放大镜原子图；替代 material-icons-extended）
  ui/components/SiongComponents.kt 共享基础组件（SiongDialogShell、SiongEmptyState、SiongPillBadge、MarkdownDocument；见 DESIGN.md）
  ui/theme/Theme.kt          统一设计系统（浅色/护眼/深色三套语义色板、SiongExtendedColors、排版与圆角；见 DESIGN.md）
  ui/SearchViewModel.kt      检索、分组、方言筛选（构造注入数据端口，普通 ViewModel）；聚类入口委托 ClusterSession
  ui/SearchViewModelFactory.kt 生产装配（LocalData → 三个端口注入 ViewModel）
  ui/CognateExport.kt        同源词 CSV 导出
  ui/ResearchDialog.kt       「研究」一级对话框（白底 Dialog + 右上「關閉」；目前只有聚类分析一项）
  ui/ClusterAnalysisScreen.kt 聚类分析全屏页（非对话框；一行摘要「模組度 · 輪廓係數」、参数、图例、选中点详情、在地圖展示入口）
  ui/ClusterSession.kt      聚类会话状态机（快照、方言筛选切片、代际守卫、默认门槛与上下限）
  ui/ClusterPresentation.kt 聚类呈现模型（摘要行、图例、类别颜色、站点与选中详情，纯 Kotlin）
  ui/ClusterMap.kt           聚类三维散点画布（透视投影、分群聚拢动画、单指旋转、双指缩放平移、双击复位、标签去重叠、点选）
  ui/ClusterProjection.kt    三维透视投影（相机距离／焦距／偏航俯仰常量、深度半径缩放，纯函数）
  ui/LabelLayout.kt          立方体标签去重叠（三维画布与地图页共用，纯函数）
  ui/ViewportMath.kt         三维画布轨道视口（偏航／俯仰旋转、缩放、平移与夹取，纯函数）
  ui/ClusterMapScreen.kt     地圖展示全屏页（标题、標籤／多邊形开关、图例、點選詳情、返回聚類分析）
  ui/GeoMapView.kt           地圖畫布（省界底圖 + 泰森多邊形 + 站點，手勢縮放平移，純 Compose Canvas）
  ui/ClusterColors.kt        类别调色盘与音典颜色解析（#RRGGBB／双色渐变）
app/src/androidTest/java/org/siongdict/app/
  DataLayerTest.kt           数据层回归（只读连接、自愈重拷、异体展开、同源词、声调、重置、检索/重置串行化、方言画像、同源词成员）
  UiSmokeTest.kt             界面回归（首帧、重复字、三模式、方言筛选、关于面板、研究入口）
app/src/test/java/org/siongdict/app/
  data/ToneFormatterTest.kt  声调格式化（纯函数，JVM）
  data/VariantIndexTest.kt   变体展开（纯逻辑，JVM）
  analysis/SimilarityTest.kt 义项相似度与距离（纯函数，JVM）
  analysis/HierarchicalClusteringTest.kt UPGMA／轮廓系数／平手规则（纯函数，JVM）
  analysis/CommunityDetectionTest.kt 确定性 Louvain 社群偵測（纯函数，JVM）
  analysis/ClusterLayoutTest.kt 布局确定性与边界（纯函数，JVM）
  analysis/ClusterEngineTest.kt 筛选切片、minTags、稀疏判定、默认门槛、经纬度传递（纯函数，JVM）
  analysis/PartitionSearchTest.kt 候选池、可接受性、自动挑选与平手规则（纯函数，JVM）
  analysis/MapProjectionTest.kt Mercator 投影与视图变换往返（纯函数，JVM）
  analysis/VoronoiTest.kt    泰森多边形裁剪与边界（纯函数，JVM）
  analysis/GeoCoordinateTest.kt 经纬度解析与范围校验（纯函数，JVM）
  data/VersionComparatorTest.kt 版本号比较（预发布／数字段，纯函数，JVM）
  data/UpdateCheckerTest.kt  更新 tag 解析、GitHub→Gitee 退让与来源网址（纯函数，不联网，JVM）
  data/DisplayPreferencesTest.kt 显示偏好（繁→简渲染与护眼模式，fake PrefStore，JVM）
  data/MemoryPrefStore.kt    测试用内存 PrefStore（测试替身，非测试类）
  data/UpdateStatusTest.kt   更新检查状态与缓存（tag 与来源站点，fake PrefStore 与查询函数，JVM）
  ui/ClusterColorsTest.kt    调色盘与颜色解析（纯函数，JVM）
  ui/DialectTreeTest.kt      方言筛选树（分区路径与叶子键，纯函数，JVM）
  ui/ClusterPresentationTest.kt 聚类呈现模型（摘要行、图例、站点与选中详情，纯 Kotlin，JVM）
  ui/ClusterProjectionTest.kt 三维透视投影（相机距离／焦距／深度半径缩放，纯函数，JVM）
  ui/ClusterSessionTest.kt   聚类会话状态机（快照、切片、代际守卫、门槛上下限，JVM）
  ui/LabelLayoutTest.kt      立方体标签去重叠（画布与地图页共用，纯函数，JVM）
  ui/ViewportTest.kt         轨道视口（偏航俯仰旋转、缩放、平移与夹取，纯函数，JVM）
  ui/SearchViewModelTest.kt  检索装配/分组/筛选/代际守卫/聚类快照（fake 端口，JVM）
  fakes/Fakes.kt             测试用 fake 端口
app/src/main/assets/
  databases/siongdict.db    ★ 不入库，必须自行重建（§3、§4）
  databases/cognates.db     ★ 不入库，必须自行重建；缺失时 App 不会崩，「搜同源」自动停用
  variants.json             异体字对映，**已入库**（由 tools/build_variants.py 产生；繁体、简体、异体三种写法互查）
  t2s.json                  繁→简对映，**已入库**（由 tools/build_simplifier.py 产生；含本地「着」保护词表，见该脚本与 docs/adr/0003）
  maps/provinces.json       離線省界底圖，**已入库**（25,332 B；12 省／20 環／1,325 頂點；由 tools/build_map.py 從 MCPDict china.json 裁切簡化，MIT，見 ADR-0010）
  maps/README.md            底圖來源、授權與重生成步驟
  README.md / CHANGELOG.md  **已入库**；App 内「说明」页读的就是这两份，必须与仓库根目录的同名文件逐字节一致
tools/                       资料管线（纯 Python 3 标准库，无第三方依赖、无 requirements.txt）
  build_db.py                MCPDict 字表 → siongdict.db
  build_variants.py          正字.tsv + OpenCC 字表 → variants.json（繁简异体混搜）
  build_simplifier.py        OpenCC TSPhrases/TSCharacters → t2s.json（简体渲染）
  cognate_pipeline.py        桥字验证 → cognates.db
  ipa_parser.py              IPA 声母／韵母／声调切分，被 cognate_pipeline.py 导入
  build_map.py               MCPDict china.json → assets/maps/provinces.json（bbox 108.0–117.2／22.8–31.9、容差 0.005°、4 位小数）
publish/                     本机出包暂存，已 gitignore
docs/                        开发文档：ADR（docs/adr）与长期参考资料（docs/reference，含 tone-relations.md 十六调关系表）
```

## 3. 数据库不入库 —— fork 之后必须自己重建

这是本项目最容易踩的坑：**clone 下来直接 `./gradlew assembleDebug` 会 BUILD SUCCESSFUL，但装上去一开就崩。**

原因有两层：

1. `app/src/main/assets/databases/` 整个目录不在仓库里，`.gitignore:10` 的 `*.db` 把两个数据库挡掉了；
2. 建置期不校验 assets 是否存在。崩溃发生在执行期：`DatabaseFiles.copyAssetDatabase()` 找不到 `databases/siongdict.db` 会直接抛例外（见 `data/DatabaseFiles.kt`）。

两个文件的性质不同：

| 文件 | 大小 | 缺失后果 |
| --- | --- | --- |
| `siongdict.db` | 约 55 MB | **必需**。App 启动即崩。含 `langs`（读音，FTS5）与 `info`（方言点元数据）两张虚拟表。数据库字段名沿用繁体写法（`字組`、`語言`、`讀音`、`註釋`、`排序`），写 SQL 时照抄。 |
| `cognates.db` | 约 300 KB | **可选**。只记一条 warn，App 正常跑，「搜同源」停用（`DatabaseFiles.copyCognateDatabase()`）。含 `cognates` 与 `cognate_groups`。 |

不把 `.db` 纳入版本控制是刻意的：`siongdict.db` 每次音典更新都会整体变动，一旦入库，**每次资料更新都会在 git 历史里永久留下一个 55 MB 的 blob**，仓库很快就会被撑爆。请走 §4 的重建路线，或直接取用 GitHub Release 的 APK。

## 4. 从 fork 到能跑：最短路径

### 前置

- **JDK 17**（`app/build.gradle` 的 `sourceCompatibility` / `targetCompatibility` / `jvmTarget` 都是 17）
- **Android SDK**：`platforms/android-35` + `build-tools/35.0.0`（`compileSdk 35` / `targetSdk 35` / `minSdk 24`）
- **Python 3**（管线只用标准库）
- Gradle 由 wrapper 自动下载（8.11.1），不必预装

### 步骤

```bash
# 1) 指定 SDK 路径（local.properties 已 gitignore，必须自建）
cd SiongDict
echo "sdk.dir=/path/to/android-sdk" > local.properties

# 2) 取得 MCPDict 上游字表。只 sparse 出需要的三块——完整 clone 是 GB 级
cd ..
git clone --filter=blob:none --sparse https://github.com/osfans/MCPDict.git MCPDict-master
cd MCPDict-master
git sparse-checkout set tools/tables/output tools/tables/data/正字.tsv app/src/main/assets/opencc
cd ../SiongDict
# ⚠️ MCPDict-master 必须与 SiongDict 平级：tools/*.py 的默认路径是 ../../MCPDict-master/...

# 3) 重建资料（脚本的默认输出路径就是 assets 下的正确位置）
python3 tools/build_db.py          # 读 ../MCPDict-master/tools/tables/output/_詳情.json 与 <简称>.tsv
python3 tools/build_variants.py    # 读 正字.tsv + opencc/{ST,TS}Characters、{HK,TW}Variants
python3 tools/build_simplifier.py  # 读 opencc/TSPhrases.txt 与 opencc/TSCharacters.txt
python3 tools/cognate_pipeline.py  # 读 siongdict.db，输出 cognates.db

# 4) 出包
./gradlew assembleDebug
# 产物：app/build/outputs/apk/debug/app-debug.apk
```

### 几个必须知道的限制

- **只有 `build_db.py` 支持 `--mcpdict-dir`**。`build_variants.py` 的上游路径**写死在原始码常数里**，MCPDict 放在别处时要嘛改常数，要嘛做个同名软链接：`ln -s /path/to/MCPDict-master ../MCPDict-master`。
- `build_db.py` 依赖 `output/_詳情.json`；只 sparse 出各方言点 TSV 是跑不起来的。
- 数据库都是 SQLite FTS5，App 以**只读**开启，不写入使用者装置上的资料。

## 5. 资料更新流程（上游 → 本项目）

```bash
# 1) 更新 MCPDict（sparse clone 体积小，直接 fetch 即可）
cd MCPDict-master && git fetch && git checkout <新的 commit> && cd ../SiongDict

# 2) 重跑 §4 的四支脚本

# 3) 同步文件数字
#    README.md 的「496 个方言点、125,474 组同音字、619,724 条读音」
#    CHANGELOG.md 新增顶部条目
#    然后把这两份复制到 app/src/main/assets/（见 §7.2）

# 4) bump versionName / versionCode（见 §6），出包，发 Release
```

**人工同源词不会被重建吃掉。** `cognate_pipeline.py` 的 Step 0 先把 `cognates` 表里 `source='manual'` 的记录整批备份出来，Step 5 再插回并删掉同 `lang+ipa` 的自动条目（`load_manual_entries` / `insert_manual_entries`）。
但**上游方言点改名／消失时要人工检查引用**：条目按「字组＋读音＋方言点」唯一匹配，方言点一改名就会对不上而失效。

`cognate_pipeline.py` 顶部的 `LABEL_MAP` 是自动义类的中文标签表（tag → 标签），新增自动义类时要补一条。

旁边的 `SUPPRESSED_SEMANTIC_TAGS` 是**停用清单**：清单里的 tag 不再自动生成义类组，目前只含 `HIDE`。2026-10-05 撤下了 23 个 `Hide_*` 自动组（当时写作 `HIDE_*`，标签同为「躲藏/捉迷藏」，62 条），但 pipeline 每次重建都会把它们重新算出来——**只删数据库里的行是删不掉的，必须在这里挡**。反过来，要恢复某个自动义类，把它从这个集合里拿掉即可。这里的键是 `SEMANTIC_RULES` 吐出的 tag（全大写），不是组名。

**组名与义项的写法（2026-10-08 统一，英文一律大驼峰）：**

- `cognate_group` = `<义项>_<音类>`：`Press_gin4`、`Hide_dzɔŋ2`、`Segment_CutOpen_ʂak7`；
- `semantic_label` = **繁体中文**标签（前端显示用，如 `鋸`、`彎腰`）；`semantic_tag` = **义项**，即组名去掉末尾那段音类：`Press`、`Hide`、`Segment_CutOpen`。**一个义项下挂多个音类组是正确结构**——`Hide` 挂 7 组（原 8 组，2026-11-20 删除误收的 `Hide_ma1`，见 ADR-0005 附录二十）、`Press` 4 组、`Attach`/`Curse`/`Fuck` 各 4 组；
- 驼峰只作用于**纯 A–Z 字母**段；含音标或数字的段原样保留（`DJNbo2_bo2` 这类音类组不动），多词复合义项按语义切词（`GETWETINTHERAIN_dʒai6` → `GetWetInTheRain_dʒai6`）；
- 组名后缀是**音类标签**，**不保证等于组内某个成员的今读**：`Press_gin4`/`gin4`/`ɣan6`/`dzen4` 用的是中古音类名，`Curse_tʂʰak8`（成员今读是 tsʰu1/tsʰo1/tsʰa6…）、`Segment_CutOpen_ʂak7`（成员是 sa1/sa5/sa7…）、`SetUp_tun5`（成员是 tən5/ten5/tuen5/tin5…）用的是该音类的代表读音。2026-10-08 审计时 141 组里有 100 组如此，是正常结构，按既有组名使用即可；
- `cognate_pipeline.py` 的 `pascal_tag()` / `group_prefix()` 就是这条规则的实现，自动分组与人工条目都走它。

**「搜同源」结果的排序（2026-10-08 定案）：** 一律按 `cognate_group`（卡片副标那行英文，`<义项>_<音类>`）**不分大小写的字母序**，与命中相关度、方言点数多寡都无关。实现在 `LocalCognateBook.search()` 尾端的 `COGNATE_DISPLAY_ORDER`，改那个比较器就等于改全 App 的显示顺序；组**内**成员仍按 `sort_key`（音典排序）排列，两套顺序各自独立。

**入组硬规则（2026-10-08 定案，见 `docs/adr/0005-entries-must-have-gloss.md`）：** 新增同源词条必须**同时**满足 ——
① 该读音在字音库里 `註釋` 非空（**全库 67% 的行没有注释**，入组候选一律取自注释非空的行）；
② 注释的语义与该组**义项**相符，且经人工确认。
**「音类对得上」只是必要条件，入组理由须是注释语义相符**：同点同韵母里挤着几百个字，`SetUp_tun5` 就出现过
同点同韵母的 `敦 ten1` 注释是「敦促」、与该组的「敦／竖起」不是一个词。本规则**不追溯存量**
（现有 4,007 条成员中 860 条无注释，是当年按文献核定的；2026-10-13 与 2026-11-23 各有经维护者逐条核可的例外，分别见 ADR-0005 附录、附录二十三与附录二十四，2026-11-25 第八轮见附录二十五、第九轮见附录二十六（该轮 3 条均有注释，无空注例外）、第十一轮见附录二十八（该轮 194 条中 1 条空注，`Moss_tʃiu1` 江永允山 `tɕiau1`，维护者特批）），只约束新增。空注例外按批次登记：2026-11-23 第五轮 134 条中 111 条空注（`Cold_laŋ4` 93、`Cold_liaŋ4` 17、`Hit_tæ3` 1，附录二十三）、第六轮 84 条中 12 条空注（`Hang_gɔŋ2` 4、`Whole_dzon2` 4、`Spring_dzon2` 2、`Alley_laŋ6` 2，附录二十四）、2026-11-25 第八轮 738 条中 149 条空注（`Peck_tʃuat7` 60、`Left_tso5` 46、`Ridge_kʰɔm5` 23、`ServeRice_tiɔŋ1` 13、`Scald_lat8` 6、`Ridge_kʰɔm3` 1，附录二十五），均经用户逐条批准；空注总数由 587 经 698、710 增至 860。`Hit_tæ3` 合流候选已在 `docs/adr/0005-entries-must-have-gloss.md` 附录二十七结案（14 条属麻二读音不入组、3 条单列不收），库内 `Hit_tæ3` 仍 34 条 / 34 点、空注 33 不变。

维护者另有一套本机技能（同韵母比较判归音类、桥字验证、人工编辑同源词、CSV 导出），**不随仓库分发**，仓库内的 `tools/*.py` 才是唯一事实来源。

### 5.1 聚类分析数据流（「研究」入口）

「研究」不是检索模式，而是独立的对照工具：顶栏「研究」图标 → `ResearchDialog` → `ClusterAnalysisScreen`（全屏页，不套 Dialog）。全部在手机端计算，离线、不新增依赖。

- **输入**：`Lexicon.dialectProfiles()`（`info` 表的 簡稱/音典分區/音典顏色/音典排序/經緯度，496 点，經緯度 496/496 有效）+ `CognateBook.memberships()`（`cognates` 的 lang/cognate_group/semantic_tag，4,007 条）。首次打开在 IO 上读一次存快照；之后调参只重算、不再读库；重置数据库作废快照并关闭全屏页。
- **范围**：先按**当地方言筛选树**切片（`selected == null` 全收，否则 `leafKey(division) ∈ selected`，与检索共用同一套前三段分区叶子键）；再排除没有同源词的点与义项数低于「最小义项数」的点。全屏页摘要只留一行「模組度 · 輪廓係數」（旧的三行摘要已删除，明细看日志与图例）。2026-12-01 实测：496 点中 79 点无同源词、206 点义项不足，默认门槛 6 时 211 点参与；门槛 1 时 417 点参与。
- **算法**（`analysis/` 十二个纯 Kotlin 文件）：义项 = `semantic_tag`；共同义项下共享至少一个 `cognate_group` 记 +1、都收录但无共享记 −1、缺义项不计；s = 总分／(|T| + λ)，λ = 2（收缩平均，s ∈ (−1,1)，共同义项越多同一比例越可信），距离 d = (1−s)/2（无共同义项时 d = 0.5）；**「自動」分群不再赌单一算法，而是先造候选池再挑**：候选 = UPGMA 各 k（2..min(10, n−1)）的分区 + 确定性 Louvain 在 γ 网格 0.25–4（10 档，边权 = 相似度、≤3 层、模组度增益 <1e-9 停）上的分区，并对每个 k 再二分 γ 6 步细化；**每个 k 只保留轮廓系数最高的候选**（平手优先 Louvain、再取小 γ），候选池按 k 升序。「自動」值 = 候选池里**每簇都不小于 `max(2, ⌈5%n⌉)`** 的候选中轮廓系数最高者（平手小 k → Louvain → 小 γ，`PartitionSearch`）；稀疏判定改为**轮廓系数 < 0.10**（`SPARSE_SILHOUETTE`），**模组度降为对照指标（`modularity`）**——按 Q 最大一定退化成 k=2 的粗切，不能用来选分类数。最小义项数的默认值也由数据定：`ClusterEngine.defaultMinTags()` 在 1..上限 内取「自动分群」轮廓系数最大的门槛，且该门槛须保留至少 50% 有同源词的点（`MIN_DEFAULT_COVERAGE`），否则轮廓系数会一路挑到只剩 10 点的门槛；该搜索只跑粗候选池（不做每 k 的 γ 二分，实测两者结果一致，二分会让开启延迟从约 6.5 秒增至约 20.5 秒）。**2026-12-01 第十一轮 +194 条后 verifier 仪器化复测**：门槛 1 时 417 点（minClusterSize(417) = 21 点）、自动 k=2、类别规模 381/36、轮廓 0.17717221、Q ≈ 0.042161353（仅对照），无同源词排除 79 点、稀疏排除 0 点；默认门槛 6 时 211/496 点、自动 k=2、规模 185/26、轮廓 0.32371852、Q ≈ 0.06686591（仅对照），无同源词排除 79 点、义项不足排除 206 点。布局改为三维力导向（Fibonacci 球面初值、归一化到单位立方体），画布做透视投影，支持单指旋转/双指缩放平移/双击复位；标签默认显示（≤40 点全显，否则按深度去重叠、上限 80）。**分群锚点布局 + 700ms 过渡动画**：先按当前分区的类号把同类点收缩到 Fibonacci 球面锚点附近（类号升序定锚点，类内按质心收缩、`spread = 0.35`，`anchorRadius = 0.35`），再由画布以 700 毫秒补间把点从旧坐标聚拢到新坐标——切换分类数时只重算分区与布局、不重跑聚类，聚拢过程可见。同一份资料坐标恒定。
- **交互**：分类数滑桿只换分区、不重跑（`selectedK`，可回「自动」）；最小义项数滑桿松手后按快照重算，上限固定为快照中最大义项数（夹在 1..10），调高门槛不会缩水。**最小义项数的默认值由数据决定**（规则见上「算法」段）；2026-12-01 实测默认门槛 6（211/496 点，无同源词排除 79 点、义项不足排除 206 点）。点节点看该点义项／条目数并高亮所属类别；画布支持单指旋转、双指 0.6–4 倍缩放与平移、双击复位视角。
- **地图展示**：全屏页「顯示名稱」下方的「在地圖展示」按钮（`cluster_map_open`）→ `ClusterMapScreen`（`cluster_map_screen`），返回键先退地图、再退聚类页。底图是离线派生的 `assets/maps/provinces.json`（12 省／20 环／1,325 顶点，25,332 B，裁切 bbox 108.0–117.2E／22.8–31.9N，MCPDict `china.json` 裁切简化，MIT，见 ADR-0010），Web Mercator 投影后按站点经纬度画泰森多边形（`Voronoi.kt`，半平面裁剪 O(n²)）与站点点位，只画当前参与聚类的点（默认门槛 6 时 211 点；手动把门槛调到 1 时 417 点）。可切「標籤」与「多邊形」开关、点选站点看详情，手势缩放平移；全程离线，无图砖、无地图库。底图缺失时只画站点并提示「底圖資產缺失，僅顯示站點位置。」。投影时经度与 Mercator 纵坐标统一换算成弧度、共用同一个 `scale`（曾因「度／弧度」混用把整张图压成约 1050×12.75 px 的横带、泰森多边形退化成竖条，2026-11-20 修正，见 ADR-0010「投影单位与修正记录」）；泰森多边形只铺在地图内容框 `contentBounds()` 内并 `clipRect`，不铺满整个画布。底图裁切框（108.0–117.2E／22.8–31.9N）外的点不画、不进泰森多边形、不参与命中（默认门槛 6 时 211 点中 3 点不可见；门槛 1 时 417 点中 14 点）；站点点位与标签按屏幕像素恒定，缩放时只变稀疏、不变大。
- **配色**：节点用音典顏色（`#RRGGBB`／`#AARRGGBB`／逗号双色渐变），类别用固定 10 色调色盘（凸包填色与图例），两套不混用。
- **复杂度**：O(n² + 成员条数)，n ≤ 417（门槛 1 时有同源词的点），手机端毫秒到百毫秒级（候选池把聚类跑多次，仍是同阶）。
- 决策与取舍见 `docs/adr/0008-cluster-analysis.md`。

## 6. 版本号与发版

**`versionCode` 每个对外 tag 严格 +1**，按顺序递增：

| versionName | versionCode |
| --- | --- |
| 0.3.21 | 33 |
| 0.4.0 | 34 |
| 0.4.1 | 35 |
| 0.4.2 | 36 |
| 0.4.3 | 37 |
| 0.4-rc.4 | 38 |
| 0.4-rc.5 | 39 |
| 0.4-rc.6 | 40 |
| 0.4-rc.7 | 41 |
| 0.4-rc.8 | 42 |
| 0.4-rc.9 | 43 |
| 0.4-rc.10 | 44 |
| 0.4-rc.11 | 45 |
| 0.4-rc.12 | 46 |
| 0.4-rc.13 | 47 |
| 0.4-rc.14 | 48 |
| 0.5-alpha.1 | 49 |
| 0.5-alpha.2 | 50 |
| 0.5-alpha.3 | 51 |
| 0.5-alpha.4 | 52 |
| 0.5-alpha.5 | 53 |
| 0.5-beta.6 | 54 |
| 0.5-beta.7 | 55 |
| 0.5-rc.8 | 56 |
| 0.5-rc.9 | 57 |
| 0.5-rc.10 | 58 |
| 0.5-rc.11 | 59 |
| 0.5-rc.12 | 60 |

`versionName` 自 0.4-rc.4 起采 `0.4-rc.N` 形式（取代原先的 `0.4.N` 递增）；0.4.4 从未出包，所以接在 0.4.3 后面的是 `0.4-rc.4` / code 38，而不是 39。0.4-rc.14 之后进入 `0.5-alpha.N` 系列，首版为 `0.5-alpha.1` / code 49；`0.5-alpha.2` / code 50 为「研究」入口与聚类分析；`0.5-alpha.3` / code 51 为聚类社群偵测、三维可视化与同源词第三轮；`0.5-alpha.4` / code 52 为同源词第四轮、相似度收缩、检查更新、护眼模式与聚类全屏页；`0.5-alpha.5` / code 53 为聚类候选池＋自动分类数／最小义项数、摘要精简与地图展示页；`0.5-beta.6` / code 54 为同源词第五轮（冷空注整批入组、下飯新义项两组）、显示层同音串组修复与文档／测试同步；`0.5-beta.7` / code 55 为同源词第八轮（52 组 738 条、Wash 组并入）与文档／测试同步；`0.5-rc.8` / code 56 为同源词第九轮（Wheal_biau4 改名 +2 条、Scald_lat8 +1 条）、地图底图收窄与站点屏幕像素恒定、Hit_tæ3 判据文档整理；`0.5-rc.9` / code 57 为音典同步（491 → 496 点、619,724 条读音、125,474 组同音字）、同源词 277 → 285 组 / 3,763 → 3,813 条（50 条 9 组，含 Greedy 并组）与组名 `ɕ`/`ʑ` 清理、文档／测试同步。`0.5-rc.10` / code 58 为同源词第十一轮（285 → 288 组 / 3,813 → 4,007 条，+194 条）、同音误关联修复（`groupFor` 严格按 `(lang, ipa, chars)` 匹配）与检查更新 Gitee 备用源、文档／测试同步。`0.5-rc.11` / code 59 为同源词第十二轮（288 → 291 组 / 4,007 → 4,114 条，+107 条）、上游 MCPDict 同步与文档／测试同步；`0.5-rc.12` / code 60 为上游 MCPDict 同步至 `fb924bd1`（498 点、125,773 组同音字、624,024 条读音）与同源词第十三轮（291 → 294 组 / 4,114 → 4,254 条，+140 条），并修复 `Crawl_mwien2` 1 条断链。下一个对外版本用 `0.5-rc.13` / code 61。

**版本号是唯一把新资料推给既有使用者的机制。** `isOutdated()` 拿 `versionName` 字符串与 SharedPreferences 里记下的值做**不等比较**（`DatabaseMaintenance.isOutdated()`，实现是 `DatabaseFiles.isOutdated()`，不解析语意化版本），不相等就重拷 assets 里的数据库。所以**只要动了资料，就一定要 bump `versionName`**，否则老使用者永远留在旧资料上。

### 出包

```bash
export JAVA_HOME=/path/to/jdk-17
export HOME="$PWD/publish/fakehome"                  # 本机固定签名钥匙，见下「签名陷阱」
export ANDROID_PREFS_ROOT="$PWD/publish/fakehome"    # macOS 必加，见下「HOME 单独设无效」
./gradlew assembleDebug
cp app/build/outputs/apk/debug/app-debug.apk "publish/<version>.apk"
```

**macOS 上只设 `HOME` 无效，必须同时设 `ANDROID_PREFS_ROOT`。** Homebrew JDK 17 的 `user.home` 取自系统账号（`getpwuid`），**不读 `HOME`**：把 `HOME` 指到 `publish/fakehome`，`$JAVA_HOME/bin/java` 印出的 `System.getProperty("user.home")` 仍是真实家目录。AGP 找 debug keystore 读的正是 `user.home`，所以只设 `HOME` 会静默用家目录那把钥匙签出 APK（装得上，但指纹与对外版本不同、无法覆盖升级）。加上 `ANDROID_PREFS_ROOT`（AGP 的 pref root 环境变量）后才落到工作区。两个都设后自查：

```bash
export JAVA_HOME=/path/to/jdk-17
export HOME="$PWD/publish/fakehome"
export ANDROID_PREFS_ROOT="$PWD/publish/fakehome"
./gradlew :app:signingReport     # Store: 必须是 publish/fakehome/.android/debug.keystore
```

2026-12-01 本机实测对照：两个都设 → `Store: <工作区>/publish/fakehome/.android/debug.keystore`，SHA-256 `E5:B2:7E:90:…:5B:CC:74`；只设 `HOME`（不设 `ANDROID_PREFS_ROOT`）→ `Store: <真实家目录>/.android/debug.keystore`，SHA-256 `EB:19:ED:08:…:A7:6D:B0`，是另一把钥匙。

出包后核证书指纹（`apksigner` 在 `$ANDROID_SDK/build-tools/<ver>/apksigner`，需要 `JAVA_HOME`）：

```bash
"$ANDROID_SDK/build-tools/35.0.0/apksigner" verify --print-certs "publish/<version>.apk"
# Signer #1 certificate SHA-256 digest 应为：
# e5b27e90dd1f218fe47529bc7342ef21c1f9801155b0959e6f3dfb5db65bcc74
```

**暂存一律放 `publish/`**：macOS 开机时会清空 `/tmp`，放在 `publish/` 的 APK 与数据库备份才能留到下一次发版（`publish/` 已 gitignore，不进仓库）。

**上传用的档名必须是纯 ASCII。** `gh release` 不会报错，但会把非 ASCII 档名吃掉一大截：2026-10-05 用 `publish/湘典-debug-0.4-rc.5.apk` 上传，asset 名称变成 `-debug-0.4-rc.5.apk`，得删掉重传。一律先复制成 `publish/<version>.apk` 再上传。

**对外一律发 debug 签名的 APK。** `app/build.gradle` 的 `release` buildType 没有 `signingConfig`，`assembleRelease` 产出的是**未签名** APK，装不上。

### 回归测试

29 项仪器化测试（数据层 20 + 界面 9），需要模拟器或真机：

```bash
# 无窗口模拟器（本机 AVD：siongtest，API 35 / aosp_atd arm64）
emulator -avd siongtest -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect &
adb wait-for-device
./gradlew :app:connectedDebugAndroidTest   # 全绿应显示 29/29
```

- 测试依赖全部走 `androidTestImplementation` / `testImplementation`，**不进对外发布的 APK**；`assembleDebug` 不跑测试。
- 另有 **150 项 JVM 单元测试（23 个测试类）**：声调格式化 10、变体展开 5、检索装配/竞态/代办 14（`SearchViewModelTest` 含聚类入口委托冒烟）、方言筛选树 3、义项相似度 4、层次聚类 3、社群偵測 5、候选分區搜索 7、三维布局 6、分群锚点布局、布局补间、三维投影 6、标签去重叠 9、轨道视口 17（含屏幕像素命中、框内站点筛选与视口屏幕坐标）、聚类引擎 4、聚类呈现模型 9、聚类会话状态机 4、调色盘 2、Mercator 投影 8（含两轴同单位、不同纬度不塌陷、等比缩放的投影回归锁）、泰森多邊形 6、經緯度 3、版本比较 2、更新解析 8、更新状态 9、显示偏好 6：`./gradlew :app:testDebugUnitTest`，不需要模拟器，几秒完成。
- 断言以**不变量**为主（有序、数量相等、往返一致、重置前后一致），只有少数用例引用具体数据（長沙 的声调与分区、`搜同源("彎腰")` 有结果）。上游资料更新后若测试失败，先核对断言是否仍成立，不要直接改测试。
- 本次（0.4-rc.11 之后）新增的两项针对并发：`rapidResearchesLastWins`（慢查询不得覆盖新结果）、`resetDuringSearchDoesNotCrash`（检索中重置不崩、重置后可继续查）。
- 本次（0.5-alpha.2）新增 3 项仪器化测试（`dialectProfilesLoadFromInfo` 方言画像、`cognateMembershipsMatchDatabase` 同源词成员、`researchOpensClusterAnalysis` 研究入口）与 14 项 JVM 测试（相似度 3、层次聚类 3、布局 1、聚类引擎 2、调色盘 2、ViewModel 聚类 3）。
- `meaningSearchMatchesSubstringsAndExpandsTilde` 锁「搜释义」的子串语义（ADR-0011）：真实库搜「东」「东西」「寻东西」都必须命中 `尋|岳陽路口|~东西:找东西`（`~` 还原为本字），「东」命中数 > 200（旧的 `註釋 MATCH '东'` 只有 42 行），结果无重复键、单次查询 < 5 秒，并用 `Log.i("Lexicon", …)` 打印 `rows`／`elapsedMs` 供 `adb logcat -d -s Lexicon` 核对（2026-11-21 装置实测：搜「寻东西」5 行 514 ms、搜「东」1,278 行 294 ms；单次采样，复跑有 ±10% 浮动）。
- `mapProjectionKeepsGeographicProportion` 用真实 496 点 + 真实底图跑 `fitTransform(1074×1000, padding 12)`，锁地图投影单位：内容高宽比 = 两轴弧度跨度比（误差 < 1%）、`contentHeight > 500 px`（修正前约 12.75 px）、投影点不共线（y 标准差 > contentHeight 的 10%、不同 y 值 > 100），Voronoi 单元格数量等于站点数（按全部 496 点直接调 `voronoiCells()`，不经过 UI 的框内过滤）；其中框内 474 点全部落在 `contentBounds()` 内、框外 22 点落在新底图 bbox 之外。
- `cognateInventoryMatchesRelease` 刻意写死本版的同源词库库存（组数、条数、新增组、调类范围），资料更新时**必须同步更新断言**，不要当普通不变量测试。
- `clusterAnalysisUsesCommunityDetection` 用真实库跑两遍聚类（门槛 1 与默认门槛）：断言参与点数、自动类数 ≥2、`optimalK`／`optimalSilhouette` 与自动分区一致、**轮廓系数 > 0.10 且未标稀疏**、模组度落在 −0.5..1、**每个簇都不小于 `minClusterSize(n)`**、候选池按 k 升序且轮廓系数在 −1..1、每个点都带**数据范围**内的经纬度（100.2–119.7／21.5–33.5；这是方言点分布范围、不是底图裁切框——底图框 108.0–117.2／22.8–31.9 只覆盖 474/496 点）、默认门槛为 6 且默认门槛下是 k=2（这是「可接受候选中轮廓最高」的正常结果，不是退化）、`groupedLayout3D` 类内平均距离小于类间质心距离。真实 k／轮廓系数／Q／类别规模／完整候选表／默认门槛结果全部用 `Log.i("ClusterTest", …)` 打印，跑完用 `adb logcat -d -s ClusterTest` 核对（2026-12-01 第十一轮复测：门槛 1 → 417 点、k=2、类别规模 381/36、轮廓 0.17717221；默认门槛 6 → 211 点、k=2、185/26、轮廓 0.32371852；布局类内 0.3425 < 类间 0.7804）。
- 启动时会自动检查更新（`data/UpdateChecker.kt`，见 ADR-0009）：先 GET GitHub `releases/latest`（连接 5 秒／读取 8 秒），拿不到 tag 再 GET Gitee `releases/latest`；失败静默、不阻断启动、不自动下载安装；结果连同来源站点缓存到 SharedPreferences（`KEY_UPDATE_LATEST`／`KEY_UPDATE_SOURCE`），有新版本时「關於」图标旋转并在面板提示，点按按来源打开 GitHub 或 Gitee 的 Release 页。手动「檢查更新」走同一路径。
- `AndroidManifest` 的 `INTERNET` 权限**只**用于上述更新检查，其余功能仍全程离线。

### 发 Release

```bash
# 0) 清掉上一版留下的数据库备份（回滚点用到下一次发版为止）
ls -la publish/*.db.bak-*   # 先看一眼再删
rm -f publish/*.db.bak-*

git tag <version>                    # lightweight tag（非 annotated）
git push origin master <version>     # 远端 1：GitHub
git push gitee  master <version>     # 远端 2：Gitee
gh release create <version> "publish/<version>.apk" \
  --repo xiang9916/SiongDict \
  --title "<version>" \
  --notes-file <notes> \
  --target master --verify-tag
# 上面这条只发 GitHub；Gitee Release 另跑下面「Gitee 端」
```

- Release `name` 与 tag 同名；asset 名为 `<version>.apk`（不带 `湘典-debug-` 前缀）；`prerelease=false`。
- notes 取 CHANGELOG 顶部那一条，去掉 Markdown 粗体等标记，改写成纯文本逐条列出。
- release 列表按时间排序，最新的一条自动成为 **Latest**。

**双远端：`origin` = GitHub，`gitee` = Gitee。** 两者内容相同、各自独立发 Release，每次发版**两个都要推**（只推 GitHub 会让 Gitee 上的旧版一直是 App 的备用更新源）。首次或换机时建一次远端：

```bash
git remote -v | grep -q '^gitee' || git remote add gitee https://gitee.com/xiang9916/SiongDict.git
```

凭证不入库、不入 URL：GitHub 走 `gh` 与其 git 凭证；Gitee 推送走 macOS Keychain（`git credential-osxkeychain`，仓库已配 `credential.helper`）。**绝对不要把 token 拼进 remote URL**（`https://<token>@gitee.com/...`）—— `git remote -v`、`.git/config` 与报错日志都会把它带出来，且会随 `.git/` 留在本机。

#### Gitee 端（OpenAPI v5）

Gitee Release 的 token 只放仓库外的 `~/.config/gitee/token`（`chmod 600`），由脚本在运行时用 `os.path.expanduser("~/.config/gitee/token")` 读入，**不打印、不写进任何被跟踪的文件、不写进 remote URL**。最小脚本（建 Release + 传 APK，已存在则取回 id 复用）：

```python
import json, os, urllib.error, urllib.parse, urllib.request

tok = open(os.path.expanduser("~/.config/gitee/token")).read().strip()
ver = "0.5-rc.11"                     # 换成当前版本
repo = "https://gitee.com/api/v5/repos/xiang9916/SiongDict"
body = open(f"publish/release-notes-{ver}.txt", encoding="utf-8").read()

# 1) 建 Release（name/body/prerelease 与 GitHub 端一致；prerelease 传字符串 "false"）
data = urllib.parse.urlencode({
    "access_token": tok, "tag_name": ver, "name": ver, "body": body,
    "target_commitish": "master", "prerelease": "false",
}).encode()
try:
    rel = json.load(urllib.request.urlopen(
        urllib.request.Request(f"{repo}/releases", data=data, method="POST")))
except urllib.error.HTTPError:        # 400 = 该 tag 已有 Release
    q = urllib.parse.urlencode({"access_token": tok})
    rel = json.load(urllib.request.urlopen(f"{repo}/releases/tags/{ver}?{q}"))

# 2) 传 APK：multipart，字段名分别必须是 access_token 与 file
boundary = "----siongdict"
apk = open(f"publish/{ver}.apk", "rb").read()
head = (
    f"--{boundary}\r\nContent-Disposition: form-data; name='access_token'\r\n\r\n{tok}\r\n"
    f"--{boundary}\r\nContent-Disposition: form-data; name='file'; filename='{ver}.apk'\r\n"
    "Content-Type: application/vnd.android.package-archive\r\n\r\n"
).encode()
payload = head + apk + f"\r\n--{boundary}--\r\n".encode()
req = urllib.request.Request(
    f"{repo}/releases/{rel['id']}/attach_files", data=payload, method="POST",
    headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
print(json.load(urllib.request.urlopen(req))["browser_download_url"])
```

（`file` 字段照抄，不要改名；`access_token` 也可以放查询串，但放表单里不会进 shell 历史。）

**匿名核验（不带 token，等于使用者视角）：**

```bash
git ls-remote gitee refs/heads/master refs/tags/<version>    # 两个 hash 应与本地 HEAD / tag 相同
curl -sS https://gitee.com/api/v5/repos/xiang9916/SiongDict/releases/latest \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["tag_name"], [a["name"] for a in d["assets"]])'
```

- 应看到 `tag_name` 等于当前版本、assets 含 `<version>.apk`；Gitee 还会自动挂 `<version>.zip`／`<version>.tar.gz` 源码包，属预期，不是多余附件。
- 资产名必须纯 ASCII 的 `<version>.apk`；Gitee Release 页是 `https://gitee.com/xiang9916/SiongDict/releases/tag/<version>`（非浏览器 UA 的 `curl` 可能被 302 到源码包，带浏览器 UA 才是 HTML；不影响 OpenAPI 与 App 的更新检查）。
- 发版前后各跑一次 §1 的三条自查：token 不在仓库内，除 §1 那行自查指令本身外应 0 命中；`git status` 不应出现任何 token 相关文件。

### 签名陷阱

debug keystore 是**每台机器各自生成**的（`~/.android/debug.keystore`）。换一台机器出包，签名指纹就变了，已安装旧版的装置升级时会 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`，升级前先卸载旧版。跨机器发版时，release notes 里要明写这条提醒。

**本机（维护者）的对外发版钥匙固定在 `publish/fakehome/.android/debug.keystore`**，不在家目录。`publish/` 已 gitignore，所以钥匙随工作区留在本机；**换对话、换 AI 会话都不影响签名**，只要仍按 §6「出包」先 `export HOME="$PWD/publish/fakehome"` 且同时 `export ANDROID_PREFS_ROOT="$PWD/publish/fakehome"`（macOS 上 `HOME` 单独设对 JDK 无效，见上「出包」）。自查顺序：

1. 出包前跑 `./gradlew :app:signingReport`，确认 `Store:` 指向 `publish/fakehome/.android/debug.keystore`（而不是家目录那把）；
2. 若 Gradle daemon 已用错钥匙（导出 `HOME`／`ANDROID_PREFS_ROOT` 之前启动过），先 `./gradlew --stop` 再带两个变量重跑；
3. 出包后核证书指纹应为 SHA-256 `e5b27e90dd1f218fe47529bc7342ef21c1f9801155b0959e6f3dfb5db65bcc74`（与 0.5-alpha.3 起各版逐位相同），可用 `apksigner verify --print-certs` 核对。

家目录那把（`~/.android/debug.keystore`）只用于本机开发装机；两类包签名不同，不能互相覆盖安装。钥匙文件本身**不进仓库**（§1）。

**自 `0.5-rc.12`（2026-12-29）起启用新的持久化发布签名**：使用本机仓库外的 `signingkey.jks` 与 `keystore.properties`（两者均在 `.gitignore` 中，绝不入库；口令与密钥内容不写入任何被跟踪文件）。公开证书指纹为：

- `SHA1: 02:0C:13:40:0B:39:83:FA:CE:3B:D1:92:0C:2E:79:58:9B:0A:93:AE`
- `SHA256: 60:60:9D:BA:C3:EA:B8:3A:62:50:45:D8:F4:E3:35:B9:0C:97:7F:E0:DD:C8:0B:4F:C2:95:B7:BF:25:27:7C:40`

## 7. 已知陷阱

1. **`.gitignore` 的 `*.db` 会让 `git add app/src/main/assets/databases/` 静默跳过数据库**，不报错也不提示。真要加得 `git add -f`（本项目政策是只留在本机，见 §1、§3）。
2. **`README.md` / `CHANGELOG.md` 各有两份，必须逐字节一致。** App 的「说明」页读的是 `app/src/main/assets/` 里那一份（`ui/InfoDialog.kt` 的 `InfoDialog()`），只改仓库根目录那份，会出现「仓库写的」和「App 显示的」不一致。改完自查：
   ```bash
   md5 README.md app/src/main/assets/README.md
   md5 CHANGELOG.md app/src/main/assets/CHANGELOG.md
   ```
3. 资料更新后别忘了 `README.md` 里的三个数字（方言点数、同音字组数、读音条数）。
4. `tools/tables/` 不存在于仓库中，任何指向 `tools/tables/...` 的文档路径都只是**上游 MCPDict 的相对位置**，不是本仓库的文件。
5. **方言筛选走分区树，不再按「方言岛」分单组开关。** 右上「方言筛选」对话框显示音典一级／二级／三级分区树（全部展开、多选、父节点三态）；默认不筛选（全部显示）。方言岛（闽／岭东／岭南）在各自分区叶子下勾选即显示；`SearchViewModel.isDialectVisible()` 以 `leafKey()`（前三段分区路径）是否在 `selected` 集合判断。改筛选会即时重跑当前检索。
6. Gradle 开了 `org.gradle.configuration-cache=true`；AGP 8.7.3 与 Kotlin 2.0.21 是硬绑定，`org.jetbrains.kotlin.android` 与 `org.jetbrains.kotlin.plugin.compose` 两个 plugin 版本必须保持一致。
7. 数据库备份档 `*.db.bak-YYYYMMDD-HHMMSS` 由管线自动产生，留在 `app/src/main/assets/databases/` 会被一起打进 APK——App 根本不读它们。已在 `.gitignore` 加 `*.db.bak-*`，仍请在出包前确认该目录只剩两个 `.db`。
8. **2026-10-04 重写过一次 git 历史**（`git-filter-repo`），剔除非代码 blob：`--strip-blobs-bigger-than 1M`，加 `*.tsv`／`*.geojson`／`*.ttf`／`*.otf`／`*.apk`／`*.db`／`*.csv`／`*.xlsx`／`*.zip`／`*.DS_Store` 等 glob，加历史遗留目录 `tools/tables`、`方言.geojson`、`bin`、`font`、`cgi`、`libs`、`gen`、`.settings`、`.kotlin`、`assets/databases`、`app/src/main/assets/maps`、`app/src/main/res/font`。结果：`.git` 由 **882 MB 降至 9 MB**，提交数 1672 → 740（被剪掉的是只动数据、重写后变空的提交，代码提交全在），19 个 tag 全部重写并强推。**重写后 `HEAD^{tree}` 与重写前逐位元组相同**（`4b7b0c941040efab83d031611b88a890720222f5`），代码内容零改动；全新 clone 可以正常 `assembleDebug` 并打出带数据库的 APK。三条后果要记住：
   - 旧 clone 的历史已与远端分岔，**从新 clone 推送**；
   - 别再往仓库提交大档，否则又要重写一次历史（`git-filter-repo` 需另装，`pip3 install git-filter-repo`）；
   - GitHub Release 挂在 tag 名称上，重写 tag 不影响 Release 本体（0.4-rc.4 的 APK 仍在，未受影响）。

   顺带：这次重写也把历史上的 `.kotlin/errors/errors-*.log`（含建置机家目录路径）一并抹掉了。

9. **lint 目前 0 errors / 24 warnings，全部属于「已知可接受」**：7 条 GradleDependency（3 条应用依赖 + 4 条测试依赖/BOM 的版本提示，版本有意固定）、10 条启动图标形状、5 条 round 图标与方图标内容重复、2 条自适应图标缺 monochrome。发版不阻塞；要清掉它们需单独评估图标品牌与依赖升级，不要顺手改。
10. **本 App 唯一的联网用途是「檢查更新」。** 启动时与「關於」面板手动点按时先 GET `https://api.github.com/repos/xiang9916/SiongDict/releases/latest`，GitHub 失败再 GET `https://gitee.com/api/v5/repos/xiang9916/SiongDict/releases/latest`（两家都是匿名公开 GET，**代码里不得出现任何 API key／token**；连接 5 秒、读取 8 秒，失败静默、不自动下载安装，见 ADR-0009）；结果来源记在 `AppPrefs.KEY_UPDATE_SOURCE`，点按打开与来源一致的 Release 页。`INTERNET` 权限只为此存在。除此之外全部离线，不要为其他功能加联网。
11. **`app/src/main/assets/maps/provinces.json` 是派生产物，不要提交上游原件。** 它由 `tools/build_map.py` 从 MCPDict 的 `china.json` 裁切简化而来（bbox 108.0–117.2／22.8–31.9、容差 0.005°）；上游 `china.json`（约 928 KB）与任何原始 geojson 一律只留本机（§1）。要改底图就改脚本重跑，不要手改 JSON。地图页全程离线：别加线上图砖、第三方地图库或任何联网请求（唯一联网用途见第 10 条）。
12. **「搜释义」不能退回 `註釋 MATCH`。** FTS5 `unicode61` 把连续汉字当成一个 token，`註釋 MATCH '东西'` 只命中 256 行，而子串实际有 916 行，所以要 `instr(註釋, ?)` 全表扫；注释里的 `~` 还要 `REPLACE` 成该条字组的本字（取 `字組` 第一个空白分段，多字组只有 92 行、属近似）。每个查询最多展开 4 组字形变体、结果上限 2,000 条，保持 `ORDER BY 排序`。详见 ADR-0011。

## 8. 自动清理缓存与构建产物（瘦身规范）

- **完成任务后主动清理**：完成模拟器测试、构建或发布后，立即清理可再生的缓存与构建产物，不要留着下次再说；任务收尾前自查一遍。
- **清理范围**：
  - `publish/avd-home/`：Android 模拟器镜像与用户数据，用完即清，或仅在测试期间临时创建（对应 §6 的无窗口 AVD 回归）；
  - `publish/gradle-home/`、`.gradle/`、`.kotlin/`、`build/`、`app/build/`：Gradle 与 Kotlin 构建缓存及中间产物，随时可重新生成。
- **必须保留**：`publish/fakehome/` 中的签名配置，以及 `publish/` 下的发布记录、脚本与 APK 等明确留档文件（红线见 §1）。
- **严禁提交**：任何构建缓存或模拟器镜像都不进 Git；清理后确认 `git status` 只留本次源码／文档改动再收工。
