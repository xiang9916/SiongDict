---
name: linguistics-cognate-edit
description: "人工编辑与安全写入 SiongDict 同源词库（cognates.db）：新增条目/新组、改名、合并、删除、方言点改名后修引用、修复误标为 auto 的人工记录、重算 cognate_groups 与导出 CSV。配合 linguistics-new-cognate-phrase-report 形成「只读汇报 → 人工裁决 → 安全写库」闭环。触发词：改库、写库、入库、新增同源词、合并同源词组、改名词组、删除同源词、source=manual、重算 cognate_groups、方言改名修复、dbwriter、同源词编辑。"
---

# linguistics-cognate-edit — 同源词库人工编辑与安全写库

负责对 `app/src/main/assets/databases/cognates.db` 执行**所有人工写库操作**（增、删、改、合并、方言改名迁移、重算组表与 CSV 导出）。

本技能与只读的 `linguistics-new-cognate-phrase-report` 配合，形成 **「只读汇报 → 人工裁决 → 安全写库」** 职责隔离；破坏性整库重建见 `linguistics-cognate-pipeline`，库表结构唯一事实源见 `.agents/skills/linguistics-zh/references/database-schema.md`。

## 一、开工前四条铁律（强制）

1. **先备份到仓库根 `publish/`**（已 gitignore，不被重启清空，也不进 APK）：
   ```bash
   cp -p app/src/main/assets/databases/cognates.db \
     "publish/cognates.db.bak-$(date +%Y%m%d-%H%M%S)"
   ```
   - 严禁放 `/tmp`（系统重启清空）。
   - 严禁放 `app/src/main/assets/databases/`（会被 `assembleDebug` 打包进 APK）。
2. **凡是人工录入的行，必须显式写 `source='manual'`**。
   `cognates.source` 默认值为 `'auto'`，省略该列会在下次管线重建时整行被静默删除。
3. **每次改完 `cognates` 后，必须重算 `cognate_groups`**（并核对组表与明细零差异）。
4. **批量修改必须用事务包裹**（`BEGIN;` → 核对 → `COMMIT;`）；写 SQL 时注意 `siongdict.db` 的 `langs` 五列全为繁体（`字組`、`語言`、`讀音`、`註釋`、`排序`），`cognates` 字列为复数 `chars`。

## 二、常用命令

### 1. 用脚本安全生成 `INSERT`（自动解析 IPA 与 `sort_key`、写死 `source='manual'`）

```bash
python3 .agents/skills/linguistics-zh/scripts/rhyme_check.py \
  --db app/src/main/assets/databases/siongdict.db sql \
  --cand cand.tsv --group Press_gin6 --label 按壓 > publish/insert.sql
```

### 2. 入库后必做核对

```bash
DB=app/src/main/assets/databases/cognates.db
sqlite3 -readonly "$DB" "PRAGMA user_version; SELECT source, COUNT(*) FROM cognates GROUP BY source;"
sqlite3 -readonly "$DB" "SELECT COUNT(*) AS groups FROM cognate_groups;"
# 组表统计与明细一致性校验（必须返回 0 行）
sqlite3 -readonly "$DB" "
SELECT g.cognate_group FROM cognate_groups g
LEFT JOIN (SELECT cognate_group, COUNT(*) n, COUNT(DISTINCT lang) d
           FROM cognates GROUP BY cognate_group) x
  ON x.cognate_group = g.cognate_group
WHERE g.member_count <> x.n OR g.dialect_count <> x.d;"
```

## 三、详细参考

- 完整 SQL 模板（单条/新组/改名/合并/删条/方言改名修引用/救回误标 `auto`/重算组表/导出 CSV）→ `references/manual-editing.md`
- 数据库表结构与列名约定 → `.agents/skills/linguistics-zh/references/database-schema.md`
- 批量同韵母判归音类 → `linguistics-rhyme-classify`
- 候选分级汇报（只读） → `linguistics-new-cognate-phrase-report`
- 整库重建管线（破坏性） → `linguistics-cognate-pipeline`
