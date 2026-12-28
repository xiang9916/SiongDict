# 义项合并检查（merge check）

## 1. 取现存义项清单

```sql
-- cognate_groups 视角：每个义项挂了哪些音类组、多少成员
SELECT semantic_tag, semantic_label,
       COUNT(*) AS groups,
       SUM(member_count) AS members,
       COUNT(DISTINCT dialect_count) AS dialect_buckets
FROM cognate_groups
GROUP BY semantic_tag, semantic_label
ORDER BY semantic_tag;
```

```sql
-- cognates 视角：义项的实际注释样本（判断语义是否同一动作/状态）
SELECT semantic_tag, semantic_label, cognate_group, lang, ipa, chars, note
FROM cognates
WHERE semantic_tag = ?
ORDER BY cognate_group, lang;
```

```sql
-- 关键词粗筛（繁体/简体各查一遍；註釋在 siongdict.db，这里查 cognates.note 与组名）
SELECT DISTINCT cognate_group, semantic_tag, semantic_label
FROM cognates
WHERE note LIKE '%<关键词>%' OR semantic_label LIKE '%<关键词>%' OR semantic_tag LIKE '%<关键词>%';
```

跨库对注释粗筛时，先在 `siongdict.db` 找出「语义相近」的候选字音行，再回 `cognates.db` 看这些行已属哪个 `cognate_group`。

## 2. 判据

| 等级 | 判据 | 处理 |
| --- | --- | --- |
| **高度一致** | 同一动作或同一状态，只是词形、语序、词性细微差异（如 GetDamp / GoDamp；Whole 的「完整」与「確實」；Deceive 的「騙」与「哄」若注释同指骗人） | 给「建议合并」；写清合并后 `semantic_tag`、组名、影响组数/条数 |
| **相关但不同** | 同一场景的不同动作（如 GetDamp「沾湿」vs GoDamp「去沾湿」）、不同物体（如 Jar 罈子 vs Bottle 瓶子）、不同量词对象 | 不建议合并，可写「可参考」 |
| **无现成义项** | 清单里没有语义对得上的 `semantic_tag` | 写「无，建议保留独立」 |
| **旧义项需拆** | 现存义项内部语义已混杂（如 Whole 同时含「完整」「確實」） | 提示「可另案拆分」，不在本批处理 |

## 3. 合并建议的输出格式

```
**义项合并建议**：建议与 `GetDamp` 合并（现存 GetDamp_e3 12 条 / GetDamp_yn5 3 条）。
理由：本批 8 条注释均为「沾湿/弄湿」，与 GetDamp 的「沾到水」同指一个动作；合并后义项仍为 GetDamp，
新增音类组 `GetDamp_<音类>`，共 +<n> 组 / +<m> 条。
影响面：组名变化需同步 DB、ADR-0005 附录、DataLayerTest 断言与导出引用。
```

- 合并只给建议，**不得直接改库**；改名/合并须用户明确裁决。
- 合并涉及改名时，必须提醒「DB、ADR 附录、DataLayerTest 断言、导出引用一起改」，否则会出现 App 断言与库不一致。
- 不要为了减少义项数量而强行合并；判据核心是「注释语义是否同指」。

## 4. 快速判断口诀

1. 先看 `semantic_label`（繁体标签）是否同义；
2. 再看 `cognate_group` 前缀是否同义项不同音类（这属正常结构，不算重复）；
3. 最后看 `note` 实例：同指一个动作/状态 → 可并；只是场景相邻 → 不并；
4. 拿不准就写「需人工裁定」，不要猜。
