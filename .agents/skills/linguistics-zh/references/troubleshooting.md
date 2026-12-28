# 子功能：故障排查

按「症状 → 判据 → 处置」写。每条都是本技能库真实踩过的坑，不是假设场景。

## 一、跑完管线，人工条目全没了

**症状**：`cognate_pipeline.py` 输出 `manual: 0`，或 `Found 0 manual entries`。

**根因**（按概率排序）：

1. **`--output` 指向了不存在的路径或空库。** `load_manual_entries()` 在文件缺失、
   或 `SELECT … FROM cognates` 抛任何异常时**静默返回空列表**，紧接着就 `os.remove()` 重建，不报错、不警告。
   **判据**：看一下 Step 0 那行 `Found N manual entries`；N 为 0 而你知道库里有 3,000 条，就是这里。
2. **目标库被换成 `user_version=2` 的双表版。** 双表版脚本不认 `cognates` 单表，
   会把它当空库重建。
   **判据**：`PRAGMA user_version`（正确是 `3`）；`SELECT name FROM sqlite_master` 里
   不该出现 `cognate_auto`/`cognate_manual`。
3. **人工记录被标成了 `auto`。** 不是「消失」，是重建时按算法产物删掉。
   **判据**：`SELECT DISTINCT cognate_group FROM cognates WHERE source='auto' AND cognate_group GLOB '*[0-9]'`
   （算法组名从不像 `Hide_dzɔŋ2` 这样带调值数字，命中即可疑）。

**处置**：从 `publish/cognates.db.bak-*` 恢复，先改 `source='manual'` 再重建
（`UPDATE cognates SET source='manual' WHERE …`，模板见 `manual-editing.md`）。
**下次跑之前**：`--output` 写绝对路径，并先 `ls -la` 确认文件存在、大小约 300 KB。

## 二、SQL 报 `no such column`

**症状**：`Parse error: no such column: 字组` / `: 语言` / `: char`。

**根因**：列名简繁混用 + 英文列名记错。

**判据与处置**：

| 写错的 | 正确的 | 位置 |
|---|---|---|
| `字组` `语言` `读音` `注释` | `字組` `語言` `讀音` `註釋` | `langs`（五列全繁体） |
| `char` | `chars` | `cognates`（英文列，复数） |

完整列名见 `database-schema.md`。**改文档时顺手跑一遍**，别只改一处：
```bash
grep -rn "字组\|语言\|读音\|注释\|cognates.char\b" references/ SKILL.md
```

## 三、技能目录里冒出 0 字节的 `.db`

**症状**：`scripts/` 或技能根目录下多一个 0 字节 `siongdict.db`／`cognates.db`，脚本报
`no such table: langs`。

**根因**：`sqlite3.connect(path)` 在**路径不存在时先创建一个空库**再报错。
本技能脚本的默认路径按「脚本位置向上推断」到 `app/src/main/assets/databases/`，
在技能目录里跑就会在附近新建空库。

**处置**：删掉空库；**所有命令显式传 `--db` / `--output` 绝对路径**；
只读查询用 `sqlite3 -readonly` 或 `file:…?mode=ro` URI。

## 四、备份找不到了

**症状**：需要回滚，`publish/*.db.bak-*` 没有，`/tmp` 里的也没了。

**根因**：备份放在 `/tmp`。macOS 开机清空 `/tmp`（2026-10-05 真实丢过一份 882 MB 的恢复备份）。

**处置**：**一律放仓库根的 `publish/`**（已 gitignore，不被开机清空，也不进 APK）。
```bash
cp -p cognates.db "publish/cognates.db.bak-$(date +%Y%m%d-%H%M%S)"
```

## 五、`databases/` 里堆了 `.db.bak-*`，还被打进 APK

**根因**：`.gitignore` 的 `*.db` **不匹配** `*.db.bak-20260101-120000` 这种后缀，
历史上真混进过 5 个 `cognates.db.bak-*`，而且 `assembleDebug` 会把整个 assets 目录打包，
App 根本不读它们。

**处置**：`app/src/main/assets/databases/` **只留两个 `.db`**；出包前
`ls -la app/src/main/assets/databases/` 自查一次。

## 六、组内 `sort_key` 全空

**症状**：某几组显示顺序乱，或 `SELECT … WHERE sort_key=''` 有大量命中。

**根因**：上游改了方言点简称（例：`桂林潜经` → `雁山潜经`），`cognates.lang` 还是旧名，
`lookup_sort_key()` 查不到 `langs.排序`。

**判据**：`SELECT DISTINCT lang FROM cognates WHERE lang NOT IN (SELECT DISTINCT 語言 FROM langs);`
（返回的点就是已不存在于源库的引用）。

**处置**：确认新旧是同一点后 `UPDATE cognates SET lang='新名' WHERE lang='旧名'` 并重算 `sort_key`；
点真的消失了才删条目。见 `manual-editing.md` 的「方言改名后要同步修引用」。

## 七、跨机器路径失效

**症状**：文档里的 `~/.agents/skills/linguistics-zh/…` 或 `~/.dsh/skills/…` 打不开；或脚本里的默认路径指向某台机器的家目录。

**根因**：技能早期分散在各机器用户目录下，路径不统一。现已全部迁入仓库 `.agents/skills/` 成为项目级技能。

**处置**：引用技能内文件统一使用相对仓库根路径（如 `.agents/skills/linguistics-zh/references/database-schema.md`）或相对本技能路径；`ipa_parser.py` 与 `cognate_pipeline.py` 直接使用仓库 `tools/` 下的原件。
`rhyme_check.py` 的 `load_ipa_parser` 会自动沿脚本所在目录与当前工作区向上查找 `tools/ipa_parser.py`，正常情况不需要额外参数。

## 八、App 里「搜同源」灰掉了

**症状**：装好 APK，检索正常，同源词搜不到任何东西。

**根因**：`cognates.db` 缺失或损坏。它是**可选库**：App 只记一条 warn、
「搜同源」停用，不会崩（`DatabaseFiles.copyCognateDatabase()`）。

**处置**：按 `linguistics-cognate-pipeline` 重建，放进 `app/src/main/assets/databases/`，重新出包。
注意 `.gitignore` 的 `*.db` 会让 `git add` 静默跳过它，**这个库只在本机存在**，不进版本控制。

## 九、跨机器安装报 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`

**根因**：debug keystore 每台机器各自生成（`~/.android/debug.keystore`），签名指纹不同。
与数据无关，但发版前容易误判成数据库问题。

**处置**：卸载旧版再装；出包前 `./gradlew :app:signingReport` 确认 `Store:` 指向预期的 keystore。

## 相关

- 表结构 → `database-schema.md`
- 管线各步与重建 → `linguistics-cognate-pipeline`（`.agents/skills/linguistics-cognate-pipeline/references/cognate-pipeline.md`）
- 人工改库模板 → `linguistics-cognate-edit`（`.agents/skills/linguistics-cognate-edit/references/manual-editing.md`）
