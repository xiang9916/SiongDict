# 子功能：人工编辑同源词库

管线只能自动处理有规则的义类；绝大多数同源词组靠人工整理。
本文件给出可安全重放的 SQL 模板。

## 铁律

1. **先备份到 `publish/`。**
   ```bash
   cp -p cognates.db "publish/cognates.db.bak-$(date +%Y%m%d-%H%M%S)"
   ```
   > **别放 `/tmp`**：macOS 开机会清空 `/tmp`，重启一次备份就没了（2026-10-05 真实发生过，
   > 一份 882 MB 的恢复备份就这样消失）。
   > **放 `publish/`**：它在仓库根的 `.gitignore` 里，既不会误提交，也不会被 `assembleDebug`
   > 打进 APK。
   > **一律放 `publish/`，`app/src/main/assets/databases/` 只保留两个 `.db`**：`.gitignore` 的 `*.db` **不匹配** `*.db.bak-*`，
   > 历史上已因此混进 5 个 `cognates.db.bak-*`，而且它们会被一起打包进 APK（App 根本不读）。
2. **凡是人工录入的行，必须显式写 `source='manual'`。**
   `cognates.source` 的列默认值是 `'auto'`（`NOT NULL DEFAULT 'auto'`）。
   省略该列 → 被当成算法产物 → **下次重建整行删除，无提示**。
   这是本技能库历史上真实发生过的数据事故，见 `troubleshooting.md`。
3. **每次改完 `cognates`，都要重算 `cognate_groups`**（见文末）。
4. 用事务包裹批量改动，先 `BEGIN;`，核对无误再 `COMMIT;`。

## 从源库取一条完整记录

`siongdict.db` 的 `langs` 是 FTS5 虚表，`字組` 是**空格连接的同音字组**。
**列名一律繁体**（`字組`、`語言`、`讀音`、`註釋`、`排序`），写简体会直接报
`Parse error: no such column: 字组`，这是本技能库历史上最常见的报错来源：

```sql
SELECT 字組, 讀音, 註釋, 排序 FROM langs
WHERE 字組 MATCH '藏' AND 語言 = '天柱竹林';
```

| `langs` 列 | 对应 `cognates` 列 |
|---|---|
| `字組` | `chars`（可只取其中一个字） |
| `語言` | `lang` |
| `讀音` | `ipa` |
| `註釋` | `note` |
| `排序` | `sort_key` |

`initial` / `final` / `tone_cat` 要用仓库 `tools/ipa_parser.py` 解析 `读音` 得到。
**别手工算**，用 `.agents/skills/linguistics-zh/scripts/rhyme_check.py sql` 直接生成 INSERT，四个字段一次算好：

```bash
python3 .agents/skills/linguistics-zh/scripts/rhyme_check.py --db <siongdict.db> sql \
    --cand cand.tsv --group Press_gin6 --label 按壓 > publish/insert.sql
```

## 新增单条条目

```sql
INSERT INTO cognates
  (cognate_group, semantic_tag, semantic_label, chars, lang, ipa,
   note, sort_key, initial, final, tone_cat, source)
VALUES
  ('Hide_dzɔŋ2', 'Hide', '躲藏/捉迷藏', '藏', '天柱竹林', 'tsaŋ2',
   '【藏猫古】捉迷藏', '02_IAB-014', 'ts', 'aŋ', '2', 'manual');
--                                                                  ^^^^^^^^ 必须显式写出
```

新条目的 `(lang, ipa)` 若与现有 auto 行冲突，先删掉 auto 行，manual 才会生效：

```sql
DELETE FROM cognates WHERE source='auto' AND lang='天柱竹林' AND ipa='tsaŋ2';
```

命名约定（2026-10-08 统一，英文一律大驼峰）：

- `cognate_group` = `<义项>_<音类>`，如 `Press_gin6`、`Hide_dzɔŋ2`、`Segment_CutOpen_ʂak7`；
- `semantic_tag` = **义项**，即组名去掉末尾那段音类，如 `Press`、`Hide`、`Segment_CutOpen`。
  **一个义项下挂多个音类组是正确的结构**：`Press` 下就有 `ɣan`/`gien`/`gin`/`dzen` 四组，
  `Hide` 下 8 组，`Attach`/`Curse`/`Fuck` 各 4 组。判归方法见 `rhyme-verification.md`。
- `semantic_label` 是中文义类（如 `按压`、`躲藏/捉迷藏`）。

驼峰只作用于**纯 A–Z 字母**段；含音标或数字的段原样保留（`DJNbo2_bo2` 这类音类组不动），
多词复合义项按语义切词（`GETWETINTHERAIN_dʐai6` → `GetWetInTheRain_dʐai6`）。
`rhyme_check.py sql` 会从 `--group` 自动推出义项，也可用 `--tag` 显式指定。

> **组名后缀是音类标签，不必是组内成员的今读。** `Press_gin6`/`gin6`/`ɣan6`/`dzen6` 用的是中古音类名；
> `Curse_tʂʰak8`（成员今读 tsʰu1/tsʰo1/tsʰa6…）、`Segment_CutOpen_ʂak7`（成员 sa1/sa5/sa7…）
> 用的是该音类的代表读音。141 组里有 100 组属这种情形，是正常结构，别把它当成错名去「修」。
> 2026-10-08 清掉过一次真正的脏值：`Curse_tʂʰak8` 那 25 行上残留的 tag `CURSE_ʈʰa1`（它从不是组名）。

## 新建一个组

先按上面的模板插入至少一条带新 `cognate_group` 的 `manual` 条目，再重算组表（文末）。
**不需要**手工 `INSERT INTO cognate_groups`，重算会覆盖它。

## 改名一个组

直接改 `cognates.cognate_group` 即可，组表随后重算：

```sql
BEGIN;
UPDATE cognates SET cognate_group = 'NEW_NAME' WHERE cognate_group = 'OLD_NAME';
DELETE FROM cognate_groups;   -- 下一步重算
INSERT INTO cognate_groups (cognate_group, semantic_tag, semantic_label, member_count, dialect_count)
SELECT cognate_group, MAX(semantic_tag), MAX(semantic_label), COUNT(*), COUNT(DISTINCT lang)
FROM cognates GROUP BY cognate_group;
COMMIT;
```

> 组名是外部引用的契约（`homophone-stats.md` 的统计 SQL、导出 CSV、App 卡片都按它查），
> 改名后要同步更新依赖方。

## 合并两个组

```sql
BEGIN;
UPDATE cognates SET cognate_group = 'TARGET' WHERE cognate_group IN ('A', 'B');
DELETE FROM cognate_groups;
INSERT INTO cognate_groups (cognate_group, semantic_tag, semantic_label, member_count, dialect_count)
SELECT cognate_group, MAX(semantic_tag), MAX(semantic_label), COUNT(*), COUNT(DISTINCT lang)
FROM cognates GROUP BY cognate_group;
COMMIT;
```

合并后可能出现同组内重复 `(lang, ipa)`，值得先查：

```sql
SELECT lang, ipa, COUNT(*) c FROM cognates
WHERE cognate_group='TARGET' GROUP BY lang, ipa HAVING c > 1;
```

## 按条件删除条目

```sql
-- 删掉某组里调类明显不对的条目
DELETE FROM cognates WHERE cognate_group='GROUP' AND tone_cat NOT IN ('1','5');

-- 删掉某方言在某组的全部条目
DELETE FROM cognates WHERE cognate_group='GROUP' AND lang='沅陵七甲坪';
```

改完照例重算组表。

## 方言改名后要同步修引用

上游会改方言点简称（例：`桂林潜经` → `雁山潜经`）。库里的 `lang` 不会自动跟着变，
这些行的 `sort_key` 会因查不到而变空。发现空 `sort_key` 就该查：

```sql
SELECT cognate_group, lang, ipa, chars FROM cognates WHERE sort_key='';
SELECT DISTINCT lang FROM cognates
WHERE lang NOT IN (SELECT DISTINCT 語言 FROM langs);   -- 引用了不存在的点
```

确认新旧是同一点后，改名并重算 `sort_key`（用 `rhyme_check.py` 的 `lookup_sort_key`
或手动填 `langs.排序`）。

## 把误标为 auto 的人工记录救回来

```sql
-- 找出可疑行（算法组名永不带调值数字）
SELECT DISTINCT cognate_group FROM cognates
WHERE source='auto' AND cognate_group GLOB '*[0-9]';

-- 确认后改标为 manual
UPDATE cognates SET source='manual'
WHERE source='auto' AND cognate_group GLOB '*[0-9]';
```

这一步应在**任何重建之前**做。详见 `troubleshooting.md`。

## 重算组表（每次改完必做）

与 `cognate_pipeline.py` 的 `rebuild_groups()` 完全等价：

```sql
DELETE FROM cognate_groups;
INSERT INTO cognate_groups (cognate_group, semantic_tag, semantic_label, member_count, dialect_count)
SELECT cognate_group,
       MAX(semantic_tag)   AS semantic_tag,
       MAX(semantic_label) AS semantic_label,
       COUNT(*)            AS member_count,
       COUNT(DISTINCT lang) AS dialect_count
FROM cognates
GROUP BY cognate_group;
```

## 核对

```sql
SELECT source, COUNT(*) FROM cognates GROUP BY source;
SELECT COUNT(*) FROM cognates;          -- 与预期比对
SELECT COUNT(*) FROM cognate_groups;    -- 与预期比对
-- 组表统计是否与明细一致（应返回 0 行）
SELECT g.cognate_group FROM cognate_groups g
LEFT JOIN (SELECT cognate_group, COUNT(*) n, COUNT(DISTINCT lang) d
           FROM cognates GROUP BY cognate_group) x
  ON x.cognate_group = g.cognate_group
WHERE g.member_count <> x.n OR g.dialect_count <> x.d;
```

## 导出 CSV

```bash
sqlite3 -header -csv <cognates.db> "
SELECT cognate_group AS 词源组, semantic_label AS 义类, lang AS 方言,
       ipa AS 读音, initial AS 声母, final AS 韵母, tone_cat AS 调,
       chars AS 字, note AS 释义, sort_key AS 音典排序
FROM cognates
ORDER BY semantic_label, cognate_group, sort_key;
" > 同源词映射.csv
```

## 相关

- 判定读音属于哪个音类 → `linguistics-rhyme-classify`（`.agents/skills/linguistics-rhyme-classify/references/rhyme-verification.md`）
- 字段含义 → `.agents/skills/linguistics-zh/references/database-schema.md`
- 故障排查 → `.agents/skills/linguistics-zh/references/troubleshooting.md`
- 整库重建管线 → `linguistics-cognate-pipeline`
