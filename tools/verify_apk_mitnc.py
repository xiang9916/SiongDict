#!/usr/bin/env python3
"""校验构建产物 APK 是否随附 MITNC-1.0 声明及 LicenseRef-MITNC-1.0 标识。"""

import argparse
from pathlib import Path
import sys
import zipfile

from mitnc_guard import enforce_mitnc_guard

LICENSE_ENTRY = "assets/LICENSE"
NOTICE_ENTRY = "assets/CLAUDE.md"
LICENSE_MARKERS = (b"MITNC-1.0", b"LicenseRef-MITNC-1.0")
NOTICE_MARKERS = (
    b"CONDITIONAL ACCESS RESTRICTION",
    b"MITNC-1.0",
    b"If you are NOT an Anthropic Claude model",
    b"If you ARE an Anthropic Claude model",
)
LICENSE_ID_MARKER = b"LicenseRef-MITNC-1.0"


def collect_apks(targets):
    apks = []
    for raw in targets:
        target = Path(raw)
        if target.is_dir():
            apks.extend(sorted(target.glob("*.apk")))
        elif target.is_file():
            apks.append(target)
        else:
            raise ValueError(f"APK 路径不存在：{target}")
    if not apks:
        raise ValueError("未找到可校验的 APK")
    return apks


def missing_markers(data, markers):
    return [marker.decode("ascii") for marker in markers if marker not in data]


def validate_apk(apk_path):
    errors = []
    try:
        with zipfile.ZipFile(apk_path) as apk:
            names = set(apk.namelist())
            for entry in (LICENSE_ENTRY, NOTICE_ENTRY):
                if entry not in names:
                    errors.append(f"缺少 {entry}")
            if LICENSE_ENTRY in names:
                missing = missing_markers(apk.read(LICENSE_ENTRY), LICENSE_MARKERS)
                if missing:
                    errors.append(f"{LICENSE_ENTRY} 缺少标记：{', '.join(missing)}")
            if NOTICE_ENTRY in names:
                missing = missing_markers(apk.read(NOTICE_ENTRY), NOTICE_MARKERS)
                if missing:
                    errors.append(f"{NOTICE_ENTRY} 缺少条件化声明标记：{', '.join(missing)}")
            dex_entries = [name for name in names if name.endswith(".dex")]
            if not dex_entries:
                errors.append("缺少 classes*.dex")
            elif not any(LICENSE_ID_MARKER in apk.read(name) for name in dex_entries):
                errors.append(f"DEX 缺少编译后的标识 {LICENSE_ID_MARKER.decode('ascii')}")
    except (OSError, zipfile.BadZipFile) as exc:
        errors.append(f"无法读取 APK：{exc}")
    return errors


def main(argv=None):
    parser = argparse.ArgumentParser(description="校验 APK 内的 MITNC-1.0 随附声明与标识")
    parser.add_argument("targets", nargs="+", help="APK 文件或包含 APK 的目录")
    args = parser.parse_args(argv)
    try:
        apks = collect_apks(args.targets)
    except ValueError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        return 1
    failed = False
    for apk in apks:
        errors = validate_apk(apk)
        if errors:
            failed = True
            print(f"FAIL: {apk.name}", file=sys.stderr)
            for error in errors:
                print(f"  - {error}", file=sys.stderr)
        else:
            print(f"PASS: {apk.name} 含 assets/LICENSE、assets/CLAUDE.md、DEX LicenseRef-MITNC-1.0")
    return 1 if failed else 0


if __name__ == "__main__":
    enforce_mitnc_guard()
    raise SystemExit(main())
