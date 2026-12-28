# 子功能：IPA 解析

仓库 `tools/ipa_parser.py`（纯标准库，唯一事实源）把 MCPDict 的一条读音切成 **声母 / 韵母 / 调类** 三段。它是桥字表、同源词 `initial/final/tone_cat` 三列、以及 `rhyme_check.py` 全部判定的输入口径：**改它等于改全库所有派生字段**。

```python
from ipa_parser import parse_ipa, get_tone_category
parse_ipa("tsʰən3")     # [("tsʰ", "ən", "3")]
parse_ipa("ɕin1?")      # [("ɕ",  "in", "1?")]    # ? 在数字后 → 进调段
parse_ipa("mo?7")       # [("m",  "o?", "7")]     # ? 在数字前 → 留在韵母里（坑，见第二节）
parse_ipa("tʂo")        # [("tʂ", "o", "")]       # 无调号
parse_ipa("")           # []
```

## 一、切分规则

1. **调号先切**：`TONE_RE = ([0-8])([a-z=?\-]*)$`，末尾一个 0–8 的数字，
   连同其后的修饰符（`a`/`b`/`?`/`=`/`-`）整体作为 `tone`。
   所以 `ɕin1?` 的调段是 `"1?"`、`tʰi7?` 是 `"7?"`；`get_tone_category` 只取首位数字。
   `?`（存疑标记）落在数字**前**时不会被切走：`mo?7` 的韵母是 `"o?"` 而不是 `"o"`。
   全库 46 行带 `?`，其中 44 行的 `?` 在调段、2 行（都是 `mo?7`）留在韵母里。
   后者会让「同韵母」比较把它与 `o` 判成不同韵母，属已知口径瑕疵，遇到时人工按 `o` 处理。
2. **声母表前缀匹配**：`INITIALS` 是**有序**正则表，**最长优先**
   （`dzʱ`/`tʂʰ`/`tɕʰ` 这类先于 `dz`/`tʂ`/`tɕ`），命中即切；
   没命中就整段当韵母、声母为空串（零声母）。
3. **剩下全是韵母**：不做音系归一，保留原样（鼻化 `ẽ`、成音节辅音、`ʅ` 等都原样留下）。
4. 只有调号、没有音节主体（`body` 为空）时，返回 `("", "", tone)`。

```python
INITIALS = [ ... ]                       # 8 组：ʱ 送气浊音、ʰ 送气、塞擦音、擦音、鼻音、流音、塞音、ȶ/ȡ
INITIAL_RE = re.compile(r"^(" + "|".join(INITIALS) + r")")
```

## 二、`parse_ipa` 的两个约定（很容易踩）

- **多读变体只取第一个**：`讀音` 里的 `/` 表示又读，`parse_ipa` 只 `split("/")[0]`。
  全库有 **589 行**带 `/`（如 `tsʰu5=/tɕy5`），意味着这些行的第二读**不会**进入桥字表与同源词判定。
- **解析失败返回空列表 `[]`**，不是抛异常、不是返回 `None`。调用方一律写
  `parsed = parse_ipa(x); if not parsed: continue`，**不要**直接下标 `parsed[0]`。

`get_tone_category(tone)`：取调段首位数字 `0–8`，取不到返回空串 `""`。
全库有 **1,956 行**读音没有调号（`tʂo`、`dʑʰiau`、`ȵi` 这类），它们的 `tone_cat` 是 `""`，
桥字表里 `tone_chars[lang][""]` 是一个真实存在的桶，别把它当成错误数据。

## 三、脏数据的实际形态（2026-11-24 实测）

| 形态 | 行数 | 例子 | 处理方式 |
|---|---|---|---|
| 带 `/` 又读 | 589 | `tsu3=/tɕy3`、`ɕin1=/ɕiaŋ1` | 只取第一读 |
| 尾部 `=` 残留 | 72（含在上项内） | `tsu3=` | `TRAILING_TONE_MARKS_RE = [-=]+$` 去掉 |
| 带 `?` 存疑标记 | 46 | `mo?7`、`ɕin1?`、`pa3?` | 保留；调类仍取首位数字 |
| 无调号 | 1,956 | `tʂo`、`tɛ`、`ȵi` | `tone_cat = ""` |
| 带 `-` | 0 | — | 规则仍保留，防上游以后出现 |
| 带空格（多音节） | 0 | — | 当前无；规则不专门处理，出现即视为异常 |
| 圈码 `①` | 0 | — | `rhyme_check.py` 的 `normalize_reading` 会预处理 |

## 四、两层归一：`ipa_parser` 与 `normalize_reading`

`ipa_parser` 保持**无状态、原样切分**。工作流侧的清洗放在 `scripts/rhyme_check.py`：

```python
normalize_reading(ipa)   # 圈码 ①→数字、去掉上标调值、去括号
```

顺序是 `normalize_reading(ipa)` → `parse_ipa(...)`。**别把清洗塞进 `ipa_parser.py`**：
它是仓库 `tools/` 的共享件，`cognate_pipeline.py` 也在用，改了会影响同源词库的 `initial/final/tone_cat`。

## 五、增补声母规则

新声母只在 `INITIALS` 里插，并**按长度降序放在相近音之前**（否则 `dz` 会先吃掉 `dzʱ`）。
插入后必须重跑两条基线，确认没有大面积回归：

```bash
python3 -c "
import sys; sys.path.insert(0,'tools')
from ipa_parser import parse_ipa
for s in ['tsʰən3','dzʱa2','tɕʰi1','ȶa5','ʔa1','ẽ3']:
    print(s, parse_ipa(s))
"
# 全库解析失败率（应为 0；非 0 说明新规则与前缀顺序冲突）
python3 - <<'PY'
import sqlite3, sys
sys.path.insert(0, 'tools')
from ipa_parser import parse_ipa
c = sqlite3.connect('file:app/src/main/assets/databases/siongdict.db?mode=ro', uri=True)
rows = c.execute("SELECT 讀音 FROM langs").fetchall()
bad = [r[0] for r in rows if not parse_ipa(r[0])]
print(f"failed {len(bad)}/{len(rows)}")
print(bad[:10])
PY
```

## 相关

- 桥字表怎么用它 → `linguistics-cognate-pipeline`（`.agents/skills/linguistics-cognate-pipeline/references/bridge-verification.md`）
- 批量同韵母判归音类 → `linguistics-rhyme-classify`（`.agents/skills/linguistics-rhyme-classify/references/rhyme-verification.md`）
- 表里 `initial/final/tone_cat` 三列含义 → `database-schema.md`
