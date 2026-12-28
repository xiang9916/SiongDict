# 子功能：桥字验证与同源聚类

管线判定「两个读音是否同源」不靠读音相似度，而靠**桥字**：
如果两个方言点上，某一类声母、某一类韵母、某一类调类各自都有 ≥3 个**共同已知字**，
就认为两点的对应是**规则对应**，而不是偶然撞上。

实现在仓库 `tools/cognate_pipeline.py` 的 Step 2–Step 4（约 158–302 行），
本文件说清数据从哪来、怎么判、为什么这样判、调参代价在哪。

## 一、Step 2：桥字查找表（`build_lookup_tables`）

扫一遍 `siongdict.db` 的全部读音，为每个方言点建三张表：

```python
initial_chars[lang][initial]   = {已知字}
final_chars[lang][final]       = {已知字}
tone_chars[lang][tone_cat]     = {已知字}    # tone_cat 是 0–8 的调类数字
```

三条实现细节，决定了桥字计数的口径：

1. **字来自 `字組`，按空格拆成单字**。`字組` 是整组同音字（`一 益` 这类），
   不是一条读音一个字符；一个字可以同时出现在多个 `(lang, final)` 集合里。
2. **`□` 与 `〇` 被排除**（`SPECIAL_CHARS`）。它们是占位符，不是「已知字」，
   放进去会让桥字凭空凑数。
3. **只取 `parse_ipa(讀音)[0]`**：带 `/` 的多读变体只算第一个；解析失败的读音整条跳过。
   无韵母的读音（`parse_syllable` 返回空 `final`）仍会进表，键是空串。

表是**全库内存字典**：491 个点，每点按声母／韵母／调类取值分桶装 `set`，源数据 609,323 行读音。
本机一次跑完是可接受的，但它随读音条数线性增长，不是可以无限扩的设计。

## 二、Step 3：`check_bridge` 的三维门槛

```python
def check_bridge(d1, init1, final1, tone1, d2, init2, final2, tone2,
                 initial_chars, final_chars, tone_chars, min_bridge=MIN_BRIDGE) -> bool
```

对**声母、韵母、调类**三个维度各算一次 `len(集合1 & 集合2) >= min_bridge`，
**三个都要过**；任何一维不足 3 个共同字，整对判定失败。`MIN_BRIDGE = 3`。

空值有单独分支：某维两边都为空（如零声母 `""`）时要求**两边相等**才继续，
一边有一边无则直接 False，避免「空对空」被当成匹配。

**为什么是 3：** 1–2 个共同字不足以排除「两个字碰巧同音」；3 个共同字在两个方言点的
同一音类里同时出现，实际已是规则对应。这个数写在模块常量里，改它会同时改变全部候选池规模：
调小（1–2）会放出大量巧合配对，调大（5+）会把小方言点整片剔掉（小点本来就没那么多同音字）。

## 三、Step 4：`cluster_cognates` 的连通规则

```python
同点（lang 相同）                 → 同源（同一方言点内不需要桥字）
share_known_char(chars1, chars2)  → 同源（两条读音共用任一已知字，直接认亲）
否则 check_bridge(...)            → 按三维门槛判
```

然后跑**贪心极大团**，而不是连通分量：

```python
while remaining:
    seed = max(remaining, key=剩余集合内连接数)   # 连边最多的点起头
    clique = {seed}; candidates = {与 seed 相连的点}
    while candidates:
        best = max(candidates, key=与 clique 的连接数)
        if all(adj[best][y] for y in clique): clique.add(best)
        candidates.discard(best)
```

**为什么用团而不是连通分量**：桥字关系不是传递的。A~B、B~C 各自通过验证，不代表 A~C 通过；
连通分量会把 A、C 硬并进同一组，造成传递性过并。极大团保证**组内任意两点都过验证**。
代价是同一批条目可能被切成多个小团（这也是「一个义项挂多个音类组」的由来之一）。

聚类后 `len(cluster) < 2` 的团直接丢弃，单条构不成同源组。

## 四、组名生成

```python
base_id = f"{pascal_tag(tag)}_{cluster[0]['final']}"    # 团首条的韵母
gid = base_id if 首次出现 else f"{base_id}_{n}"          # 同 base 第 n 次出现追加 _n
```

所以 `final` 为空串时会生成 `XXXX_` 这种怪组名。这是已知瑕疵，靠人工整理修，
不要指望算法自己修好；发现异常组名先看该团首条读音的 IPA 是否能解析出韵母。

## 五、调参的代价与验证

- **改 `MIN_BRIDGE`**：全体候选池同时变，必须重跑全库并逐组复核，不能只看条数。
- **改 `SPECIAL_CHARS`**：影响所有点的桥字数，几乎肯定改变分组，别当成小修。
- **改聚类算法**（团 → 连通分量 → 别的）：这会改变组数、组名、App 里的卡片顺序，属结构性改动。

跑完的核对（与 `cognate-pipeline.md` 的验证段一致）：

```bash
sqlite3 -readonly <cognates.db> "SELECT COUNT(*) FROM cognate_groups;"
sqlite3 -readonly <cognates.db> "SELECT source, COUNT(*) FROM cognates GROUP BY source;"
# 组表与明细一致性（应返回 0 行）
sqlite3 -readonly <cognates.db> "SELECT g.cognate_group FROM cognate_groups g
  LEFT JOIN (SELECT cognate_group, COUNT(*) n FROM cognates GROUP BY cognate_group) x
  ON x.cognate_group=g.cognate_group WHERE g.member_count <> x.n;"
```

**判断「这组该不该在」永远回到注释语义**（ADR-0005）：桥字通过只是必要条件，
入组理由必须是该读音的 `註釋` 与组义项相符。同点同韵母里挤着几百个字，
桥字全过但语义无关的情况天天有（`SetUp_tun5` 里 `敦 ten1` 的注释是「敦促」）。

## 相关

- 管线整体流程 → `cognate-pipeline.md`
- 表结构 → `database-schema.md`
- IPA 怎么切分（桥字表的输入口径）→ `ipa-parsing.md`
- 人工整理分组 → `manual-editing.md`
