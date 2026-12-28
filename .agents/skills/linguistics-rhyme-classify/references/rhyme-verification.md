# 子功能：同韵母比较（判定同源音类归属）

用 `scripts/rhyme_check.py` 固化。**判归同源组一律以同韵母比较为准，本字／字组只作参考。**
这条规矩是被真实错误换来的，不是洁癖。

## 为什么不能看本字

同一个词，不同作者的字表可能写成不同的字（`□` / `揿` / `揞` / `捘` / `䁊`）；
同一个字在不同方言里也可能落到不同音类。字组只是记录者选的「本字」，
它跟音类归属**没有**一一对应关系。

真实反例：`{按压}` 有四组同源词，都表示「按、压」，本字都写作「揿」或「捘」：

| 组 | 基准字 | 该组的韵母类 |
|---|---|---|
| `Press_ɣan6` | 减 / 限 / 陷 | 咸山摄二等，今读 `i / e / ẽ` |
| `Press_gien6` | 见 / 剑 | 咸山摄三四等，今读 `ian / iᴇn / iŋ / ie / iɛ / ei` |
| `Press_gin6` | 金 / 今 | 深臻摄，今读 `in / iŋ / iən / ən` |
| `Press_dzen6` | 吞 | 臻摄一等，今读 `ən / ɤ / ẽ / ə̃ / iã / uən / iẽ` |

只查本字，这四组必然混成一锅。

## 唯一可靠的判据

**在同一个方言点内部**，把待判定读音的韵母，与该音类基准字的韵母比较：

```
候选韵母 ∈ {该点基准字的韵母}  →  该组
```

两条配套规则：

- **声调不参与判定**：同一音类内部调类常常已经分化
  （`Press_gien6` 里有 5 声、6 声、3 声并存）。
- **送气与否不参与判定**：组名里的 `dzen`/`gien`/`gin` 指的是中古音类，
  不是今读的送气特征（`阳朔忠南 kin6` 不送气，照样属于 `gin` 组）。

## 命令

```bash
S=.agents/skills/linguistics-zh/scripts/rhyme_check.py
DB=app/src/main/assets/databases/siongdict.db

# 单点查询：某读音是否与基准字同韵
python3 $S --db $DB ask --lang 慈利 --ipa tsʰən3 --refs 金,今     # → ✘ 不同韵
python3 $S --db $DB ask --lang 慈利 --ipa tsʰən3 --refs 吞       # → ✔ 同韵

# 解析文献/笔记 → 候选（自动处理「调值上标 + 调类圈码」）
python3 $S --db $DB parse --in notes.txt --out cand.tsv

# 按基准字分音类
python3 $S --db $DB classify --cand cand.tsv \
    --class ɣan=减,限,陷 --class gien=见,剑 --class gin=金,今 --class dzen=吞

# 生成可直接执行的 INSERT（source='manual' 已写死）
python3 $S --db $DB sql --cand cand.tsv --group Press_gin6 --label 按压
```

### `finals`：把一个韵母在该点的全部同音字摊开

判归之前先取证：**这个点的这个韵母，究竟压着多少条读音、多少个字、怎么分调类**。
`finals` 子命令就是这一步（2026-11-24 新增；`linguistics-which-rhyme-group` 也直接用它）：

```bash
python3 $S --db $DB finals --lang 慈利 --ipa tsʰən3          # 只给韵母也行：--ipa ən
python3 $S --db $DB finals --lang 慈利 --ipa tsʰən3 --limit 6 --min-chars 8
```

输出（实测）：

```
点：慈利　读音：tsʰən3　韵母：ən
同韵母：76 条读音，有效字 218 个
调类	字数	例字
1	74	爭 尊 掙 樽 睜 罾
2	82	丞 乘 呈 城 塵 忱
3	39	亘 埂 梗 粳 耿 冷
5	23	什 仍 妊 扔 認 任
```

读法：

- **「韵母」是精确匹配**（NFD 归一后比较），`ən` 不会把 `iən`／`uən` 算进来。
  慈利 `LIKE '%ən%'` 有 107 行，严格同韵母只有 76 条，差的就是这两类介音韵。
- **「有效字」已剔除 `□`／`〇`、非汉字与重复字**；`字組` 按空格拆开统计。
- **调类桶按 `get_tone_category` 分**（`0–8`，`?` 存疑标记不另立桶）；某桶字数太少时，
  先怀疑是不是同音字组本身稀疏，而不是判归错了。
- 有效字少于 `--min-chars`（默认 8）会打印稀疏警告：这种点的取证不可靠，
  判归要更依赖人工与文献。
- 该点根本没有这个韵母时返回 0 条（例：`長沙 au` 是 0 条，该点的双元音记作 `ɐɔ`（au 类，
  100 条）与 `ɐɛ`（ai 类，75 条）），**0 不是脚本坏了**，是那个韵母不存在。

`parse` 能认这两种混排写法，并把 `kʰuei²⁴⑦` 归一成 `kʰuei7`：

```
[东源土话] □ tɕian⁵¹⑤{按}[道县寿雁] □ tɕiᴇn⁵¹⑥{压}
永兴悦来tʃʰian˥˧3 按
```

## 坑

1. **必须同一方言点内比较。** 跨方言点比韵母毫无意义：
   `ẽ` 在甲点是 `金` 的韵，在乙点可能是 `吞` 的韵。
2. **基准字可能缺字。** 某点字表里没有「减/限/陷」时，测试会返回「无此字」。
   此时找**同韵替代字**再判：
   - `双牌理家坪` 无「减/限/陷」→ 用同属山摄二等、且与「揿」同音的「苋」（`xẽ6`）；
   - `东源土话` 无「见/剑」→ 用同韵的「欠」（`tɕʰian5`）。
3. **方言内部韵类合并 → 测试无法区分。** 脚本会把这些标成 `AMBIGUOUS`，
   **这就是要交人工的地方**，由维护者拍板：
   - `冷水江锡矿山`、`绥宁梅坪`：该点「金」与「吞」同韵 → `gin`/`dzen` 两可；
   - `湘乡`：该点「减」与「吞」同韵 → `ɣan`/`dzen` 两可；
   - `双牌理家坪`：该点缺 `ɣan` 基准字，韵母又等于「今」→ 测试判 `gin`，
     但人工核定属 `ɣan`。
4. **候选必须先在字音库里对得上。** `parse` 会报「查无此读音」；
   对不上的**宁可不加**，入库一律以库内同韵证据为准。
5. **写完必须重算 `cognate_groups`**，且 `source='manual'` 必须显式写出
   （见 `manual-editing.md`，省略即下次重建被删）。

## 已固化的实例

- 2026-10 新增 `{凹陷}` `{颠簸}` `{踩}` `{按压}` 共 7 组 77 条，
  全部按上述流程逐点校验；其中 `Press_*` 四组的归属就是靠同韵测试 + 人工复核定的。
- 参考资料里 13 处「字音库里没有对应条目」的一律未加。
- 库外候选按音类分层（A 类同音类、B 类韵母为开尾或声母不符），
  **B 类不自行决定**，列给人工。

## 相关

- 单条/整组的人工增删改与入库 → `linguistics-cognate-edit`（`.agents/skills/linguistics-cognate-edit/references/manual-editing.md`）
- 桥字验证（另一条独立判据） → `linguistics-cognate-pipeline`（`.agents/skills/linguistics-cognate-pipeline/references/bridge-verification.md`）
- 字段含义与 `finals` 取证 → `.agents/skills/linguistics-zh/references/database-schema.md`
