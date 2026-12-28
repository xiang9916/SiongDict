# 子功能：从 osfans/MCPDict 更新基础数据

把「拉上游 → 重建 → 出变更报告」固化在 `scripts/data_update.py` 里。
**一律走这套脚本流程**，手工做容易漏掉基线对比和「改名 vs 新增」的区分。

## 一条命令

```bash
cd <SiongDict 仓库根>
python3 <skill>/scripts/data_update.py --baseline-date <上次发布日>
```

| 参数 | 作用 |
|---|---|
| 无参数 | 拉取最新并重建 `siongdict.db` + `variants.json` |
| `--check` | **只出报告，不写任何文件**（随时可跑） |
| `--no-fetch` | 不联网，用现有检出重建 |
| `--baseline-date YYYY-MM-DD` | 指定对比基线（取该日之前的最后一个提交） |
| `--baseline-rev <sha>` | 同上，直接给修订号 |
| `--report out.json` | 把变更报告写成 JSON |

没有基线时脚本只报绝对量，**不会**把 480 个方言点全列成「新增」。

## 脚本做了什么

1. **检出**：没有就建，有就增量更新。
   用 `git clone --filter=blob:none --sparse --depth 1`，
   sparse 路径只有 `/tools/tables/output/` 与 `/tools/tables/data/正字.tsv`。
   > 为什么不直接 clone：上游快照约 600 MB（`tools/tables` 占 516 MB），
   > 全量克隆连历史要下 1.4 GB；blobless + sparse 只要 200 MB 出头，
   > 且元数据只有几百 KB，后续是增量 fetch。
2. **筛选对比**：筛选规则**从仓库的 `tools/build_db.py` 导入**（`matches_fq` /
   `matches_geo` / `get_division_rank`），不在这里重复写一份，只维护脚本那一处。
3. **识别改名**：`地点`（抹平分隔符后）+ `版本` 两个字段完全一致 → 判为改名，
   而不是一增一删。
   > 上游改过 `地点` 的写法（`湖南长沙` → `湖南/长沙`），
   > 所以比对时必须先抹平 `/` 和空白，否则 4 个改名会被误报成 4 增 4 删。
4. **重建**：依次跑 `tools/build_db.py`、`tools/build_variants.py`。
5. **出指标**：方言点 / langs 行数 / 同音字组 / 读音种类的前后对比。

## 重建可复现（重要验证手段）

同一份上游数据、同一个脚本，重建结果应当**逐字节一致**。发布前值得验一次：

```bash
md5 -q app/src/main/assets/databases/siongdict.db > /tmp/a
python3 <skill>/scripts/data_update.py --no-fetch
md5 -q app/src/main/assets/databases/siongdict.db > /tmp/b
diff /tmp/a /tmp/b && echo 可复现
```

更强的验法：用**上一次发布对应的上游修订**重跑一遍，看能否复现发布日志里的数字。
例：用 2026-08-17 的修订重建，得到「468 点 / 581,913 行」，与 CHANGELOG 的 V0.4.3
条目完全吻合，证明本次增量全部来自上游数据变化，而不是脚本或口径变化。

## 坑

- **两个 .db 都不在版本控制内**（`.gitignore` 里有 `*.db`）。
  脚本重建出的数据库只存在于本地，不会自动提交；复制数据给用户靠的是
  **升 `versionName`**：App 用 `isDatabaseOutdated()` 比对存下来的版本号，
  不一致才会重置并从 assets 重拷数据库。只改数据不升版本号 = 老用户拿不到新数据。
- **`*.db` 也不匹配 `*.db.bak-*`**，所以 `databases/` 下的备份文件会被 git 跟踪。
  备份放 `publish/`（仓库根的 `.gitignore` 里有它），否则容易误提交；
  **不要放 `/tmp`**，macOS 开机会清空 `/tmp`。
- 上游的方言点简称用**繁体**，而文献、笔记里常写**简体**
  （`安乡`/`安乡`、`澧县`/`澧县`、`桂林岭子底`/`雁山岭子底`）。
  解析人名地名时先做规范化再比对。
- 命中筛选但**缺 TSV** 的点会被 `build_db.py` 静默跳过，报告里会列出，务必看一眼。
- `variants.json` 常常**没有变化**（上游 `正字.tsv` 很少动）；变了才需要提交。
- `MCPDict-master/` 必须与仓库**同级**，否则 `build_db.py` 的默认路径找不到。

## 发布清单

1. `data_update.py --check --baseline-date <上次发布日>` 看差异
2. `data_update.py` 重建
3. 复现性检查（md5 或旧修订重跑）
4. 同步 `README.md` 的收录数字（**两份副本**：根目录与 `app/src/main/assets/`）
5. 在 `CHANGELOG.md` 写条目，**记下上游修订号**（两份副本同样要同步）
6. `app/build.gradle` 升 `versionCode` / `versionName`
7. 提交前 `md5 -q README.md app/src/main/assets/README.md` 确认副本一致

## 相关

- 同源词库的重建、人工编辑 → `manual-editing.md`、`cognate-pipeline.md`
- 数据库表结构与字段 → `database-schema.md`
