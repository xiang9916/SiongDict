---
name: linguistics-cognate-pipeline
description: "同源词库（cognates.db）破坏性整库重建与桥字验证算法：运行 tools/cognate_pipeline.py、维护 SEMANTIC_RULES / LABEL_MAP / SUPPRESSED_SEMANTIC_TAGS、理解或调参桥字查找表与贪心极大团聚类、执行重建前备份与重建后一致性校验。触发词：重建同源词库、cognate_pipeline、桥字验证、桥字聚类、贪心团、SEMANTIC_RULES、SUPPRESSED_SEMANTIC_TAGS、min_bridge、重建 cognates.db。"
---

# linguistics-cognate-pipeline — 同源词库整库重建与桥字算法

负责运行仓库 [tools/cognate_pipeline.py](../../../tools/cognate_pipeline.py) 整库重建 `cognates.db`，以及维护自动语义规则与桥字验证聚类算法。

> **唯一事实源**：直接运行仓库根目录的 `tools/cognate_pipeline.py`（依赖同目录 `tools/ipa_parser.py`），**不在技能目录保存脚本快照**，避免旧快照重建导致已清理条目复活。

## 一、重建前三条红线（强制）

⚠️ **`tools/cognate_pipeline.py` 是破坏性重建**：它先 `os.remove()` 目标库，只把 `source='manual'` 的行搬回来。

1. **先备份到 `publish/`**（勿放 `/tmp`，勿放 `app/src/main/assets/databases/`）：
   ```bash
   cp -p app/src/main/assets/databases/cognates.db \
     "publish/cognates.db.bak-$(date +%Y%m%d-%H%M%S)"
   ```
2. **确认目标 `cognates.db` 存在且非空，并先检查有无误标为 `auto` 的人工行**。
   `load_manual_entries()` 在文件缺失或任何异常时会**静默返回空列表**，随后删库重建，导致全部人工同源词归零且无报错：
   ```bash
   ls -la app/src/main/assets/databases/cognates.db
   sqlite3 -readonly app/src/main/assets/databases/cognates.db \
     "PRAGMA user_version; SELECT source, COUNT(*) FROM cognates GROUP BY source;"
   ```
3. **只使用 `user_version=3` 单表版脚本**（当前仓库 `tools/cognate_pipeline.py`），绝不混用历史 `user_version=2` 双表版。

## 二、核心命令

```bash
# 显式传入 --db 与 --output，避免误建 0 字节空库
python3 tools/cognate_pipeline.py \
  --db app/src/main/assets/databases/siongdict.db \
  --output app/src/main/assets/databases/cognates.db
```

## 三、重建后必做校验

```bash
DB=app/src/main/assets/databases/cognates.db
sqlite3 -readonly "$DB" "PRAGMA user_version;"
sqlite3 -readonly "$DB" "SELECT source, COUNT(*) FROM cognates GROUP BY source;"
sqlite3 -readonly "$DB" "SELECT COUNT(*) FROM cognate_groups;"
# 组表与明细一致性检查（必须返回 0 行）
sqlite3 -readonly "$DB" "
SELECT g.cognate_group FROM cognate_groups g
LEFT JOIN (SELECT cognate_group, COUNT(*) n, COUNT(DISTINCT lang) d
           FROM cognates GROUP BY cognate_group) x
  ON x.cognate_group = g.cognate_group
WHERE g.member_count <> x.n OR g.dialect_count <> x.d;"
```

预期：`user_version = 3`；`manual` 条数与 Step 0 输出的 `Found N manual entries` 一致（扣除 Step 5.5 零陵过滤项，若有）；组表与明细零差异。若不符，立即从 `publish/cognates.db.bak-*` 恢复。

## 四、详细参考

- 六步重建流程、`SEMANTIC_RULES` / `SUPPRESSED_SEMANTIC_TAGS` / 零陵修补 → `references/cognate-pipeline.md`
- 桥字查找表、`min_bridge`、贪心极大团聚类与组 ID 命名 → `references/bridge-verification.md`
- 数据库表结构 → `.agents/skills/linguistics-zh/references/database-schema.md`
- 人工增删改与救回误标 `auto` → `linguistics-cognate-edit`
- IPA 切分口径 → `.agents/skills/linguistics-zh/references/ipa-parsing.md`
