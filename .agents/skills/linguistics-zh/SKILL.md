---
name: linguistics-zh
description: "汉语方言（湘语）字音只读查询与共享底座：提供 siongdict.db / cognates.db 唯一表结构事实源、IPA 切分口径、同韵母摊开取证（rhyme_check.py finals）、同音字与桥字纯 SQL 统计、以及通用故障排查。其余专项工作流见同级技能：上游更新（linguistics-update-mcpdict2siongdict）、批量判归音类（linguistics-rhyme-classify）、归摄（linguistics-which-rhyme-group）、声母归组（linguistics-which-consonant-group）、候选汇报（linguistics-new-cognate-phrase-report）、人工写库（linguistics-cognate-edit）、整库重建（linguistics-cognate-pipeline）。触发词：同音字统计、桥字统计、IPA 解析、声母韵母声调、表结构、database-schema、finals、方言读音查询、湘典、SiongDict。"
whenToUse: 用户需要查询 siongdict.db 或 cognates.db 的表结构与读音、做同音字或桥字统计、用 finals 摊开某点某韵母的全部同音字、解析方言 IPA 音标、或排查通用数据库与路径问题时。
metadata:
  owner: xiang
  status: active
  supersedes: cognate-pipeline, homophone-stats
---

# 汉语方言学只读底座（linguistics-zh）

面向 SiongDict（湘典）汉语方言数据的**只读查询与共享底座**。本技能维护全套方言学技能共用的**表结构事实源、IPA 切分口径、`rhyme_check.py` 共享脚本、同音/桥字纯 SQL 统计与通用排障**；专项工作流已按职责拆分到同级技能。

## 一、方言学技能分工总览

| 要做的事 | 使用技能 |
| --- | --- |
| 查库结构、只读查音、`finals` 同韵母摊开取证、同音字/桥字统计、IPA 切分 | **本技能（`linguistics-zh`）** |
| 从 `osfans/MCPDict` 拉取上游并重建 `siongdict.db` / `variants.json` | `linguistics-update-mcpdict2siongdict` |
| 已知基准字，批量判定一批读音属于哪个同源音类（`ask`/`parse`/`classify`） | `linguistics-rhyme-classify` |
| 判一个韵母属于中古十六摄哪一摄（归摄、合流、文白层） | `linguistics-which-rhyme-group` |
| 判一个声母属于中古三十六字母哪一声组（清浊演化、腭化） | `linguistics-which-consonant-group` |
| 把一批候选同源词组按 A/B/C 分级汇报给维护者裁决（只读） | `linguistics-new-cognate-phrase-report` |
| 人工增删改 `cognates.db`、合并/改名词组、重算 `cognate_groups`、导出 CSV（写库） | `linguistics-cognate-edit` |
| 运行 `tools/cognate_pipeline.py` 破坏性整库重建 `cognates.db` 与桥字聚类调参 | `linguistics-cognate-pipeline` |

## 二、数据与工具位置

| 对象 | 路径（相对仓库根） |
| --- | --- |
| 源字音库 | `app/src/main/assets/databases/siongdict.db` — FTS5 虚表 `langs`、`info` |
| 同源词库 | `app/src/main/assets/databases/cognates.db` — 表 `cognates`、`cognate_groups` |
| 仓库共享脚本 | `tools/ipa_parser.py`、`tools/cognate_pipeline.py`（唯一事实源，不在技能内保存副本） |
| 技能共享脚本 | `.agents/skills/linguistics-zh/scripts/rhyme_check.py`（自动加载仓库 `tools/ipa_parser.py`） |
| 上游数据源 | `../MCPDict-master/tools/tables/`（与 `SiongDict/` 同级） |

两个 `.db` 均不在版本控制内（`.gitignore` 有 `*.db`），缺失时走 `linguistics-update-mcpdict2siongdict` 与 `linguistics-cognate-pipeline` 重建。

## 三、本技能子功能路由

| 你要做的事 | 读这个 reference |
| --- | --- |
| 查两个库的表结构、列含义、App 侧查询模式 | `references/database-schema.md` |
| 统计某组的同音字、找最高频共用字（桥字）、报告缺失方言（**纯 SQL，无 CLI**） | `references/homophone-stats.md` |
| 把 MCPDict 音标解析为声母/韵母/声调；增补声母规则 | `references/ipa-parsing.md` |
| 报错、列名简繁混用、空库污染、路径与 schema 排查 | `references/troubleshooting.md` |

## 四、共享只读取证命令

```bash
# 同韵母取证：把一个韵母在该点的全部同音字按调类摊开（只读；供判音类、归摄与汇报复用）
python3 .agents/skills/linguistics-zh/scripts/rhyme_check.py \
  --db app/src/main/assets/databases/siongdict.db \
  finals --lang 慈利 --ipa tsʰən3

# 只读健康检查：schema 版本 + auto/manual 分布
sqlite3 -readonly app/src/main/assets/databases/cognates.db \
  "PRAGMA user_version; SELECT source, COUNT(*) FROM cognates GROUP BY source;"
```

**注意**：
- 所有脚本调用务必显式传 `--db`，只读查询尽量使用 `sqlite3 -readonly`，避免误建 0 字节空库。
- `siongdict.db` 的 `langs` 表五列全为繁体（`字組`、`語言`、`讀音`、`註釋`、`排序`）；`cognates` 表没有任何索引，批量查询前先评估规模（见 `references/database-schema.md`）。
- 凡涉及修改 `cognates.db`，请切换到 `linguistics-cognate-edit`（人工写库）或 `linguistics-cognate-pipeline`（整库重建）。
