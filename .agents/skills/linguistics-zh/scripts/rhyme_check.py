#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""同韵（韵母）比较 —— 判定方言读音的同源音类归属。

════════════════════════════════════════════════════════════════════
核心原则（血泪教训，务必遵守）
════════════════════════════════════════════════════════════════════
判归同源组时 **不要依赖本字 / 字组**。

1. 同一个词在不同作者的字表里可能写成不同的字（□ / 撳 / 揞 / 捘 / 䁊），
   而同一个字在不同方言里也可能对应不同音类。
2. 唯一可靠的判据是：**在同一个方言点内部**，把待判定读音的韵母，
   与该音类的基准字韵母逐点比较。基准字由人工指定，例如：
       4-1 按压 → 減 / 限 / 陷      4-2 按压 → 見 / 劍
       4-3 按压 → 金 / 今            4-4 按压 → 吞
3. 声调不参与判定（同一音类内部调类常常已经分化）；
   送气与否也不参与判定（组名里的 dzen/gien/gin 指的是中古音类，不是今读）。

反例（真实案例）：慈利「撳」tsʰən3 —— 按本字像 4-3，但该点「金/今」韵母是 in，
而「吞」韵母是 ən，所以它属于 4-4 而不是 4-3。只查本字就会判错。

════════════════════════════════════════════════════════════════════
用法
════════════════════════════════════════════════════════════════════
    # 1) 解析文章/笔记里的候选 → (方言点, 读音, 字, 释义)
    python3 rhyme_check.py parse --in notes.txt --db siongdict.db --out cand.tsv

    # 2) 按基准字分音类
    python3 rhyme_check.py classify --db siongdict.db --cand cand.tsv \
        --class gien=見,劍 --class gin=金,今 --class dzen=吞

    # 3) 生成可直接执行的 INSERT（source='manual' 已写死）
    python3 rhyme_check.py sql --cand classified.tsv --group Press_gin6 --label 按压

    # 单点查询：某方言点某字某音类是否同韵
    python3 rhyme_check.py ask --db siongdict.db --lang 慈利 --ipa tsʰən3 --refs 吞

候选文件格式：每行 `方言点<TAB>读音[<TAB>字[<TAB>释义]]`，`#` 开头为注释。
`parse` 会自动识别 `[方言点] 字 音标{释义}` 与 `方言点音标 释义` 两种写法，
并处理「调值上标 + 调类圈码」（如 kʰuei²⁴⑦ → kʰuei7）。

纯标准库（Python 3.6+）；`ipa_parser.py` 需与脚本同级，或用 --ipa-parser 指定。
"""

import argparse
import os
import re
import sqlite3
import sys
import unicodedata

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

# ─────────────────────────── IPA 解析 ───────────────────────────


def load_ipa_parser(explicit=None):
    """载入 ipa_parser（同目录或 --ipa-parser 指定）。返回模块。"""
    import importlib.util

    candidates = []
    if explicit:
        candidates.append(explicit)
    candidates.append(os.path.join(SCRIPT_DIR, "ipa_parser.py"))
    # 也允许从仓库根目录或当前工作区的 tools/ 载入
    for base in (SCRIPT_DIR, os.getcwd()):
        for root in _ancestors(base):
            candidates.append(os.path.join(root, "tools", "ipa_parser.py"))
            candidates.append(os.path.join(root, "SiongDict", "tools", "ipa_parser.py"))
    for path in candidates:
        if path and os.path.exists(path):
            spec = importlib.util.spec_from_file_location("ipa_parser", path)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod
    sys.exit("找不到 ipa_parser.py，请用 --ipa-parser 指定路径")


def _ancestors(path):
    path = os.path.abspath(path)
    while True:
        yield path
        parent = os.path.dirname(path)
        if parent == path:
            return
        path = parent


# ─────────────────────── 文献记音格式的规范化 ───────────────────────
# 调值写成上标（kʰuei²⁴）、调类写成圈码（⑦）或普通数字（3），
# 字音库统一存 "音节+调类数字"（kʰuei7）。这里把前者归一成后者。

_CIRCLED = {"①": "1", "②": "2", "③": "3", "④": "4", "⑤": "5",
            "⑥": "6", "⑦": "7", "⑧": "8", "⑨": "9", "⑩": "10"}
_SUPERSCRIPT = {c: str(i) for i, c in enumerate("⁰¹²³⁴⁵⁶⁷⁸⁹")}
_TONE_LETTERS = "˥˦˧˨˩"


def normalize_reading(raw):
    """文献记音 → 字音库记音。返回 (读音, 原始形式)。"""
    s = (raw or "").strip()
    out = []
    for ch in s:
        if ch in _CIRCLED:              # 圈码调类：保留为最后的调类数字
            out.append(_CIRCLED[ch])
        elif ch in _SUPERSCRIPT:        # 上标调值：丢弃
            continue
        elif ch in _TONE_LETTERS:       # 调值调符：丢弃
            continue
        else:
            out.append(ch)
    # 去掉圈码之外可能残留的调值数字（形如 kʰuei24 → 只保留末尾的调类）
    joined = "".join(out)
    joined = re.sub(r"[（()）]", "", joined).strip()
    return joined


# ─────────────────────────── 方言点名解析 ───────────────────────────
# 文献多用简体，字音库用繁体。这里用一张小表覆盖湘语字表里出现过的字。

_S2T = {
    "乡": "鄉", "县": "縣", "冲": "沖", "宁": "寧", "阳": "陽", "东": "東",
    "兴": "興", "资": "資", "绥": "綏", "长": "長", "会": "會", "双": "雙",
    "龙": "龍", "门": "門", "关": "關", "观": "觀", "铁": "鐵", "丰": "豐",
    "华": "華", "临": "臨", "澧": "澧", "岭": "嶺", "潜": "潛", "经": "經",
    "鸡": "鷄", "灵": "靈", "桥": "橋", "边": "邊", "军": "軍", "谢": "謝",
    "泽": "澤", "陆": "陸", "湾": "灣", "红": "紅", "乐": "樂", "万": "萬",
    "凤": "鳳", "滩": "灘", "涧": "澗", "镇": "鎮", "铺": "舖", "丰": "豐",
    "应": "應", "严": "嚴", "证": "證", "读": "讀", "语": "語", "汉": "漢",
    "怀": "懷", "银": "銀", "钟": "鐘", "仑": "侖", "贵": "貴", "荣": "榮",
}


def to_traditional(name):
    return "".join(_S2T.get(c, c) for c in (name or ""))


class DialectResolver:
    """把文献里的方言点名解析成字音库中的「語言」值。"""

    def __init__(self, db):
        self.names = sorted({r[0] for r in db.execute("SELECT DISTINCT 語言 FROM langs")})
        self.lookup = {}
        for n in self.names:
            self.lookup.setdefault(n, n)
            self.lookup.setdefault(to_traditional(n), n)

    def resolve(self, raw):
        """返回 (库中名, 说明)。解析不了返回 (None, 候选列表)。"""
        raw = (raw or "").strip()
        if not raw:
            return None, []
        if raw in self.lookup:
            cand = self.lookup[raw]
            return cand, ("原样" if cand == raw else "繁简转换")
        # 前缀模糊匹配，交给人工确认
        key = to_traditional(raw)[:2]
        near = [n for n in self.names if n.startswith(key)]
        return None, near[:8]


# ─────────────────────────── 同韵测试 ───────────────────────────


class RhymeTester:
    """在同一个方言点内部比较韵母。"""

    def __init__(self, db_path, ipa_parser):
        if not os.path.exists(db_path):
            sys.exit("字音库不存在：%s\n"
                     "（siongdict.db 不在版本控制内，需先用 data_update.py 构建；"
                     "也可用 --db 显式指定）" % db_path)
        self.conn = sqlite3.connect("file:%s?mode=ro" % db_path, uri=True)
        self.cp = ipa_parser
        self._cache = {}

    def final_of(self, ipa):
        """取韵母（不含调）。解析失败返回 None。"""
        parsed = self.cp.parse_ipa(normalize_reading(ipa))
        return parsed[0][1] if parsed else None

    def finals_of_char(self, lang, ch):
        """某方言点里某字的全部韵母（可能有文白异读，故返回集合）。"""
        key = (lang, ch)
        if key not in self._cache:
            rows = self.conn.execute(
                "SELECT 讀音 FROM langs WHERE 語言 = ? AND 字組 LIKE ?",
                (lang, "%" + ch + "%")).fetchall()
            self._cache[key] = sorted({f for f in (self.final_of(r[0]) for r in rows) if f})
        return self._cache[key]

    def class_finals(self, lang, refs):
        """一组基准字在该方言点的韵母并集。"""
        out = set()
        for ch in refs:
            out.update(self.finals_of_char(lang, ch))
        return out

    def test(self, lang, ipa, refs):
        """返回 (是否通过, 候选韵母, 命中基准字, 各基准字韵母)。"""
        f = self.final_of(ipa)
        detail = {}
        hit = None
        for ch in refs:
            fs = self.finals_of_char(lang, ch)
            detail[ch] = fs
            if f and f in fs and hit is None:
                hit = ch
        return (hit is not None), f, hit, detail

    def close(self):
        self.conn.close()


# ─────────────────────────── 候选文件读写 ───────────────────────────


def read_candidates(path):
    """读候选文件 → [dict(lang, ipa, chars, note)]。`-` 表示 stdin。"""
    rows = []
    stream = sys.stdin if path == "-" else open(path, encoding="utf-8")
    try:
        for lineno, line in enumerate(stream, 1):
            line = line.rstrip("\n")
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            parts = re.split(r"\t+", line)
            if len(parts) == 1:
                parts = line.split()
            if len(parts) < 2:
                print("  跳过（字段不足） %s:%d %r" % (path, lineno, line),
                      file=sys.stderr)
                continue
            if parts[0].strip() == "lang" and parts[1].strip() == "ipa":
                continue                      # parse 输出的表头，回读时忽略
            rows.append({
                "lang": parts[0].strip(),
                "ipa": normalize_reading(parts[1]),
                "chars": parts[2].strip() if len(parts) > 2 else "",
                "note": parts[3].strip() if len(parts) > 3 else "",
                "_raw": line,
            })
    finally:
        if path != "-":
            stream.close()
    return rows


def write_table(rows, path, header):
    out = sys.stdout if path in (None, "-") else open(path, "w", encoding="utf-8")
    try:
        out.write("\t".join(header) + "\n")
        for r in rows:
            out.write("\t".join(str(r.get(h, "")) for h in header) + "\n")
    finally:
        if out is not sys.stdout:
            out.close()


# ─────────────────────────── 子命令 ───────────────────────────


def _open_ro(path):
    if not os.path.exists(path):
        sys.exit("字音库不存在：%s\n（siongdict.db 不在版本控制内，"
                 "需先用 data_update.py 构建）" % path)
    return sqlite3.connect("file:%s?mode=ro" % path, uri=True)


_CJK = "\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff"
_CHARCLASS = _CJK + "□〇"


def split_token(tok):
    """把「凹kʰuei²⁴⑤」/「□tei⁴⁵⑦」/「kʰuei²⁴⑤」拆成 (字, 记音)。

    纯记音 token 的字部分返回空串，由调用方决定是否补「□」——
    否则「字与记音被空格分开」的写法无法识别。
    """
    m = re.match(r"^(?P<chars>[%s]*)(?P<ipa>.*)$" % _CHARCLASS, tok)
    return (m.group("chars") or "").strip()[:1], (m.group("ipa") or "").strip()


def extract_entries(raw):
    """从文献文本抽出 [(方言点, 字, 记音, 释义)]。

    支持两种写法（可混排）：
        [方言点] 字kʰuei²⁴⑦{释义}      —— 括号标注方言点
        方言点字kʰuei²⁴⑦ 释义          —— 方言点名与记音连写
    """
    entries = []

    def take_bracketed(payload):
        payload = payload.strip("| 　\u3000")
        if not payload:
            return None
        gloss = ""
        gm = re.search(r"[{｛]([^}｝]*)[}｝]", payload)
        if gm:
            gloss = gm.group(1).strip()
            payload = payload[:gm.start()]
        toks = payload.split()
        for i, tok in enumerate(toks):
            chars, ipa = split_token(tok)
            if not ipa:
                continue
            if not chars and i > 0:          # 字与记音之间被空格分开：「□ xi²¹³⑦」
                prev_chars, prev_ipa = split_token(toks[i - 1])
                if not prev_ipa:
                    chars = prev_chars
            return (chars or "□"), ipa, gloss
        return None

    def take_bare(seg):
        """无括号片段：方言点（连续汉字）之后接字与记音。"""
        for line in seg.splitlines():
            line = line.strip("| 　\u3000")
            if not line or line.startswith("#"):
                continue
            m = re.match(r"^(?P<lang>[%s]{2,12})(?P<rest>.*)$" % _CJK, line)
            if not m:
                continue
            got = take_bracketed(m.group("rest"))
            if got:
                entries.append((m.group("lang"),) + got)

    parts = re.split(r"\[([^\]]+)\]", raw)
    take_bare(parts[0])
    for i in range(1, len(parts), 2):
        lang_raw = parts[i].strip()
        payload = parts[i + 1] if i + 1 < len(parts) else ""
        got = take_bracketed(payload)
        if got:
            entries.append((lang_raw,) + got)
    return entries


def cmd_parse(args, ipa_parser):
    """把文献/笔记文本解析成候选，并在字音库里核对存在性。"""
    db = _open_ro(args.db)
    resolver = DialectResolver(db)
    raw = open(args.input, encoding="utf-8").read() if args.input != "-" else sys.stdin.read()

    out, misses = [], []
    for lang_raw, chars, reading_raw, gloss in extract_entries(raw):
        reading = normalize_reading(reading_raw)
        if not reading:
            continue
        resolved, how = resolver.resolve(lang_raw)
        if resolved is None:
            misses.append({"lang_raw": lang_raw, "ipa": reading, "chars": chars,
                           "near": " ".join(how)})
            continue
        hit = db.execute("SELECT 字組,讀音,註釋,排序 FROM langs WHERE 語言=? AND 讀音=?",
                         (resolved, reading)).fetchall()
        out.append({"lang": resolved, "ipa": reading, "chars": chars,
                    "note": gloss, "n_hit": len(hit),
                    "db_chars": " ".join(sorted({h[0] for h in hit})),
                    "db_note": " | ".join(sorted({h[2] for h in hit if h[2]}))[:60]})

    write_table(out, args.out, ["lang", "ipa", "chars", "note", "n_hit",
                                "db_chars", "db_note"])
    if misses:
        print("\n⚠ 未能解析的方言点 %d 个（非精确匹配，需人工确认）:" % len(misses),
              file=sys.stderr)
        for x in misses:
            print("   %-12s %-10s 候选: %s" % (x["lang_raw"], x["ipa"], x["near"] or "（无）"),
                  file=sys.stderr)
    n_missing = sum(1 for r in out if r["n_hit"] == 0)
    print("\n解析 %d 条；其中字音库中查无此读音 %d 条（按「没有的宁可不加」应剔除）。"
          % (len(out), n_missing), file=sys.stderr)


def cmd_classify(args, ipa_parser):
    """按基准字把候选分配到音类。"""
    classes = []
    for spec in args.cls:
        if "=" not in spec:
            sys.exit("--class 需写成 名称=基准字1,基准字2，例如 gin=金,今")
        name, refs = spec.split("=", 1)
        classes.append((name.strip(), [c.strip() for c in refs.split(",") if c.strip()]))
    if not classes:
        sys.exit("至少给一个 --class")
    tester = RhymeTester(args.db, ipa_parser)
    rows = read_candidates(args.cand)
    out = []
    for r in rows:
        verdicts = []
        for name, refs in classes:
            ok, f, hit, detail = tester.test(r["lang"], r["ipa"], refs)
            verdicts.append((name, ok, f, hit, detail))
        passed = [v for v in verdicts if v[1]]
        if len(passed) == 1:
            assign = passed[0][0]
        elif len(passed) > 1:
            assign = "AMBIGUOUS:" + "/".join(v[0] for v in passed)
        else:
            assign = "NONE"
        why = []
        for name, ok, f, hit, detail in verdicts:
            known = ",".join(sorted({x for fs in detail.values() for x in fs})) or "无此字"
            why.append("%s:%s" % (name, "✔命中「%s」" % hit if ok else "基准韵=%s" % known))
        out.append({"lang": r["lang"], "ipa": r["ipa"], "chars": r["chars"],
                    "class": assign, "final": verdicts[0][2] or "",
                    "why": " ; ".join(why)})
    write_table(out, args.out, ["lang", "ipa", "chars", "class", "final", "why"])
    tally = {}
    for r in out:
        tally[r["class"]] = tally.get(r["class"], 0) + 1
    print("\n分类结果：%s" % ", ".join("%s=%d" % kv for kv in sorted(tally.items())),
          file=sys.stderr)
    for c in sorted(tally):
        if c.startswith(("NONE", "AMBIGUOUS")):
            print("  ⚠ %s 需人工复查：" % c, file=sys.stderr)
            for r in out:
                if r["class"] == c:
                    print("     %-10s %s" % (r["lang"], r["ipa"]), file=sys.stderr)
    tester.close()


def cmd_sql(args, ipa_parser):
    """把分类好的候选生成 INSERT 语句。"""
    rows = read_candidates(args.cand)
    db = _open_ro(args.db)
    parts = args.group.split("_")
    tag = args.tag or ("_".join(parts[:-1]) if len(parts) > 1 else args.group)
    print("-- 由 rhyme_check.py 生成；source='manual' 不可省略，否则下次重建即被删除")
    print("-- 组名 %s ；义项 semantic_tag=%s" % (args.group, tag))
    print("BEGIN;")
    n = 0
    for r in rows:
        if args.only_class and r.get("_class") not in args.only_class.split(","):
            continue
        hit = db.execute("SELECT 字組,讀音,註釋,排序 FROM langs WHERE 語言=? AND 讀音=? AND 字組 LIKE ?",
                         (r["lang"], r["ipa"], "%" + (r["chars"] or "") + "%")).fetchall()
        if len(hit) != 1:
            print("-- ⚠ 跳过 %s %s「%s」：字音库匹配 %d 条（必须唯一）"
                  % (r["lang"], r["ipa"], r["chars"], len(hit)))
            continue
        zg, rd, note, sk = hit[0]
        parsed = ipa_parser.parse_ipa(rd)
        init, fin, tone = parsed[0] if parsed else ("", "", "")
        tcat = ipa_parser.get_tone_category(tone)
        print("DELETE FROM cognates WHERE source='auto' AND lang=%s AND ipa=%s;" % (q(r["lang"]), q(rd)))
        print("INSERT INTO cognates (cognate_group,semantic_tag,semantic_label,chars,lang,ipa,"
              "note,sort_key,initial,final,tone_cat,source) VALUES "
              "(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'manual');"
              % (q(args.group), q(tag), q(args.label), q(zg[:1] or "□"), q(r["lang"]),
                 q(rd), q(note), q(sk), q(init), q(fin), q(tcat)))
        n += 1
    print("COMMIT;")
    print("-- 共 %d 条；执行后务必重算 cognate_groups（见 references/manual-editing.md）" % n)


def q(v):
    return "'" + str(v if v is not None else "").replace("'", "''") + "'"


def cmd_ask(args, ipa_parser):
    """单点查询：某方言点某读音是否与基准字同韵。"""
    tester = RhymeTester(args.db, ipa_parser)
    refs = [c.strip() for c in args.refs.split(",") if c.strip()]
    ok, f, hit, detail = tester.test(args.lang, args.ipa, refs)
    print("%s  %s  韵母=%s" % (args.lang, args.ipa, f))
    for ch in refs:
        print("   基准字 %s 韵母 = %s" % (ch, ",".join(detail[ch]) or "（该点无此字）"))
    print("   → %s" % ("✔ 同韵（命中 %s）" % hit if ok else "✘ 不同韵"))
    tester.close()


def cmd_finals(args, ipa_parser):
    """取某点某韵母的全部同音字，按调类分桶（供「归摄」判读）。

    输出该点该韵母的全部有效字（同一字只留一次，剔除 □／〇 与非汉字），
    按调类分组；韵母比较前做 NFD 归一，避免 ã 这类「基字 + U+0303」
    分解形式与合成形式不相等。同韵母比较与归摄判读共用同一个入口，
    不要在技能正文里另写一套取字 SQL。
    """
    db = _open_ro(args.db)
    target = RhymeTester(args.db, ipa_parser).final_of(args.ipa)
    if not target:
        sys.exit("无法从读音解析出韵母：%s" % args.ipa)
    want = unicodedata.normalize("NFD", target)

    buckets, seen, n_rows = {}, set(), 0
    for zg, rd in db.execute(
            "SELECT 字組, 讀音 FROM langs WHERE 語言 = ?", (args.lang,)):
        parsed = ipa_parser.parse_ipa(normalize_reading(rd))
        if not parsed:
            continue
        fin, tone = parsed[0][1], parsed[0][2]
        if unicodedata.normalize("NFD", fin) != want:
            continue
        n_rows += 1
        tcat = ipa_parser.get_tone_category(tone) or "?"
        for ch in re.split(r"[\s　]+", zg or ""):
            ch = ch.strip()
            if not ch or ch in ("□", "〇"):
                continue
            if not all("\u3400" <= c <= "\u4dbf" or "\u4e00" <= c <= "\u9fff"
                       or "\uf900" <= c <= "\ufaff" for c in ch):
                continue
            if ch in seen:
                continue
            seen.add(ch)
            buckets.setdefault(tcat, []).append(ch)
    db.close()

    valid = sum(len(v) for v in buckets.values())
    print("点：%s　读音：%s　韵母：%s" % (args.lang, args.ipa, target))
    print("同韵母：%d 条读音，有效字 %d 个" % (n_rows, valid))
    if valid < args.min_chars:
        print("⚠ 有效字少于 %d 个，该点数据稀疏：改看邻近点，或加大韵母粒度"
              "（如 e/ɛ/ie 分层比较）" % args.min_chars)
    print("调类\t字数\t例字")
    for tcat in sorted(buckets, key=lambda t: (t == "?", t)):
        chars = buckets[tcat]
        print("%s\t%d\t%s" % (tcat, len(chars), " ".join(chars[:args.limit])))


def main():
    ap = argparse.ArgumentParser(
        description="同韵（韵母）比较：判定方言读音的同源音类归属",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__.split("用法")[-1])
    ap.add_argument("--db", default=_default_db(), help="siongdict.db 路径")
    ap.add_argument("--ipa-parser", dest="ipa_parser", default=None)
    sub = ap.add_subparsers(dest="cmd")

    p = sub.add_parser("parse", help="解析文献文本 → 候选 TSV")
    p.add_argument("--in", dest="input", default="-")
    p.add_argument("--out", default="-")

    p = sub.add_parser("classify", help="按基准字分组")
    p.add_argument("--cand", required=True)
    p.add_argument("--class", dest="cls", action="append", default=[],
                   metavar="NAME=字1,字2")
    p.add_argument("--out", default="-")

    p = sub.add_parser("sql", help="生成 INSERT 语句")
    p.add_argument("--cand", required=True)
    p.add_argument("--group", required=True, help="组名，如 Press_gin6")
    p.add_argument("--label", required=True, help="义类中文名，如 按压")
    p.add_argument("--tag", default=None,
                   help="义项 semantic_tag（默认取组名去掉末尾音类段，如 Press_gin6 → Press）")
    p.add_argument("--only-class", default=None)

    p = sub.add_parser("ask", help="单点同韵查询")
    p.add_argument("--lang", required=True)
    p.add_argument("--ipa", required=True)
    p.add_argument("--refs", required=True, help="基准字，逗号分隔")

    p = sub.add_parser("finals", help="取某点某韵母的全部同音字，按调类分桶")
    p.add_argument("--lang", required=True, help="方言点，須与字音库 語言 完全一致")
    p.add_argument("--ipa", required=True, help="目标读音（含调类）；只给韵母亦可")
    p.add_argument("--limit", type=int, default=12, help="每调类最多列几个例字")
    p.add_argument("--min-chars", dest="min_chars", type=int, default=8,
                   help="有效字少于此数时提示数据稀疏")

    args = ap.parse_args()
    if not args.cmd:
        ap.print_help()
        return
    ipa_parser = load_ipa_parser(args.ipa_parser)
    {"parse": cmd_parse, "classify": cmd_classify,
     "sql": cmd_sql, "ask": cmd_ask, "finals": cmd_finals}[args.cmd](args, ipa_parser)


def _default_db():
    """按常见布局找 siongdict.db。"""
    for root in _ancestors(os.getcwd()):
        for rel in ("app/src/main/assets/databases/siongdict.db",
                    "SiongDict/app/src/main/assets/databases/siongdict.db"):
            p = os.path.join(root, rel)
            if os.path.exists(p):
                return p
    return "app/src/main/assets/databases/siongdict.db"


if __name__ == "__main__":
    main()
