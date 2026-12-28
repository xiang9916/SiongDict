# 子功能：同音字与桥字统计

历史说明：本技能曾被描述为「`cognate-pipeline` + `homophone-stats` 的合并体」，
但 **`scripts/homophone_stats.py` 从来没有存在过**（2026-11-24 全盘核查：`~/.dsh`、`~/.agents`、
仓库、家目录都没有这份脚本，也没有第二条线索）。所以本文件**不提供 CLI**，
只给**已在真库上跑通的 SQL / Python 片段**，按需复制，改组名。

全部只读，**不要**在统计脚本里 `INSERT`/`UPDATE`。库路径：

```bash
CG=app/src/main/assets/databases/cognates.db
DB=app/src/main/assets/databases/siongdict.db
```

## 一、一个组的规模与调类分布

```sql
SELECT COUNT(*) AS 条数, COUNT(DISTINCT lang) AS 点数,
       COUNT(DISTINCT lang || '|' || ipa) AS 不同读音
FROM cognates WHERE cognate_group = 'Cold_laŋ4';

SELECT tone_cat AS 调类, COUNT(*) AS 条数
FROM cognates WHERE cognate_group = 'Cold_laŋ4'
GROUP BY tone_cat ORDER BY tone_cat;
```

实测 `Cold_laŋ4`：112 条／108 点；调类 1:9、3:76、4:15、5:7、6:3、7:2。
**调类分布是判组健康度的第一眼指标**：某调类只有 1–2 条，通常是误收或孤例，
值得回查那几条的 `註釋`。

## 二、成员明细（人工复核用）

```sql
SELECT lang AS 方言, ipa AS 读音, chars AS 字, note AS 注释, sort_key AS 音典排序
FROM cognates WHERE cognate_group = 'Cold_laŋ4'
ORDER BY sort_key;
```

按 `sort_key` 排与 App 组内显示顺序一致；换 `ORDER BY lang` 便于按点核对。
`note` 是重建时的快照，与 `langs.註釋` 可能已不同步，以库为准时回查源库：

```sql
SELECT 註釋 FROM langs WHERE 語言 = '<lang>' AND 讀音 = '<ipa>';
```

（`langs` 是虚表，等值比较走全表扫，单条查没问题，批量查请改读 `langs_content`。）

## 三、桥字：组内跨点共用的字

`字組` 是空格分隔的同音字组，用 `json_each` 展开后按「出现在多少个点」排序，
最前面的就是这组最硬的桥字：

```sql
WITH m AS (
  SELECT lang, chars FROM cognates WHERE cognate_group = 'Cold_laŋ4'
), ch AS (
  SELECT lang, je.value AS c
  FROM m, json_each('["' || replace(chars, ' ', '","') || '"]') je
)
SELECT c AS 字, COUNT(DISTINCT lang) AS 点数
FROM ch GROUP BY c
ORDER BY 点数 DESC, c
LIMIT 15;
```

实测 `Cold_laŋ4`：`冷` 108 点（全组满贯）、`朗` 26、`懶` 20、`攬` 10、`覽` 10、`纜` 9、
`暖` 7、`欖` 7。**首字占绝对多数是正常的**：同音字组里真正对应组义项的字往往只有一两个，
其余是同音字。桥字统计的价值在于看出「这组靠哪个字撑起来」，不是评判组好坏。

依赖 **JSON1 扩展**（SQLite 3.38+ 内建；本机 `sqlite3` 与 App 的 Android SQLite 都有）。
没有 JSON1 时改用 `LIKE '%' || c || '%'` 逐字扫，慢但等价。

## 四、缺组点：有该韵母读音却没入组的方言点

「缺失方言」不是一条 SQL 能定的，得先知道**该组对应哪个韵母**（组名后缀只是音类标签，
不必等于成员的今读，见 `cognate-pipeline.md`）。流程是：

1. 用 `rhyme_check.py finals` 在某几个点上确认该音类的韵母（或直接取组内成员的 `final` 众数）；
2. 把那个韵母填进下面的 `FINAL`，跑一遍，得到「有该韵母、但不在组里」的点；
3. **逐点人工判语义**：有韵母只是必要条件，注释是否对得上组义项，得人看。

```python
import sqlite3, sys
sys.path.insert(0, 'scripts')
from ipa_parser import parse_ipa

GROUP, FINAL = 'Cold_laŋ4', 'aŋ'
cg = sqlite3.connect('file:app/src/main/assets/databases/cognates.db?mode=ro', uri=True)
db = sqlite3.connect('file:app/src/main/assets/databases/siongdict.db?mode=ro', uri=True)

members = {r[0] for r in cg.execute("SELECT DISTINCT lang FROM cognates WHERE cognate_group=?", (GROUP,))}
have = {}
for lang, ipa in db.execute("SELECT c1, c2 FROM langs_content"):
    p = parse_ipa(ipa)
    if p and p[0][1] == FINAL:
        have[lang] = have.get(lang, 0) + 1

print("组成员", len(members), "|", FINAL, "读音的点", len(have))
for lang, n in sorted(((l, n) for l, n in have.items() if l not in members),
                      key=lambda kv: -kv[1])[:15]:
    print(f"  {lang}\t{n} 条读音")
```

实测 `GROUP='Cold_laŋ4', FINAL='aŋ'`：组成员 108，有 `aŋ` 读音的点 258，未入组的头几个是
新田鷄公嘴（141 条）、宜章下鄉（132）、江永回龍圩（130）、富川先鋒（125）。
**这是候选池，不是缺口清单**：`aŋ` 在 258 个点都有，绝大多数跟「冷」无关。

## 五、全库同音字组规模

```sql
-- 字数最多的同音字组（前 5）
SELECT 語言 AS 方言, 讀音 AS 读音, 字組,
       LENGTH(REPLACE(字組, ' ', '')) AS 字数
FROM langs ORDER BY 字数 DESC LIMIT 5;
```

实测最大的是 `漣源茅塘` 的 `ɿ5a`（295 字）。这类超大字组是「一个韵母塞进几百个字」的正常现象，
别当成数据错误。

## 六、改库后的组表一致性

```sql
SELECT g.cognate_group, g.member_count, g.dialect_count, x.n, x.d
FROM cognate_groups g
LEFT JOIN (SELECT cognate_group, COUNT(*) n, COUNT(DISTINCT lang) d
           FROM cognates GROUP BY cognate_group) x
  ON x.cognate_group = g.cognate_group
WHERE g.member_count <> x.n OR g.dialect_count <> x.d;   -- 应返回 0 行
```

## 相关

- 表结构与索引现状 → `database-schema.md`
- 判归音类（`finals` 子命令）→ `rhyme-verification.md`
- 组怎么来的 → `cognate-pipeline.md`、`bridge-verification.md`
