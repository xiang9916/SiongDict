---
name: linguistics-update-mcpdict2siongdict
description: "从 osfans/MCPDict 拉取最新上游字音数据、对比基线差异（识别新增/改名/删除方言点与缺 TSV 告警），并重建 SiongDict 的 siongdict.db 与 variants.json、校验可复现性及 cognates.db 兼容性。触发词：更新音典、拉取MCPDict、更新MCPDict、重建字音库、siongdict.db、data_update。"
---

# linguistics-update-mcpdict2siongdict — 从 MCPDict 更新 SiongDict 字音库

把「拉取 `osfans/MCPDict` 上游 → 对比基线差异 → 重建 `siongdict.db` 与 `variants.json` → 校验可复现性与 `cognates.db` 兼容性」固化为独立工作流。**一律走 `scripts/data_update.py`，不要手工拼凑步骤**，以免漏掉「改名 vs 新增」识别与基线对比。

## 前置约定

- `MCPDict-master/` 须与 `SiongDict/` **同级**（`tools/build_db.py` 的默认路径按此推断）。
- 两个 `.db` 均不在 git 版本控制内（`.gitignore` 有 `*.db`）；动手前务必先备份 `cognates.db` 到 `publish/`（已 gitignore，勿放 `/tmp` 或 `databases/`）。

## 核心命令

```bash
# 0) 动手前备份 cognates.db
cp -p app/src/main/assets/databases/cognates.db \
  "publish/cognates.db.bak-$(date +%Y%m%d-%H%M%S)"

# 1) 只看上游差异，不写文件
python3 $SKILLS/linguistics-update-mcpdict2siongdict/scripts/data_update.py \
  --check --baseline-date <上次发布日 YYYY-MM-DD>

# 2) 拉取最新并重建 siongdict.db + variants.json
python3 $SKILLS/linguistics-update-mcpdict2siongdict/scripts/data_update.py \
  --baseline-date <上次发布日 YYYY-MM-DD>

# 3) 可复现性校验（发布前验一次）
md5 -q app/src/main/assets/databases/siongdict.db
```

常用参数：
- `--check`：只出差异报告，不写任何文件
- `--no-fetch`：不联网，用现有检出重建
- `--baseline-date YYYY-MM-DD` / `--baseline-rev <sha>`：指定对比基线
- `--report out.json`：把变更报告写成 JSON

## 重建后必检

1. **方言点变动**：检查新增/改名/删除方言点及「缺 TSV」告警。
2. **`cognates.db` 兼容性**：只读检查 `cognates` 表中是否存在新 `siongdict.db` 查不到的 `lang` 或 `(lang, ipa)`。
3. **发布同步**：同步 `README.md` 与 `CHANGELOG.md`（根目录与 `app/src/main/assets/` 两份副本须逐字节一致），并 bump `app/build.gradle` 的 `versionCode` / `versionName`（否则老用户 App 不会触发重新拷贝数据库）。

## 参考

- `references/data-update.md`：完整原理（blobless + sparse 检出、改名识别、重建可复现性验证与常见坑）。
- 整库重建 `cognates.db` → `linguistics-cognate-pipeline`；人工写库与方言改名修引用 → `linguistics-cognate-edit`；批量判归音类 → `linguistics-rhyme-classify`；表结构与只读查询 → `linguistics-zh`。
