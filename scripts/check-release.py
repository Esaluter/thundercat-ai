"""Scan only distributable paths. Never print matching values."""
import re
import subprocess
import sys
from pathlib import Path


def main():
    roots = [Path(p) for p in sys.argv[1:]]
    sources = subprocess.check_output(["git", "ls-files", "-z"]).decode().split("\0")
    paths = [Path(name) for name in sources if name]
    if not paths or any(not p.is_dir() for p in roots):
        raise SystemExit("Missing index or build")
    files = [p for root in roots for p in root.rglob("*") if p.is_file()]
    if roots and not files:
        raise SystemExit("Empty build")
    sensitive = re.compile(
        rb"(?i)(?:[A-Z]:[\\/]+Users[\\/]|docs\.google\.com/spreadsheets/d/[\w-]{25,}|"
        rb"script\.google\.com/macros/s/[\w-]{25,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|"
        rb"gh[pousr]_[\w]{30,}|github_pat_\w{30,}|\b\d{8,12}:[\w-]{32,}|"
        rb"(?:GIGACHAT_AUTH_KEY|THUNDERCAT_SHEETS_SECRET)[ \t]*=[ \t]*[\w+/=-]{20,})")
    forbidden = re.compile(r"(?i)(?:^|/)(?:\.env(?!\.example$)|\.runtime|\.cache/|node_modules/|dist/|__pycache__/)|\.(?:log|key|pem|zip|pyc)$")
    for path in paths + files:
        b = path.read_bytes()
        if (path.is_symlink() or sensitive.search(b)
                or (path in paths and forbidden.search(path.as_posix()))
                or (path in files and re.search(rb"localhost|127\.0\.0\.1|GIGACHAT_AUTH_KEY|THUNDERCAT_SHEETS_SECRET", b))):
            raise SystemExit("Review file: " + path.as_posix())
    print("Checked", len(paths), "source and", len(files), "build files")


if __name__ == "__main__":
    main()
