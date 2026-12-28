#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 osfans/MCPDict 更新湘典基础数据（siongdict.db / variants.json）。

把「拉数据 → 重建 → 出变更报告」固化成一条命令，并记录上游修订号。

════════════════════════════════════════════════════════════════════
为什么不用普通 clone
════════════════════════════════════════════════════════════════════
MCPDict 仓库快照约 600 MB（其中 tools/tables 就占 516 MB），全量克隆要下 1.4 GB。
湘典只用到其中两个路径：

    tools/tables/output/            # 3191 个方言点 TSV + _詳情.json
    tools/tables/data/正字.tsv      # 异体字表（约 68 KB）

所以用 **blobless + sparse** 浅克隆：只下这两个路径的 blob，通常 200 MB 出头，
元数据（commit/tree）只有几百 KB。后续更新走 `git fetch --depth 1`，是增量的。

════════════════════════════════════════════════════════════════════
用法
════════════════════════════════════════════════════════════════════
    # 首次：克隆并重建（克隆到 <repo 的上级目录>/MCPDict-master）
    python3 data_update.py

    # 日常更新
    python3 data_update.py

    # 只看差异、不重建（安全，可随时跑）
    python3 data_update.py --check

    # 首次克隆时指定对比基线（发布过的那一版），用于出「相对上次发布」的变更报告
    python3 data_update.py --baseline-date 2026-08-17

    # 只重建（已有 checkout，不联网）
    python3 data_update.py --no-fetch

════════════════════════════════════════════════════════════════════
变更报告怎么读
════════════════════════════════════════════════════════════════════
按 build_db.py 的筛选规则，比较新旧 `_詳情.json`：

  * **新增** —— 上游真正新收的方言点
  * **移出** —— 上游删掉或改名，成对出现的改名会自动识别为「改名」而非一增一删
    （判据：地點 与 版本 两个字段完全相同，只有简称变了）
  * **未入库** —— 命中筛选但对应 TSV 缺失，会被 build_db.py 跳过，务必留意

纯标准库（Python 3.6+）；筛选规则从 build_db.py 导入，避免两处维护。
"""

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request

UPSTREAM = "https://github.com/osfans/MCPDict.git"
API = "https://api.github.com/repos/osfans/MCPDict"
RAW = "https://raw.githubusercontent.com/osfans/MCPDict/%s/tools/tables/output/_詳情.json"
SPARSE_PATHS = ("/tools/tables/output/", "/tools/tables/data/正字.tsv")
DEFAULT_DIRNAME = "MCPDict-master"          # 与 build_db.py 的默认路径保持一致


# ─────────────────────────── 基础工具 ───────────────────────────


def run(cmd, cwd=None, check=True, quiet=False):
    if not quiet:
        print("  $ " + " ".join(cmd), file=sys.stderr)
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    if check and p.returncode != 0:
        sys.exit("命令失败：%s\n%s%s" % (" ".join(cmd), p.stdout, p.stderr))
    return p


def find_repo_root(start=None):
    """向上找含 tools/build_db.py 的目录。"""
    path = os.path.abspath(start or os.getcwd())
    while True:
        if os.path.exists(os.path.join(path, "tools", "build_db.py")):
            return path
        parent = os.path.dirname(path)
        if parent == path:
            return None
        path = parent


def load_build_db(repo):
    """载入 build_db.py 以复用其筛选规则（单一事实来源）。"""
    import importlib.util
    spec = importlib.util.spec_from_file_location(
        "build_db", os.path.join(repo, "tools", "build_db.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def http_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "siongdict-data-update"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def rev_at_date(date):
    """取某日期（含）之前的最后一个 master 提交。"""
    data = http_json("%s/commits?until=%sT23:59:59Z&per_page=1" % (API, date))
    return data[0]["sha"] if data else None


# ─────────────────────────── 检出管理 ───────────────────────────


def ensure_checkout(mcpdict_dir, fetch=True):
    """确保存在 blobless+sparse 检出；返回 (旧修订, 新修订)。"""
    if not os.path.isdir(os.path.join(mcpdict_dir, ".git")):
        if os.path.exists(mcpdict_dir):
            sys.exit("%s 已存在但不是 git 检出，请先移开。" % mcpdict_dir)
        print("→ 首次克隆（blobless + sparse，只取 tools/tables）", file=sys.stderr)
        parent = os.path.dirname(os.path.abspath(mcpdict_dir))
        tmp = mcpdict_dir + ".partial"
        run(["git", "clone", "--filter=blob:none", "--sparse", "--depth", "1",
             UPSTREAM, tmp], cwd=parent, quiet=True)
        os.rename(tmp, mcpdict_dir)
        run(["git", "sparse-checkout", "set", "--no-cone"] + list(SPARSE_PATHS),
            cwd=mcpdict_dir, quiet=True)
        return None, head(mcpdict_dir)

    old = head(mcpdict_dir)
    if fetch:
        print("→ 更新检出（增量 fetch）", file=sys.stderr)
        run(["git", "fetch", "--depth", "1", "origin", "master"],
            cwd=mcpdict_dir, quiet=True)
        run(["git", "reset", "--hard", "FETCH_HEAD"], cwd=mcpdict_dir, quiet=True)
        run(["git", "sparse-checkout", "reapply"], cwd=mcpdict_dir, check=False, quiet=True)
    return old, head(mcpdict_dir)


def head(d):
    return run(["git", "rev-parse", "HEAD"], cwd=d, quiet=True).stdout.strip()


def tables_dir(mcpdict_dir):
    return os.path.join(mcpdict_dir, "tools", "tables")


def metadata_at(mcpdict_dir, rev):
    """取某修订的 _詳情.json。优先用本地对象库，否则回退到 raw。"""
    if rev and os.path.isdir(os.path.join(mcpdict_dir, ".git")):
        p = run(["git", "show", "%s:tools/tables/output/_詳情.json" % rev],
                cwd=mcpdict_dir, check=False, quiet=True)
        if p.returncode == 0 and p.stdout.strip():
            try:
                return json.loads(p.stdout)
            except ValueError:
                pass
    if rev:
        try:
            req = urllib.request.Request(RAW % rev,
                                         headers={"User-Agent": "siongdict-data-update"})
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.loads(r.read().decode("U8"))
        except (urllib.error.URLError, OSError, ValueError) as e:
            print("  ⚠ 取不到基线 _詳情.json（%s），将跳过方言点差异对比" % e,
                  file=sys.stderr)
    return None


# ─────────────────────────── 差异分析 ───────────────────────────


def selected(metadata, bd):
    """按 build_db.py 的规则挑出属于湘典的方言点。"""
    if not metadata:
        return {}
    return {k: v for k, v in metadata.items()
            if bd.matches_fq(v) or bd.matches_geo(v)}


def _norm_place(s):
    """地點 的写法上游改过（`湖南長沙` → `湖南/長沙`），比对前先抹平分隔符。"""
    return re.sub(r"[/\s　]+", "", str(s or ""))


def diff_dialects(old_md, new_md, bd):
    """对比方言点集合，识别新增 / 移出 / 改名。"""
    o, n = selected(old_md, bd), selected(new_md, bd)
    added = sorted(set(n) - set(o))
    removed = sorted(set(o) - set(n))

    renames, real_added = [], list(added)
    for old_name in removed:
        om = o[old_name]
        for new_name in list(real_added):
            nm = n[new_name]
            # 判据：地點（抹平分隔符后）与 版本 完全一致 → 同一个点改了简称
            if (_norm_place(om.get("地點")) == _norm_place(nm.get("地點"))
                    and str(om.get("版本", "")) == str(nm.get("版本", ""))):
                renames.append((old_name, new_name))
                real_added.remove(new_name)
                break
    real_removed = [x for x in removed
                    if x not in {r[0] for r in renames}]
    return o, n, real_added, real_removed, renames


def division_breakdown(dialects, bd):
    out = {}
    for meta in dialects.values():
        r = bd.get_division_rank(meta)
        if r == bd.XIANGAN_OTHER_RANK:
            name = "湘贛（其他）"
        elif r < len(bd.DIVISION_ORDER):
            name = bd.DIVISION_ORDER[r]
        else:
            name = "其他"
        out[name] = out.get(name, 0) + 1
    return out


def province_breakdown(dialects):
    out = {}
    for meta in dialects.values():
        p = (meta.get("省", "") or "（未標）").strip("*")
        out[p] = out.get(p, 0) + 1
    return out


def build_report(mcpdict_dir, repo, old_rev, new_rev, bd, baseline_json=None):
    tables = tables_dir(mcpdict_dir)
    new_md = baseline_json if baseline_json else json.load(
        open(os.path.join(tables, "output", "_詳情.json"), encoding="U8"))
    old_md = metadata_at(mcpdict_dir, old_rev) if old_rev else None

    o, n, added, removed, renames = diff_dialects(old_md, new_md, bd)
    report = {
        "upstream_rev": new_rev,
        "previous_rev": old_rev,
        "has_baseline": old_md is not None,
        "total_dialects": {"old": len(old_md) if old_md else None,
                           "new": len(new_md)},
        "added": added, "removed": removed,
        "renames": [{"from": a, "to": b} for a, b in renames],
        "added_detail": [{"簡稱": k, "音典分區": n[k].get("音典分區", ""),
                          "地點": n[k].get("地點", ""),
                          "省": (n[k].get("省", "") or "").strip("*")} for k in added],
    }
    if old_md is None:
        # 没有基线就只能报绝对量；增删对比无意义，不要伪装成「全部新增」
        report.update({"selected": {"old": None, "new": len(n)},
                       "added": [], "removed": [], "renames": [],
                       "added_detail": []})
        return report, {}, n
    report["selected"] = {"old": len(o), "new": len(n)}
    report["division"] = {"old": division_breakdown(o, bd),
                          "new": division_breakdown(n, bd)}
    report["province"] = {"old": province_breakdown(o), "new": province_breakdown(n)}
    common = set(o) & set(n)
    report["sort_key_changed"] = sorted(
        k for k in common
        if str(o[k].get("音典排序", "")) != str(n[k].get("音典排序", "")))
    report["missing_tsv"] = sorted(
        k for k in n if not os.path.exists(
            os.path.join(tables, "output", k + ".tsv")))
    return report, o, n


def print_report(rep, repo, db_stats=None, old_stats=None):
    def line(s=""):
        print(s)
    line("═" * 72)
    line("上游修订：%s" % (rep["upstream_rev"] or "?"))
    if rep["previous_rev"]:
        line("对比基线：%s" % rep["previous_rev"])
    else:
        line("对比基线：无（首次克隆，仅能报绝对量）")
    line("═" * 72)
    if rep.get("selected") and rep["selected"].get("old") is not None:
        line("入选方言点：%s → %s  (Δ%+d)"
             % (rep["selected"]["old"], rep["selected"]["new"],
                rep["selected"]["new"] - rep["selected"]["old"]))
    else:
        line("入选方言点：%s（无基线，不报增删）" % rep["selected"]["new"])
    line("上游方言点总数：%s" % rep["total_dialects"]["new"])
    if rep["added"] or rep["removed"] or rep["renames"]:
        line("")
        line("新增 %d 个：" % len(rep["added"]))
        for a in rep["added_detail"]:
            line("   + %-14s %-22s %s" % (a["簡稱"], a["音典分區"], a["地點"]))
        if rep["renames"]:
            line("改名 %d 个（地點与版本一致）：" % len(rep["renames"]))
            for r in rep["renames"]:
                line("   ~ %s → %s" % (r["from"], r["to"]))
        if rep["removed"]:
            line("移出 %d 个：" % len(rep["removed"]))
            for r in rep["removed"]:
                line("   - %s" % r)
    if rep.get("sort_key_changed"):
        line("")
        line("「音典排序」有变动 %d 处（App 内方言顺序会跟着变）"
             % len(rep["sort_key_changed"]))
    if rep.get("province"):
        line("")
        line("%-8s %8s %8s %6s" % ("省份", "基线", "当前", "Δ"))
        for p in sorted(set(rep["province"]["old"]) | set(rep["province"]["new"]),
                        key=lambda x: -(rep["province"]["new"].get(x, 0)
                                        + rep["province"]["old"].get(x, 0))):
            a = rep["province"]["old"].get(p, 0)
            b = rep["province"]["new"].get(p, 0)
            line("%-8s %8d %8d %+6d" % (p, a, b, b - a))
    if rep.get("missing_tsv"):
        line("")
        line("⚠ 命中筛选但缺 TSV（会被 build_db.py 跳过）：%s"
             % "、".join(rep["renamed_missing_tsv"][:10]))
    if db_stats:
        line("")
        line("─" * 72)
        line("%-16s %12s %12s %9s" % ("重建后指标", "上次", "本次", "Δ"))
        for k, v in db_stats.items():
            a = old_stats.get(k) if old_stats else None
            if a is None:
                line("%-16s %12s %12d" % (k, "—", v))
            else:
                line("%-16s %12d %12d %+9d" % (k, a, v, v - a))
        line("─" * 72)


# ─────────────────────────── 重建 ───────────────────────────


def query_stats(db_path, bd):
    """从建成/原有的库里取发布文档要用的几个数字。"""
    import sqlite3
    if not os.path.exists(db_path):
        return None
    c = sqlite3.connect("file:%s?mode=ro" % db_path, uri=True)
    q = lambda s: c.execute(s).fetchone()[0]
    stats = {
        "方言點": q("SELECT COUNT(*) FROM info"),
        "langs行數": q("SELECT COUNT(*) FROM langs"),
        "同音字組": q("SELECT COUNT(DISTINCT 字組) FROM langs"),
        "讀音種類": q("SELECT COUNT(DISTINCT 讀音) FROM langs"),
    }
    c.close()
    return stats


def rebuild(repo, mcpdict_dir):
    tables = tables_dir(mcpdict_dir)
    db_path = os.path.join(repo, "app", "src", "main", "assets", "databases",
                           "siongdict.db")
    variants = os.path.join(repo, "app", "src", "main", "assets", "variants.json")

    before_db = "/tmp/siongdict-prev.db"
    if os.path.exists(db_path):
        import shutil
        shutil.copy2(db_path, before_db)

    print("\n→ 重建 siongdict.db", file=sys.stderr)
    run([sys.executable, os.path.join(repo, "tools", "build_db.py"),
         "--mcpdict-dir", tables, "--output", db_path], cwd=repo, quiet=True)

    print("→ 重建 variants.json", file=sys.stderr)
    p = run([sys.executable, os.path.join(repo, "tools", "build_variants.py")],
            cwd=repo, check=False, quiet=True)
    if p.returncode != 0:
        print("  ⚠ build_variants.py 失败：%s" % p.stderr.strip()[-300:], file=sys.stderr)

    bd = load_build_db(repo)
    return db_path, variants, query_stats(db_path, bd), query_stats(before_db, bd)


# ─────────────────────────── 主流程 ───────────────────────────


def main():
    ap = argparse.ArgumentParser(
        description="从 osfans/MCPDict 更新湘典基础数据",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__.split("用法")[-1])
    ap.add_argument("--workspace", default=None, help="SiongDict 仓库根目录")
    ap.add_argument("--mcpdict-dir", default=None,
                    help="MCPDict 检出路径（默认 <仓库上级>/MCPDict-master）")
    ap.add_argument("--baseline-rev", default=None, help="对比基线修订号")
    ap.add_argument("--baseline-date", default=None,
                    help="对比基线日期 YYYY-MM-DD（取该日之前的最后一个提交）")
    ap.add_argument("--check", action="store_true", help="只出报告，不重建")
    ap.add_argument("--no-fetch", action="store_true", help="不联网，用现有检出重建")
    ap.add_argument("--report", default=None, help="把变更报告写成 JSON")
    args = ap.parse_args()

    repo = os.path.abspath(args.workspace) if args.workspace else find_repo_root()
    if not repo:
        sys.exit("找不到 SiongDict 仓库（需含 tools/build_db.py）；用 --workspace 指定")
    bd = load_build_db(repo)
    mcpdict_dir = args.mcpdict_dir or os.path.join(
        os.path.dirname(repo), DEFAULT_DIRNAME)

    old_rev, new_rev = ensure_checkout(mcpdict_dir, fetch=not args.no_fetch)
    # 显式指定的基线优先于「检出里上一次的 HEAD」
    if args.baseline_rev:
        old_rev = args.baseline_rev
    elif args.baseline_date:
        old_rev = rev_at_date(args.baseline_date)
        print("→ 基线按日期解析为 %s" % old_rev, file=sys.stderr)
    if old_rev == new_rev:
        print("→ 检出已是最新（%s）；若要比对历史基线，请加 --baseline-date/--baseline-rev"
              % (new_rev or "?")[:8], file=sys.stderr)
        old_rev = None

    rep, o, n = build_report(mcpdict_dir, repo, old_rev, new_rev, bd)
    stats = before = None
    if not args.check:
        # 重建前先取一次旧指标，便于对比
        db_guess = os.path.join(repo, "app", "src", "main", "assets",
                                "databases", "siongdict.db")
        before = query_stats(db_guess, bd)
        _, _, stats, before = rebuild(repo, mcpdict_dir)
    print_report(rep, repo, stats, before)

    if args.report:
        rep["db_stats"] = stats
        rep["db_stats_before"] = before
        with open(args.report, "w", encoding="utf-8") as f:
            json.dump(rep, f, ensure_ascii=False, indent=2)
        print("\n报告已写入 %s" % args.report)
    if args.check:
        print("\n（--check：未重建任何文件）")


if __name__ == "__main__":
    main()
