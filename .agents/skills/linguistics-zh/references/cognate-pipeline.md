# 子功能：同源词库重建管线

`scripts/cognate_pipeline.py` 是仓库 `tools/cognate_pipeline.py` 的**同版本快照**（2026-11-09 版，
595 行，纯标准库）。管线读 `siongdict.db`，**整库重建** `cognates.db`：
先 `os.remove()` 目标文件，只把 `source='manual'` 的行搬回来。

> **同版本约束**：`scripts/` 里的副本只用于本机工作流，仓库 `tools/` 才是唯一事实来源。
> 两边任何一边改了，先同步再跑，并用 `md5 -q` 对比确认：
> ```bash
> diff -q tools/cognate_pipeline.py scripts/cognate_pipeline.py   # 应无输出
> diff -q tools/ipa_parser.py        scripts/ipa_parser.py        # 应无输出
> ```
> 2026-11-24 实测两边一致：`cognate_pipeline.py` `fefef17b48d6f9108d19201875a76b60`、
> `ipa_parser.py` `46e340503d75ab049d30a9d0f28f7e41`。**md5 会随版本变，别把它当常量校验**，
> 只用来判断「这次有没有同步到」。

```bash
python3 scripts/cognate_pipeline.py --db <siongdict.db> --output <cognates.db>
```

`--db` 与 `--output` 默认按脚本位置向上推断（`SCRIPT_DIR/../app/src/main/assets/databases/`），
在本技能目录里跑会指向不存在的路径。**永远显式传**，否则 `sqlite3.connect()` 会先建 0 字节空库再报错。

## 一、六步流程（`build_cognates_db()`）

| 步骤 | 作用 | 关键实现 |
|---|---|---|
| **Step 0** | 备份人工条目 | `load_manual_entries()` 读出 `source='manual'` 七列，`ipa` 去掉尾部 `[-=]` 记号 |
| 删除旧库 | `os.remove(output)` | 此后任何一步失败，人工数据只能靠 Step 0 的内存副本 |
| **Step 1** | 语义分组 | `build_semantic_groups()`：按 `SEMANTIC_RULES` 正则匹配 `註釋`，为每条读音标一个 tag |
| **Step 2** | 桥字查找表 | `build_lookup_tables()`：每方言每 `initial/final/tone_cat` 值 → 已知字集合 |
| **Step 3** | 组内聚类 | `cluster_cognates()`：桥字验证 + 贪心极大团，丢弃成员 < 2 的团 |
| **Step 4** | 建表写入 | 建 `cognates`／`cognate_groups`，写 `source='auto'` 条目 |
| **Step 5** | 插回人工条目 | 先删同 `(lang, ipa)` 的 auto 行，再以 `source='manual'` 插入，`modified_at=datetime('now')` |
| **Step 5.5** | 临时修補：零陵 | `drop_unusable_zero_ling_entries()`，见第三节 |
| 收尾 | 重算组表 | `rebuild_groups()` → `PRAGMA user_version = 3` → 打印 total/auto/manual 与组数 |

**Step 5 的覆盖语义**：同 `lang+ipa` 上人工条目永远压过 auto 条目。这是「人工修订不被算法覆盖」
的唯一机制，所以人工录入必须显式 `source='manual'`（见 `manual-editing.md` 铁律 2）。

## 二、语义规则与停用清单

`SEMANTIC_RULES` 是 `(正则, tag)` 列表，只匹配 `註釋`：

```python
SEMANTIC_RULES = [
    (r"躲.*捉迷藏|捉迷藏.*躲|躲~~|躲~[:：]", "HIDE"),
    (r"捉迷藏", "HIDE"),
    (r"^躲~?$|^躲[,，]|藏.*躲|躲.*藏|隱藏|隐藏|藏匿", "HIDE"),
]
SUPPRESSED_SEMANTIC_TAGS = {"HIDE"}   # 键是全大写 tag，不是组名
```

**目前三条规则全是 `HIDE`，而 `HIDE` 在停用清单里**，所以重跑一遍的结果是：
**0 条 auto、只有 Step 5 搬回的 3,022 条 manual、225 组**。也就是说现行管线实质是
「人工条目重建器」；想恢复自动分组，把 tag 从集合里拿掉（即 `SUPPRESSED_SEMANTIC_TAGS = set()`）即可。

**为什么必须挡在管线里而不是只删数据库**：`build_cognates_db()` 每次都 `os.remove()` 整库重建，
只有 `source='manual'` 会被 Step 0 救回。单独 `DELETE` 掉 auto 行，下次重跑全部复活，
这正是 2026-10-05「删了 23 个 `Hide_*` 组又回来」的成因。

新增自动义类要**三处同时改**：

1. `SEMANTIC_RULES` 加 `(正则, "TAG")`（tag 全大写）；
2. `LABEL_MAP` 加 `"TAG": "繁体中文标签"`（前端 `semantic_label`）；
3. 复合词加 `TAG_SPLIT`（`CUTOPEN → CutOpen`、`DIVINEANSWER → DivineAnswer`、
   `DRINKINGHOT → DrinkingHot`、`GETWETINTHERAIN → GetWetInTheRain`、`LOOKFOR → LookFor`、
   `SHORTPERIODOFRAIN → ShortPeriodOfRain`），否则组名会是整串大写。

## 三、Step 5.5：零陵声调临时修補

`ZERO_LING_UNUSABLE_TONES = ("4", "5")`，`drop_unusable_zero_ling_entries()` 删除
`lang='零陵'` 且 `tone_cat ∈ {4,5}` 的**所有条目（含 manual）**，每次建库都跑。

背景：MCPDict 把零陵调类编成 1/2/3/4/5 连排（全库零陵读音只出现这五个调号），
而该点正确的调类系统应是 1/2/3/5/6，现行「4」「5」两调代表哪个调类不可信，
一律不留。上游修好后，改为按调 5/6 重新捞候选、逐条复核入组，然后**连同函数与调用点一起删**。
（仓库存量：该条件当前 0 行。）

## 四、组名与义项

- `cognate_group` = `<义项>_<音类>`，如 `Press_gin4`、`Hide_dzɔŋ2`、`Segment_CutOpen_ʂak7`；
  自动分组用 `f"{pascal_tag(tag)}_{cluster[0]['final']}"`（取团首条读音的韵母）；
- 同一 `base_id` 出现多次时追加 `_2`、`_3`（`group_counter`）；
- `semantic_tag` = 义项（`pascal_tag(tag)`），`semantic_label` = `LABEL_MAP` 的中文标签；
- **组名后缀不必等于组内某个成员的今读**：`Curse_tʂʰak8` 的成员今读是 tsʰu1/tsʰo1/tsʰa6…，
  用的是该音类的代表读音。141 组里 100 组如此，是正常结构，别当错名去修。

## 五、验证

```bash
sqlite3 -readonly <cognates.db> "PRAGMA user_version;"
sqlite3 -readonly <cognates.db> "SELECT source, COUNT(*) FROM cognates GROUP BY source;"
sqlite3 -readonly <cognates.db> "SELECT COUNT(*) FROM cognate_groups;"
# 组表与明细必须一致（应返回 0 行）
sqlite3 -readonly <cognates.db> "
SELECT g.cognate_group FROM cognate_groups g
LEFT JOIN (SELECT cognate_group, COUNT(*) n, COUNT(DISTINCT lang) d
           FROM cognates GROUP BY cognate_group) x ON x.cognate_group = g.cognate_group
WHERE g.member_count <> x.n OR g.dialect_count <> x.d;"
```

预期：`user_version=3`；manual 条数与重建前 Step 0 打印的「Found N manual entries」一致；
`cognate_groups` 与明细零差异。任何一条不符，先恢复备份再查 `troubleshooting.md`。

## 相关

- 表结构 → `database-schema.md`
- 桥字算法细节 → `bridge-verification.md`
- 人工增删改 → `manual-editing.md`
- IPA 切分 → `ipa-parsing.md`
