---
name: linguistics-zh
description: 汉语方言（湘语）同源词与字音分析工作台：同源词识别与库构建，同韵母取证判归同源音类，桥字验证、同音字统计、IPA 解析，以及 cognates.db 的查询、人工编辑与导出（MCPDict 上游更新见 linguistics-update-mcpdict2siongdict；十六摄归摄见 linguistics-which-rhyme-group；声母归组见 linguistics-which-consonant-group）。触发词：同源词、cognate、词源组、义类、语义分组、判归音类、同源音类、桥字、桥字分析、同音字统计、IPA 解析、声母韵母声调、湘典、SiongDict、方言读音。
whenToUse: 用户需要从 MCPDict 更新/重建字音数据库，判定一批方言读音的同源音类归属，构建或人工编辑同源词库，做桥字或同音字统计，解析方言 IPA 音标，或对 siongdict.db、cognates.db 做查询与导出时。
metadata:
  owner: xiang
  status: active
  supersedes: cognate-pipeline, homophone-stats
---

# 汉语方言学技能库（linguistics-zh）

面向 SiongDict（湘典）汉语方言数据的**数据更新、同源词识别、同音字分析与 IPA 解析**工作台。

本技能是原 `cognate-pipeline` 与 `homophone-stats` 两个技能的合并体。
**所有子功能拆到 `references/`**，本文件只负责**路由**与**安全红线**。

### 技能边界（与本机另两个技能的分工，2026-11-24 定）

| 要做的事 | 用哪个技能 |
|---|---|
| **从 osfans/MCPDict 更新字音数据、重建 `siongdict.db` / `variants.json`** | `linguistics-update-mcpdict2siongdict` |
| 重建同源词库、改库、算桥字、解析 IPA、**判归同源音类** | **本技能** |
| 判一个韵母**属于中古十六摄哪一摄**（归摄、合流、文白层） | `linguistics-which-rhyme-group` |
| 判一个声母**属于中古哪一声组**（三十六字母、清浊演化、腭化） | `linguistics-which-consonant-group` |
| 把一批候选组**汇报**给维护者裁决（分级、合并建议） | `linguistics-new-cognate-phrase-report` |

两者都要「同韵母字」时，**取证命令（`rhyme_check.py finals`）与库结构只在本技能维护**，
另两个技能直接引用，不复制；反过来本技能**不维护十六摄总表**（在归摄技能的 `references/16摄206韵.md`）。

## 一、数据位置

| 对象 | 路径（相对工作区根） |
|---|---|
| 源字音库 | `app/src/main/assets/databases/siongdict.db` — FTS5 虚表 `langs`、`info` |
| 同源词库 | `app/src/main/assets/databases/cognates.db` — 表 `cognates`、`cognate_groups` |
| 构建脚本 | 仓库 `tools/`；本技能 `scripts/` 是同版本快照 + 工作流脚本 |
| 上游数据源 | `MCPDict-master/tools/tables/` — `output/*.tsv`、`output/_詳情.json`、`data/正字.tsv` |

`MCPDict-master/` 与 `SiongDict/` 需**同级**（`build_db.py` 的默认路径按此推断）。
两个 `.db` 都不在版本控制内（`.gitignore` 有 `*.db`），缺失时按 `data-update.md` 重建。

## 二、子功能路由

| 你要做的事 | 读这个 reference |
|---|---|
| **从 osfans/MCPDict 更新数据、重建 siongdict.db / variants.json（已拆出）** | `linguistics-update-mcpdict2siongdict` |
| **判定一批读音属于哪个同源音类（同韵母比较）**；`finals` 摊开某点某韵母的全部同音字 | `references/rhyme-verification.md` |
| 重建/重新生成同源词库；管线五步流程与语义规则 | `references/cognate-pipeline.md` |
| 理解或调参桥字验证算法（桥表、min_bridge、贪心团聚类、组 ID 命名） | `references/bridge-verification.md` |
| 手工新增 / 改名 / 合并 / 删除同源词组与条目 | `references/manual-editing.md` |
| 统计某组的同音字、找最高频共用字（桥字）、报告缺失方言（**纯 SQL，无 CLI**） | `references/homophone-stats.md` |
| 把 MCPDict 音标解析为声母/韵母/声调；增补声母规则 | `references/ipa-parsing.md` |
| 查两个库的表结构、列含义、App 侧查询模式 | `references/database-schema.md` |
| 报错、数据丢失、跨机器路径、schema 版本不一致 | `references/troubleshooting.md` |
| 判某韵母归中古十六摄哪一摄（**不在本技能**） | `linguistics-which-rhyme-group`（底表在其 `references/16摄206韵.md`） |

## 三、脚本

`scripts/` 全部纯标准库（Python 3.6+），无需安装依赖。

```bash
# ── 工作流一：从 osfans/MCPDict 更新基础数据（详见 references/data-update.md）
python3 scripts/data_update.py --check --baseline-date <上次发布日>   # 只看差异，不写文件
python3 scripts/data_update.py                                     # 拉取最新并重建

# ── 工作流二：同韵母比较，判归同源音类（详见 references/rhyme-verification.md）
python3 scripts/rhyme_check.py --db <siongdict.db> ask --lang 慈利 --ipa tsʰən3 --refs 金,今
python3 scripts/rhyme_check.py --db <siongdict.db> parse --in notes.txt --out cand.tsv
python3 scripts/rhyme_check.py --db <siongdict.db> classify --cand cand.tsv \
    --class ɣan=减,限,陷 --class gien=见,剑 --class gin=金,今 --class dzen=吞
python3 scripts/rhyme_check.py --db <siongdict.db> sql --cand cand.tsv \
    --group Press_gin6 --label 按压

# ── 同韵母取证：把一个韵母在该点的同音字按调类摊开（只读；判音类与归摄的输入）
python3 scripts/rhyme_check.py --db <siongdict.db> finals --lang 慈利 --ipa tsʰən3
#   → 韵母 ən｜76 条读音 / 218 个有效字｜调类 1:74 2:82 3:39 5:23

# ── 同源词库重建（破坏性 —— 先备份）
python3 scripts/cognate_pipeline.py --db <siongdict.db> --output <cognates.db>
```

**务必显式传 `--db` / `--output`**：默认路径是按脚本自身位置向上推断的
（`SCRIPT_DIR/../app/src/main/assets/databases/`）。在本技能目录下会指向不存在的文件，
而 `sqlite3.connect()` 会**先创建一个 0 字节空库再报错**，污染目录。

**同音字／桥字统计没有 CLI 脚本**：早年文档写的 `scripts/homophone_stats.py` 从未存在过。
要查就照 `references/homophone-stats.md` 里的 SQL 跑，那些语句都已在真库验证过。

**`scripts/` 必须与仓库 `tools/` 同版本。** `cognate_pipeline.py` 曾在技能里留 2026-10-08 旧快照，
比仓库版少了「零陵 4/5 调不可用条目」的清理，拿旧快照重建会让已清掉的条目复活。同步与自查：

```bash
cd <SiongDict 仓库> && cp tools/cognate_pipeline.py tools/ipa_parser.py \
    $SKILLS/linguistics-zh/scripts/ && rm -rf $SKILLS/linguistics-zh/scripts/__pycache__
md5 -q tools/cognate_pipeline.py $SKILLS/linguistics-zh/scripts/cognate_pipeline.py
md5 -q tools/ipa_parser.py      $SKILLS/linguistics-zh/scripts/ipa_parser.py
# 两对指纹各自必须相同。2026-11-24 基线：
#   cognate_pipeline.py fefef17b48d6f9108d19201875a76b60
#   ipa_parser.py       46e340503d75ab049d30a9d0f28f7e41
```

## 四、开工前必做（数据安全）

⚠️ **`cognate_pipeline.py` 是破坏性重建**：它先 `os.remove()` 目标库，
只把 `source='manual'` 的行搬回来。动手前无条件先备份：

```bash
cp -p cognates.db "publish/cognates.db.bak-$(date +%Y%m%d-%H%M%S)"
```

备份放 `publish/`（已 gitignore、不会被开机清空），**别放 `/tmp`**，macOS 开机会清空它。

**三条红线**（完整说明见 `references/troubleshooting.md`）：

1. **跑 `cognate_pipeline.py` 之前，先确认目标库存在。**
   `load_manual_entries()` 在文件缺失或任何异常时**静默返回空列表**，紧接着就删库重建，
   全部人工同源词记录归零，且不会有任何报错或警告。
2. **手工录入必须显式写 `source='manual'`。**
   `cognates.source` 的列默认值是 `'auto'`，**省略该列 = 下次重建必被删除**。
   （历史上真实发生过：现存库里有 39 条人工记录被误标为 `auto`，
   其中 `Erase_dzut8` 整组 22 条会在重建时消失。）
3. **只使用 `user_version=3` 单表版脚本。**
   旧的 `cognate_auto` / `cognate_manual` 双表版（`user_version=2`）**两版脚本各自独立运行**，
   会互相静默清空人工数据。

另外：`.gitignore` 的 `*.db` **不匹配** `*.db.bak-*`，仓库里已因此混入 5 个
`cognates.db.bak-*`。**备份一律放仓库外**，别再往 `databases/` 里丢。

## 五、验证

```bash
# 库健康检查：schema 版本 + auto/manual 分布
sqlite3 -readonly <cognates.db> \
  "PRAGMA user_version; SELECT source, COUNT(*) FROM cognates GROUP BY source;"

# 字音库重建可复现性（发布前验一次）
md5 -q app/src/main/assets/databases/siongdict.db
```

`cognates` 表**没有任何索引**，对 `(lang, ipa)` 或 `cognate_group` 的查询都是全表扫描，
批量操作前先评估规模。详见 `references/database-schema.md`。
