---
name: linguistics-rhyme-classify
description: "通过同方言点内部同韵母比较，批量判定一批方言读音属于哪个同源音类组：解析文献/笔记候选（parse）、单点基准字比对（ask）、按多组基准字批量分类（classify）。不依赖本字/字组，只读分析不写库。触发词：判归音类、同源音类、同韵母比较、基准字分类、rhyme_check、notes.txt、cand.tsv、classify、ask、parse。"
---

# linguistics-rhyme-classify — 同韵母比较与同源音类归属判定

使用共享脚本 `.agents/skills/linguistics-zh/scripts/rhyme_check.py` 的 `ask`、`parse`、`classify` 子命令，**在同一方言点内部**将待判定读音的韵母与人工指定的基准字韵母比较，批量判归同源音类。

> **核心原则**：判归同源组一律以**同方言点内部同韵母比较**为准，本字／字组只作参考；声调与送气与否不参与判定。

## 技能边界

| 任务 | 使用技能 |
| --- | --- |
| 已知若干候选音类及其基准字，批量判一批读音归哪一类（`ask` / `parse` / `classify`） | **本技能** |
| 把某点某韵母的全部同音字按调类摊开取证（`finals`） | `linguistics-zh` |
| 判一个韵母属于中古十六摄哪一摄（归摄、合流、文白层） | `linguistics-which-rhyme-group` |
| 判一个声母属于中古三十六字母哪一声组 | `linguistics-which-consonant-group` |
| 将分类确认后的候选生成 `INSERT` 并安全写入 `cognates.db`（`sql`） | `linguistics-cognate-edit` |

## 核心命令

```bash
S=.agents/skills/linguistics-zh/scripts/rhyme_check.py
DB=app/src/main/assets/databases/siongdict.db

# 1. 单点查询：某方言点某读音是否与基准字同韵
python3 "$S" --db "$DB" ask --lang 慈利 --ipa tsʰən3 --refs 金,今
python3 "$S" --db "$DB" ask --lang 慈利 --ipa tsʰən3 --refs 吞

# 2. 解析文献/笔记 → 候选 TSV（自动归一调值上标与圈码调类）
python3 "$S" --db "$DB" parse --in notes.txt --out cand.tsv

# 3. 按多组基准字批量归类（无法区分的会标 AMBIGUOUS，交人工裁决）
python3 "$S" --db "$DB" classify --cand cand.tsv \
  --class ɣan=减,限,陷 --class gien=见,剑 --class gin=金,今 --class dzen=吞
```

## 详细参考

- 完整判据、反例、文献记音格式、`AMBIGUOUS` 处置与踩坑记录 → `references/rhyme-verification.md`
- 同韵母摊开取证（`finals`）与表结构 → `linguistics-zh`
- 确认后生成 `INSERT` 并入库 → `linguistics-cognate-edit`
