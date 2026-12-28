# 子功能：两个数据库的表结构与查询模式

本文件是**库结构的唯一事实源**。其他 reference 提到表／列名时以这里为准；
发现不一致，改这里，不要把副本到处复制。

两个库都在 `app/src/main/assets/databases/`，都**不入版本控制**（`.gitignore` 的 `*.db`），
都是 SQLite **FTS5**，App 端一律 `SQLiteDatabase.OPEN_READONLY` 打开，不会写使用者装置上的库。
资料规模随上游更新变化，下列数字是 2026-11-24 实测（`siongdict.db` 57,769,984 B／`cognates.db` 393,216 B）。

## 一、`siongdict.db`（字音库，必需）

`PRAGMA user_version = 3`。两张 **FTS5 虚表**：`langs`（读音）与 `info`（方言点元数据）。

### 1.1 `langs` —— 609,323 行读音

```sql
CREATE VIRTUAL TABLE langs USING fts5 (
  字組, 語言, 讀音, 註釋, 排序,
  columnsize=0,
  tokenize="unicode61 remove_diacritics 0 tokenchars '□－〈〉［］（）'"
);
```

| 列 | 含义 | 备注 |
|---|---|---|
| `字組` | 一组同音字，**空格分隔** | 如 `一 益`；多字组是常态，读单字时按空格拆开 |
| `語言` | 方言点简称 | 491 个点；与 `info.簡稱` 对应（历史列名，不是「语言」） |
| `讀音` | 音典 IPA | 尾码是调类数字，如 `i7`、`tsʰən3`；用仓库 `tools/ipa_parser.py` 切分 |
| `註釋` | 释义 | **67% 为空**（409,890／609,323 行无注释，仅 199,433 行有） |
| `排序` | 音典内部排序键 | 如 `00_I7A-001`；`cognates.sort_key` 就取它 |

去重口径：`DISTINCT 字組` = 124,577 组同音字（README 里「124,577 组同音字」就是这个数）。

**列名一律繁体。** 写 `字组`／`语言`／`读音`／`注释` 会直接报
`Parse error: no such column: 字组`，这是本技能库历史上出现最多的报错。

### 1.2 两种查询路径（选错会慢几百倍）

```sql
-- ① 查字：走 FTS 索引，快
SELECT 字組, 語言, 讀音, 註釋, 排序 FROM langs WHERE 字組 MATCH '藏' ORDER BY 排序;

-- ② 查释义子串：FTS 无能为力，只能 instr 全表扫
SELECT 字組, 語言, 讀音, 註釋 FROM langs
WHERE instr(註釋, '东西') > 0
ORDER BY 排序 LIMIT 2000;
```

**为什么不能 `註釋 MATCH`：** FTS5 的 `unicode61` 把连续汉字当成**一个 token**，
`註釋 MATCH '东西'` 只命中注释恰好被切出该 token 的行（实测 256 行），而子串实际有 916 行。
所以「搜释义」必须 `instr` 全表扫（ADR-0011）。注释里的 `~` 还要还原成该条字组的第一字：

```sql
-- App 端的 MEANING_MATCH（Lexicon.kt:54-56）
instr(註釋, ?) > 0
OR (instr(註釋, '~') > 0
    AND instr(REPLACE(註釋, '~', substr(字組, 1, instr(字組 || ' ', ' ') - 1)), ?) > 0)
```

多字组只有 92 行，「取第一字」属近似；这不影响子串语义，只影响 `~` 展开的精确度。

### 1.3 直接读 `langs_content`（精确值扫描）

FTS5 虚表背后是普通表 `langs_content(id, c0..c4)`，`c0..c4` 依次对应
`字組/語言/讀音/註釋/排序`，**原样存储、不切词**。按方言点整点扫描（同韵母统计、桥字表）
走它更快也更准，绕开了 tokenizer：

```sql
SELECT c0, c1, c2, c3, c4 FROM langs_content WHERE c1 = '慈利';
```

`id` 是行号，与虚表一致。改库不要动 `langs_content`／`langs_idx`／`langs_data`
（FTS5 内部结构），要改就通过虚表或重建。

### 1.4 `info` —— 491 行方言点元数据（34 列）

常用列：`簡稱`（与 `langs.語言` 同值）、`地點`、`音典分區`（三级路径）、`音典顏色`、`音典排序`、
`經緯度`（`經,緯` 逗号分隔）、`聲調`（该点调类串）、`字數`／`□數`／`音節數`、`方言島`、`歷史音`。

```sql
SELECT 簡稱, 音典分區, 音典顏色, 音典排序, 經緯度 FROM info;
SELECT 簡稱, 聲調 FROM info WHERE 簡稱 = '長沙';
```

App 的方言筛选树、聚类画像都从这里取（`Lexicon.dialectProfiles()`）。
`經緯度` 491/491 有效，解析失败的点会被显式跳过，不要假定一定有两段。

## 二、`cognates.db`（同源词库，可选）

`PRAGMA user_version = 3`（单表版；`user_version=2` 的双表版脚本会清空人工数据，别用）。
缺失时 App 只记一条 warn，「搜同源」停用，不崩。

```sql
CREATE TABLE cognates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cognate_group TEXT NOT NULL,   -- 组名 = <义项>_<音类>，如 Press_gin4
  semantic_tag  TEXT NOT NULL,   -- 义项，如 Press
  semantic_label TEXT,           -- 繁体中文标签，如 按壓
  chars TEXT,                    -- 字（可只取字组中的一个字）
  lang  TEXT,                    -- 方言点简称
  ipa   TEXT,                    -- 读音（已去掉尾部 -/= 记号）
  note  TEXT,                    -- 释义快照
  sort_key TEXT,                 -- langs.排序
  initial TEXT, final TEXT, tone_cat TEXT,  -- 由 ipa_parser 切分
  source TEXT NOT NULL DEFAULT 'auto',
  modified_at TEXT
);
CREATE TABLE cognate_groups (
  cognate_group TEXT PRIMARY KEY,
  semantic_tag TEXT, semantic_label TEXT,
  member_count INTEGER, dialect_count INTEGER
);
```

2026-11-24 实测：`cognates` 3,022 行、全部 `source='manual'`（0 条 auto）、225 组，
最大组 113 条；`cognate_groups` 225 行。

铁律（细节见 `manual-editing.md`）：

- **人工录入必须显式写 `source='manual'`**，默认值是 `'auto'`；写成 auto 的行下次重建会被删掉。
- 改完 `cognates` **必须重算 `cognate_groups`**。
- `cognate_groups` 只是缓存表；`DELETE` 后按 `GROUP BY cognate_group` 重算即可。
- **`cognates` 上没有任何索引**，`(lang, ipa)`、`cognate_group` 的查询都是全表扫描。
  3,000 行量级无感，但批量操作前要意识到它是线性扫。

## 三、App 端沿用的查询

| 场景 | 语句骨架 | 位置 |
|---|---|---|
| 搜字 | `SELECT … FROM langs WHERE 字組 MATCH ? ORDER BY 排序` | `data/Lexicon.kt` |
| 搜释义 | `instr(註釋, ?)` + `~` 还原，`LIMIT 2000` | `data/Lexicon.kt` |
| 方言画像 | `SELECT 簡稱, 音典分區, 音典顏色, 音典排序, 經緯度 FROM info` | `data/Lexicon.kt` |
| 某读音的同源组 | `SELECT cognate_group FROM cognates WHERE lang=? AND ipa=? AND chars=?` | `data/CognateBook.kt` |
| 同源词成员 | `SELECT lang, cognate_group, semantic_tag FROM cognates` | `data/CognateBook.kt` |
| 组内展示 | 按 `sort_key` 排；组间按 `cognate_group` 字母序（不分大小写） | `data/CognateBook.kt` |

## 四、容易踩的坑

1. **简繁列名**：`langs` 五列与 `info` 全部列名都是繁体。`cognates` 是英文列，但**字列叫 `chars` 不是 `char`**
   （写 `char` 报 `no such column: char`，历史上真发生过）。
2. **`sqlite3.connect()` 会先建 0 字节空库再报错**：默认路径按脚本位置向上推断，
   在技能目录里跑就会在 `scripts/` 下留个空 `.db`。显式传 `--db` `--output`，或先确认文件存在。
3. **`langs` 是虚表**：`DELETE`／`UPDATE` 会写 `langs_content`，破坏索引一致性。
   字音库只由 `build_db.py` 整库重建，手工改一律不要。
4. **`info` 也是 FTS5**：按 `簡稱` 精确查要 `WHERE 簡稱 = ?`（或直接读 `info_content.c1`），
   别用 `MATCH` 当等值。
5. **两库不联动**：`cognates` 里的 `lang`／`ipa` 是重建时的快照，上游改名后会对不上，
   用空 `sort_key` 和「引用了不存在的点」两条查询体检（见 `manual-editing.md`）。

## 相关

- 字段怎么填、怎么写 SQL 改库 → `manual-editing.md`
- 重建管线 → `cognate-pipeline.md`
- 报错与数据事故 → `troubleshooting.md`
