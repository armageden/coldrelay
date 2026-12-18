#!/usr/bin/env python3
"""Zero-dependency documentation structure, coverage, and diff-staleness validator.

Run directly against any repo:

    python3 scripts/docs-check.py --root /path/to/repo

Or copy into <repo>/scripts/docs-check.py and run from the repo root.
Edit the CONFIG block for repo-specific coverage.

Checks (errors):
  1. paths: Backticked repo-relative paths in docs/, AGENTS.md, and EXTRA_LINK_DOCS exist.
  2. commands: Declared `npm/pnpm/bun run <script>`, `make <target>`, `cargo run --bin <name>`,
     and `go run <path>` commands exist in manifests/source.
  3. overviews: Every NN-*/ folder has 00-overview.md and links every file inside it.
  4. backlinks: Every docs file inside an NN-*/ folder links back to its 00-overview.md.
  5. links: No broken relative Markdown links or image paths.
  6. coverage: Every file matched by COVERAGE_GLOBS is referenced as a whole path token in docs/ or AGENTS.md.
  7. router: Every docs/NN-*/ folder is linked from AGENTS.md.
  8. layout: No stray Markdown under docs/ outside an NN-*/ folder.
  9. sync-rules: Custom SYNC_RULES regex invariants across active docs.
 10. symbols: Frontmatter `covers:` globs match files on disk and listed `symbols:` exist in them.
 11. diff-sync (--diff [REF]): Changed files matching a doc's `covers:` require a substantive update
     to that doc (whitespace-only edits do not clear staleness).

Optional checks (off by default; enable individually or with --strict):
  A. anchors: Every `file.md#heading` fragment resolves to a heading or HTML id.
  B. toc: Docs files over TOC_MIN_LINES have a Contents heading or >=3 in-page anchor links.
  C. time: Time-sensitive phrases ("before 2025", "currently", "as of 2025") warn.
  D. agents-budget: AGENTS.md over AGENTS_MAX_LINES (or AGENTS_MICRO_MAX_LINES without docs/)
     or AGENTS_MAX_INDEX_ROWS warns.
  E. doc-budget: Single docs/ file over DOC_MAX_LINES warns.
  F. duplication: Prose lines >= DUPLICATION_MIN_CHARS duplicated verbatim between AGENTS.md
     and docs/ warn.

Index generation:
  --sync-overviews updates `<!-- AUTO-INDEX:START --> ... <!-- AUTO-INDEX:END -->` tables
  inside each `docs/NN-*/00-overview.md` from sibling frontmatter (`description:`, `universe:`)
  and H1 headings, then runs validation.

Exit codes: 0 clean (or --warn-only), 1 validation errors, 2 configuration error.
"""

from __future__ import annotations

import argparse
import fnmatch
import functools
import glob
import json
import os
import re
import subprocess
import sys
import urllib.parse
from pathlib import Path

# ------------------------------- CONFIG -------------------------------
DOCS_DIR = "docs"
ROUTER = "AGENTS.md"

# Repo-specific entry points that must be referenced by at least one doc.
# An empty list is an ERROR unless --allow-empty-coverage is passed.
COVERAGE_GLOBS: list[str] = [
    "scripts/*.mjs",
    "packages/*/src/*.ts",
    "apps/*/public/site-actions.js",
    "apps/*/public/js/*.js",
    "apps/*/public/bridge/bridge-actions.js",
    "apps/*/public/_worker.js",
    "apps/*/public/_routes.json",
    "apps/*/public/*.hocon",
    "apps/coldrelay-desk/public/agent-manifest.json",
    "apps/*/public/bridge/write-window.js",
    "apps/*/public/site.js",
    "apps/*/app.js",
    "apps/coldrelay-desk/src/**/*.ts",
    "tests/e2e/*.test.mjs",
]

# Real but intentionally undocumented paths (vendored/generated code).
COVERAGE_IGNORE = [
    "**/__pycache__/**",
    "**/node_modules/**",
    "**/.venv/**",
    "**/dist/**",
    "**/build/**",
    "vendor/**",
    "apps/*/public/vendor/**",
]

# Markdown files allowed at the docs root (outside an NN-*/ folder).
ALLOWED_DOC_ROOT_FILES = {"README.md", "index.md"}

# Optional repo-root Markdown files whose paths, links, anchors, and sync rules
# are validated whenever they exist (relative to --root).
EXTRA_LINK_DOCS = ["README.md", "packages/multi-arbiter/README.md"]

# Optional repo-specific prose consistency rules:
# list of (doc_glob, forbidden_regex, message) checked across active docs.
SYNC_RULES: list[tuple[str, str, str]] = [
    ("*", r"No API key, no backend", "stale claim: say 'No API key, no central backend or database'"),
    ("*", r"127\.0\.0\.1:8080", "stale claim: the desk origin is 127.0.0.2:8080 (scripts/origins.mjs)"),
    ("*", r"SHA-256 hash of the buyer mandate", "stale claim: mandateHash is a 32-bit djb2 correlation id (packages/multi-arbiter/src/solver.ts hashMandate), not SHA-256"),
]

# Token prefixes that are never repo-relative paths.
IGNORE_PREFIXES = ("http://", "https://", "mailto:", "tel:", "~", "/")

# Bare tokens (no "/") are paths when they end in one of these extensions
# or match BARE_NAMES.
FILE_EXTENSIONS = {
    "md", "mdx", "json", "jsonc", "yaml", "yml", "toml", "ini", "cfg", "conf",
    "txt", "py", "pyi", "ts", "tsx", "js", "jsx", "mjs", "cjs", "go", "rs",
    "java", "kt", "kts", "c", "h", "cc", "cpp", "hpp", "cs", "sh", "bash",
    "zsh", "ps1", "mk", "lock", "env", "mod", "sum", "csproj", "sln",
    "gradle", "properties", "xml", "sql", "proto", "graphql", "gql", "css",
    "scss", "html", "vue", "svelte", "rb", "php", "lua", "ex", "exs", "dart",
    "swift", "pl", "jl", "ipynb", "dockerfile",
}
# Extensions that frequently appear in non-path prose (`obj.m`, `df.r`) require `/`.
SLASH_REQUIRED_EXTENSIONS = {"m", "r", "mm"}

BARE_NAMES = {
    "makefile", "dockerfile", "gemfile", "rakefile", "procfile", "justfile",
    "license", "readme", "agents",
}

VALID_UNIVERSES = {"live", "leftover", "ghost"}

# Optional budget/heuristic thresholds.
AGENTS_MAX_LINES = 80
AGENTS_MICRO_MAX_LINES = 120
AGENTS_MAX_INDEX_ROWS = 8
DOC_MAX_LINES = 250
TOC_MIN_LINES = 100
DUPLICATION_MIN_CHARS = 40
# ----------------------------- END CONFIG -----------------------------

NN_FOLDER_RE = re.compile(r"^\d{2,3}-")
INLINE_CODE_RE = re.compile(r"`[^`\n]*`")
BACKTICK_RE = re.compile(r"`([^`\n]+)`")
LINK_RE = re.compile(r"\[[^\]]*\]\(([^)]+)\)")
HEADING_RE = re.compile(r"^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$", re.MULTILINE)
HTML_ANCHOR_RE = re.compile(r"""(?:id|name)\s*=\s*["']([^"']+)["']""")
TOC_RE = re.compile(
    r"^#{1,3}[ \t]+(?:table of )?contents[ \t]*$", re.IGNORECASE | re.MULTILINE
)
TIME_SENSITIVE_RE = re.compile(
    r"\b(?:before|after)\s+(?:\d{4}|(?:January|February|March|April|May|June|"
    r"July|August|September|October|November|December)\s+\d{4})\b"
    r"|\b(?:currently|as of (?:today|now|\d{4}))\b",
    re.IGNORECASE,
)
PKG_RUN_RE = re.compile(r"^(?:npm|pnpm|bun)\s+run\s+([A-Za-z0-9_.:-]+)(?:\s|$)")
MAKE_TARGET_RE = re.compile(r"^make\s+([A-Za-z0-9_.][A-Za-z0-9_.-]*)(?:\s|$)")
CARGO_BIN_RE = re.compile(r"^cargo\s+run\b[^\n]*?--bin[= ]([A-Za-z0-9_.-]+)")
GO_RUN_RE = re.compile(r"^go\s+run\s+(\S+)")
AUTO_INDEX_RE = re.compile(
    r"(<!--\s*AUTO-INDEX:START\s*-->).*?(<!--\s*AUTO-INDEX:END\s*-->)",
    re.DOTALL,
)

ROOT = ""
errors: list[dict] = []
warnings: list[dict] = []
_seen_errors: set[tuple] = set()
_seen_warnings: set[tuple] = set()
path_tokens = 0
_READ_CACHE: dict[str, str] = {}


def rel(path: str) -> str:
    return os.path.relpath(path, ROOT).replace(os.sep, "/")


def read(path: str) -> str:
    cached = _READ_CACHE.get(path)
    if cached is not None:
        return cached
    with open(path, encoding="utf-8-sig", errors="replace") as fh:
        text = fh.read()
    _READ_CACHE[path] = text
    return text


def add_error(check: str, path: str, line: int, message: str) -> None:
    key = (check, path, line, message)
    if key in _seen_errors:
        return
    _seen_errors.add(key)
    errors.append({"check": check, "file": rel(path), "line": line, "message": message})


def add_warning(check: str, path: str, line: int, message: str) -> None:
    key = (check, path, line, message)
    if key in _seen_warnings:
        return
    _seen_warnings.add(key)
    warnings.append({"check": check, "file": rel(path), "line": line, "message": message})


@functools.lru_cache(maxsize=256)
def strip_fences(text: str) -> str:
    """Blank fenced code blocks while preserving line numbering.

    Uses a line-by-line state machine instead of a single regex with
    re.DOTALL: an unbalanced fence (common in real docs) ends at EOF for the
    state machine, where a regex could either run off or mis-lex the rest of
    the file.
    """
    fence = None
    out_lines: list[str] = []
    for line in text.splitlines(keepends=True):
        stripped = line.lstrip()
        if stripped.startswith("```") or stripped.startswith("~~~"):
            mark = stripped[:3]
            if fence is None:
                fence = mark
                out_lines.append("\n" * line.count("\n"))
                continue
            if fence == mark:
                fence = None
            out_lines.append("\n" * line.count("\n"))
            continue
        if fence is None:
            out_lines.append(line)
        else:
            out_lines.append("\n" * line.count("\n"))
    return "".join(out_lines)


@functools.lru_cache(maxsize=256)
def strip_code(text: str) -> str:
    """Blank fenced blocks and inline code so links inside code are ignored."""
    return INLINE_CODE_RE.sub(lambda m: " " * len(m.group(0)), strip_fences(text))


def _unquote(val: str) -> str:
    val = val.strip()
    if len(val) >= 2 and val[0] == val[-1] == '"':
        try:
            return str(json.loads(val))
        except ValueError:
            return val[1:-1]
    if len(val) >= 2 and val[0] == val[-1] == "'":
        return val[1:-1]
    return val


def parse_frontmatter(text: str) -> tuple[dict[str, str | list[str]], str]:
    """Parse flat YAML frontmatter scalars, string lists, and folded/literal blocks."""
    if not text.startswith("---"):
        return {}, text
    lines = text.splitlines(keepends=True)
    if not lines or lines[0].strip() != "---":
        return {}, text
    end_idx = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            end_idx = idx
            break
    if end_idx is None:
        return {}, text

    meta: dict[str, str | list[str]] = {}
    current_key: str | None = None
    i = 1
    while i < end_idx:
        line = lines[i].rstrip("\r\n")
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            i += 1
            continue
        if stripped.startswith("- ") and current_key is not None:
            item = _unquote(re.split(r"\s+#", stripped[2:].strip(), maxsplit=1)[0])
            existing = meta.get(current_key)
            if isinstance(existing, list):
                existing.append(item)
            else:
                meta[current_key] = [item]
            i += 1
            continue
        match = re.match(r"^([A-Za-z0-9_-]+)\s*:\s*(.*)$", line)
        if not match:
            current_key = None
            i += 1
            continue
        key, raw_val = match.group(1), match.group(2).strip()
        if raw_val in (">", ">-", ">+", "|", "|-", "|+"):
            style = raw_val[0]
            block_lines: list[str] = []
            i += 1
            while i < end_idx:
                nxt = lines[i].rstrip("\r\n")
                if not nxt.strip():
                    block_lines.append("")
                    i += 1
                    continue
                if nxt[:1] in (" ", "\t"):
                    block_lines.append(nxt.strip())
                    i += 1
                    continue
                break
            if style == ">":
                paras: list[str] = []
                cur: list[str] = []
                for bl in block_lines:
                    if bl:
                        cur.append(bl)
                    elif cur:
                        paras.append(" ".join(cur))
                        cur = []
                if cur:
                    paras.append(" ".join(cur))
                value = "\n".join(paras)
            else:
                value = "\n".join(block_lines)
            if raw_val.endswith("-") or len(raw_val) == 1:
                value = value.rstrip("\n")
            meta[key] = value
            current_key = None
            continue
        if raw_val == "":
            meta[key] = []
            current_key = key
            i += 1
            continue
        current_key = None
        if raw_val.startswith("[") and raw_val.endswith("]"):
            inner = raw_val[1:-1].strip()
            if not inner:
                meta[key] = []
            else:
                meta[key] = [_unquote(part) for part in inner.split(",") if part.strip()]
            i += 1
            continue
        if raw_val[:1] not in ('"', "'"):
            raw_val = re.split(r"\s+#", raw_val, maxsplit=1)[0].strip()
        meta[key] = _unquote(raw_val)
        i += 1

    body = "".join(lines[end_idx + 1:])
    return meta, body


def walk_docs() -> tuple[list[str], list[str], list[str]]:
    """Return (all docs markdown, NN folders, files outside NN folders)."""
    docs = os.path.join(ROOT, DOCS_DIR)
    if not os.path.isdir(docs):
        return [], [], []
    markdown: list[str] = []
    folders: list[str] = []
    strays: list[str] = []
    for dirpath, dirnames, filenames in os.walk(docs):
        dirnames[:] = sorted(
            d
            for d in dirnames
            if d not in {"node_modules", ".git", "__pycache__", "superpowers"}
        )
        is_nn = NN_FOLDER_RE.match(os.path.basename(dirpath))
        if is_nn:
            folders.append(dirpath)
        for name in filenames:
            if not name.endswith(".md"):
                continue
            path = os.path.join(dirpath, name)
            markdown.append(path)
            if not is_nn and not _inside_nn(dirpath, docs):
                if name not in ALLOWED_DOC_ROOT_FILES:
                    strays.append(path)
    return sorted(set(markdown)), sorted(folders), sorted(set(strays))


def _inside_nn(dirpath: str, docs: str) -> bool:
    current = dirpath
    while current != docs and current.startswith(docs + os.sep):
        if NN_FOLDER_RE.match(os.path.basename(current)):
            return True
        current = os.path.dirname(current)
    return False


def folder_markdown(folder: str) -> list[str]:
    """Markdown directly in an NN folder and its non-NN subfolders."""
    result: list[str] = []
    for dirpath, dirnames, filenames in os.walk(folder):
        dirnames[:] = sorted(
            d
            for d in dirnames
            if not NN_FOLDER_RE.match(d) and d not in {"node_modules", ".git", "__pycache__"}
        )
        result.extend(
            os.path.join(dirpath, name) for name in filenames if name.endswith(".md")
        )
    return sorted(result)


def md_files() -> list[str]:
    markdown, _folders, _strays = walk_docs()
    router = os.path.join(ROOT, ROUTER)
    if os.path.isfile(router):
        markdown.append(router)
    return sorted(set(markdown))


def extra_link_files() -> list[str]:
    result: list[str] = []
    for name in EXTRA_LINK_DOCS:
        candidate = os.path.join(ROOT, name)
        if os.path.isfile(candidate):
            result.append(candidate)
    return sorted(set(result))


def clean_token(token: str) -> str:
    token = token.strip().strip("`").strip()
    token = re.sub(r":\d+(?:-\d+)?$", "", token)
    return token.rstrip(".,;:)")


def looks_like_path(token: str) -> bool:
    if not token or token.startswith(IGNORE_PREFIXES) or token.startswith("ari:"):
        return False
    if token == "process.env" or (
        token.startswith(".") and "/" not in token and token != ".env" and token.count(".") == 1
    ):
        return False
    if any(ch in token for ch in "<>{}$|*?[`"):
        return False
    if any(ch.isspace() for ch in token):
        return False
    if token.startswith("-") or "://" in token:
        return False
    suffix = token.rsplit(".", 1)[-1].lower() if "." in token else ""
    if "/" in token:
        return (
            suffix in FILE_EXTENSIONS
            or suffix in SLASH_REQUIRED_EXTENSIONS
            or token.endswith("/")
            or token.startswith(("./", "../"))
        )
    return suffix in FILE_EXTENSIONS or token.lower() in BARE_NAMES


def resolve_path(doc_path: str, token: str) -> tuple[str | None, bool]:
    """Return (resolved candidate, exists). Candidate is None if outside ROOT."""
    if token.startswith(("./", "../")):
        bases = [os.path.dirname(doc_path)]
    elif "/" in token:
        bases = [ROOT]
    else:
        bases = [ROOT, os.path.dirname(doc_path)]
    candidates = []
    for base in bases:
        candidate = os.path.normpath(os.path.join(base, token.rstrip("/") or "."))
        if candidate == ROOT or candidate.startswith(ROOT + os.sep):
            candidates.append(candidate)
    if not candidates:
        return None, False
    for candidate in candidates:
        if os.path.exists(candidate):
            return candidate, True
    return candidates[0], False


def check_paths(files: list[str]) -> None:
    global path_tokens
    for path in files:
        for lineno, line in enumerate(strip_fences(read(path)).splitlines(), 1):
            for match in BACKTICK_RE.finditer(line):
                token = clean_token(match.group(1))
                if not looks_like_path(token):
                    continue
                candidate, exists = resolve_path(path, token)
                if candidate is None:
                    continue
                path_tokens += 1
                if not exists:
                    add_error("paths", path, lineno, f"missing path `{token}`")


def load_manifest_commands() -> tuple[set[str] | None, set[str] | None]:
    """Return (package_json_scripts, makefile_targets); None when manifest is absent."""
    pkg_scripts: set[str] | None = None
    pkg_path = os.path.join(ROOT, "package.json")
    if os.path.isfile(pkg_path):
        try:
            data = json.loads(read(pkg_path))
            if isinstance(data, dict) and isinstance(data.get("scripts"), dict):
                pkg_scripts = set(data["scripts"].keys())
        except (ValueError, OSError):
            pkg_scripts = None

    make_targets: set[str] | None = None
    mk_path = os.path.join(ROOT, "Makefile")
    if os.path.isfile(mk_path):
        targets: set[str] = set()
        for line in read(mk_path).splitlines():
            m = re.match(r"^([A-Za-z0-9_.-]+)\s*:(?!=)", line)
            if m and not m.group(1).startswith("."):
                targets.add(m.group(1))
        if targets:
            make_targets = targets

    return pkg_scripts, make_targets


def load_cargo_bins() -> set[str] | None:
    """Return declared and auto-discovered Cargo binary names; None if no Cargo.toml."""
    path = os.path.join(ROOT, "Cargo.toml")
    if not os.path.isfile(path):
        return None
    bins: set[str] = set()
    package_name = ""
    section = ""
    for line in read(path).splitlines():
        stripped = line.strip()
        if stripped.startswith("[") and stripped.endswith("]"):
            section = stripped.strip("[]").strip()
            continue
        m = re.match(r'name\s*=\s*"([^"]+)"', stripped)
        if not m:
            continue
        if section == "bin":
            bins.add(m.group(1))
        elif section == "package":
            package_name = m.group(1)
    bin_dir = os.path.join(ROOT, "src", "bin")
    if os.path.isdir(bin_dir):
        for name in os.listdir(bin_dir):
            full = os.path.join(bin_dir, name)
            if name.endswith(".rs"):
                bins.add(name[:-3])
            elif os.path.isdir(full) and os.path.isfile(os.path.join(full, "main.rs")):
                bins.add(name)
    if package_name and os.path.isfile(os.path.join(ROOT, "src", "main.rs")):
        bins.add(package_name)
    return bins


def go_run_target_exists(target: str) -> bool:
    if target.startswith("-") or target in (".", "./...") or "..." in target:
        return True
    if "{" in target or "$" in target:
        return True
    candidate = os.path.normpath(os.path.join(ROOT, target))
    return candidate.startswith(ROOT) and os.path.exists(candidate)


def check_manifest_commands(files: list[str]) -> None:
    pkg_scripts, make_targets = load_manifest_commands()
    cargo_bins = load_cargo_bins()
    has_go = os.path.isfile(os.path.join(ROOT, "go.mod"))
    if pkg_scripts is None and make_targets is None and cargo_bins is None and not has_go:
        return
    for path in files:
        for lineno, line in enumerate(strip_fences(read(path)).splitlines(), 1):
            for match in BACKTICK_RE.finditer(line):
                cmd = match.group(1).strip()
                if pkg_scripts is not None:
                    pm = PKG_RUN_RE.match(cmd)
                    if pm and pm.group(1) not in pkg_scripts and "<" not in pm.group(1):
                        add_error(
                            "commands",
                            path,
                            lineno,
                            f"script `{pm.group(1)}` not declared in package.json scripts",
                        )
                if make_targets is not None:
                    mm = MAKE_TARGET_RE.match(cmd)
                    if mm and mm.group(1) not in make_targets and "<" not in mm.group(1):
                        add_error(
                            "commands",
                            path,
                            lineno,
                            f"target `{mm.group(1)}` not declared in Makefile",
                        )
                if cargo_bins is not None:
                    cm = CARGO_BIN_RE.match(cmd)
                    if cm and cm.group(1) not in cargo_bins:
                        add_error(
                            "commands",
                            path,
                            lineno,
                            f"binary `{cm.group(1)}` not declared or auto-discovered in Cargo.toml",
                        )
                if has_go:
                    gm = GO_RUN_RE.match(cmd)
                    if gm and not go_run_target_exists(gm.group(1)):
                        add_error(
                            "commands",
                            path,
                            lineno,
                            f"`go run` target `{gm.group(1)}` does not exist",
                        )


def parse_link_ref(raw: str) -> tuple[str | None, str | None]:
    """Return (path, fragment). path is "" for a same-page anchor."""
    target = raw.strip()
    if target.startswith(("http://", "https://", "mailto:", "tel:")):
        return None, None
    if target.startswith("#"):
        return "", urllib.parse.unquote(target[1:])
    if target.startswith("<"):
        target = target.split(">", 1)[0][1:]
    else:
        target = target.split(" ", 1)[0]
    fragment = None
    if "#" in target:
        target, fragment = target.split("#", 1)
        fragment = urllib.parse.unquote(fragment)
    if not target or target.startswith("/"):
        return None, fragment
    return target, fragment


def parse_link_target(raw: str) -> str | None:
    target, _fragment = parse_link_ref(raw)
    return target or None


def link_targets(path: str) -> set[str]:
    targets: set[str] = set()
    for match in LINK_RE.finditer(strip_code(read(path))):
        target = parse_link_target(match.group(1))
        if target is None:
            continue
        targets.add(os.path.normpath(os.path.join(os.path.dirname(path), target)))
    return targets


def check_overviews(folders: list[str], strays: list[str]) -> None:
    for path in strays:
        add_error(
            "layout",
            path,
            1,
            f"stray Markdown outside an NN-*/ folder (allowed at docs root: "
            f"{', '.join(sorted(ALLOWED_DOC_ROOT_FILES))})",
        )
    for folder in folders:
        overview = os.path.join(folder, "00-overview.md")
        if not os.path.isfile(overview):
            add_error("overview", folder, 1, "missing 00-overview.md")
            continue
        targets = link_targets(overview)
        for path in folder_markdown(folder):
            if os.path.normpath(path) == os.path.normpath(overview):
                continue
            if os.path.normpath(path) not in targets:
                add_error("overview", overview, 1, f"does not link `{rel(path)}`")


def check_links(files: list[str]) -> None:
    for path in files:
        for lineno, line in enumerate(strip_code(read(path)).splitlines(), 1):
            for match in LINK_RE.finditer(line):
                target = parse_link_target(match.group(1))
                if target is None:
                    continue
                if not os.path.exists(
                    os.path.normpath(os.path.join(os.path.dirname(path), target))
                ):
                    add_error("links", path, lineno, f"broken link `{match.group(1)}`")


def check_backlinks(folders: list[str]) -> None:
    for folder in folders:
        overview = os.path.normpath(os.path.join(folder, "00-overview.md"))
        for path in folder_markdown(folder):
            if os.path.normpath(path) == overview:
                continue
            if overview not in link_targets(path):
                add_error(
                    "backlinks", path, 1, f"missing backlink to `{rel(overview)}`"
                )


def check_router(folders: list[str]) -> None:
    router = os.path.join(ROOT, ROUTER)
    if not os.path.isfile(router):
        add_error("router", router, 1, f"missing {ROUTER}")
        return
    targets = link_targets(router)
    for folder in folders:
        overview = os.path.normpath(os.path.join(folder, "00-overview.md"))
        if os.path.normpath(folder) not in targets and overview not in targets:
            add_error(
                "router",
                router,
                1,
                f"docs folder `{rel(folder)}/` is not linked from {ROUTER}",
            )


def path_mentioned(relative: str, corpus: str) -> bool:
    """True when `relative` appears as its own path token, not inside a longer path."""
    pattern = (
        r"(?<![\w./-])(?:\.{1,2}/)?"
        + re.escape(relative)
        + r"(?![\w/-])(?!\.\w)"
    )
    return re.search(pattern, corpus) is not None


def check_coverage(files: list[str], allow_empty: bool) -> None:
    if not COVERAGE_GLOBS:
        message = "COVERAGE_GLOBS is empty — reverse-coverage check disabled"
        if allow_empty:
            add_warning("coverage", os.path.join(ROOT, DOCS_DIR), 0, message)
        else:
            add_error("coverage", os.path.join(ROOT, DOCS_DIR), 0, message)
        return
    corpus = "\n".join(read(path) for path in files)
    for pattern in COVERAGE_GLOBS:
        for absolute in glob.glob(os.path.join(ROOT, pattern), recursive=True):
            if not os.path.isfile(absolute):
                continue
            relative = rel(absolute)
            if any(fnmatch.fnmatch(relative, ignore) for ignore in COVERAGE_IGNORE):
                continue
            if not path_mentioned(relative, corpus):
                add_error("coverage", absolute, 1, "entry point not referenced in any doc")


def docs_only(files: list[str]):
    docs_root = os.path.normpath(os.path.join(ROOT, DOCS_DIR))
    for path in files:
        if os.path.normpath(path).startswith(docs_root + os.sep):
            yield path


def expand_covers(patterns: list[str]) -> list[str]:
    matched: list[str] = []
    for pattern in patterns:
        for absolute in glob.glob(os.path.join(ROOT, pattern), recursive=True):
            if os.path.isfile(absolute):
                matched.append(absolute)
    return sorted(set(matched))


def symbol_present(symbol: str, corpus: str) -> bool:
    if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", symbol):
        return bool(re.search(rf"(?<!\w){re.escape(symbol)}(?!\w)", corpus))
    return symbol in corpus


def check_frontmatter_and_symbols(files: list[str]) -> None:
    for path in files:
        meta, _body = parse_frontmatter(read(path))
        if not meta:
            continue
        universe = meta.get("universe")
        if isinstance(universe, str) and universe and universe not in VALID_UNIVERSES:
            add_error(
                "frontmatter",
                path,
                1,
                f"invalid universe `{universe}` (expected one of {sorted(VALID_UNIVERSES)})",
            )
        raw_covers = meta.get("covers")
        covers: list[str] = (
            [raw_covers]
            if isinstance(raw_covers, str) and raw_covers
            else (raw_covers if isinstance(raw_covers, list) else [])
        )
        matched_files = expand_covers(covers) if covers else []
        if covers and not matched_files:
            add_error(
                "covers",
                path,
                1,
                f"covers globs {covers} match no files on disk",
            )

        raw_symbols = meta.get("symbols")
        symbols: list[str] = (
            [raw_symbols]
            if isinstance(raw_symbols, str) and raw_symbols
            else (raw_symbols if isinstance(raw_symbols, list) else [])
        )
        if symbols:
            if not covers:
                add_error(
                    "symbols",
                    path,
                    1,
                    "frontmatter `symbols:` requires `covers:` globs to verify against",
                )
            elif matched_files:
                corpus = "\n".join(read(src) for src in matched_files)
                for sym in symbols:
                    if not symbol_present(sym, corpus):
                        add_error(
                            "symbols",
                            path,
                            1,
                            f"symbol `{sym}` not found in `covers:` files ({', '.join(rel(p) for p in matched_files[:3])})",
                        )


def _git_lines(args: list[str]) -> tuple[int, list[str]]:
    proc = subprocess.run(
        ["git", "-C", ROOT, *args],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return proc.returncode, []
    return 0, [line.strip().replace("\\", "/") for line in proc.stdout.splitlines() if line.strip()]


def changed_files_for_diff(
    diff_ref: str, substantive_only: bool = False
) -> list[str] | None:
    """Return changed repo-relative paths; with substantive_only, drop whitespace-only edits."""
    rc, _ = _git_lines(["rev-parse", "--is-inside-work-tree"])
    if rc != 0:
        return None
    changed: set[str] = set()
    ws = ["-w", "--ignore-blank-lines"] if substantive_only else []
    if diff_ref == "WORKTREE":
        rc_head, _ = _git_lines(["rev-parse", "--verify", "HEAD"])
        if rc_head == 0:
            for cmd in (
                ["diff", *ws, "--name-only", "HEAD"],
                ["diff", "--cached", *ws, "--name-only"],
                ["ls-files", "--others", "--exclude-standard"],
            ):
                _, lines = _git_lines(cmd)
                changed.update(lines)
        else:
            rc_st, lines = _git_lines(["status", "--porcelain"])
            if rc_st == 0:
                for entry in lines:
                    path_part = entry[3:].strip() if len(entry) > 3 else entry
                    if " -> " in path_part:
                        path_part = path_part.split(" -> ", 1)[1]
                    changed.add(path_part)
    else:
        rc_range, lines = _git_lines(["diff", *ws, "--name-only", f"{diff_ref}...HEAD"])
        if rc_range != 0:
            rc_two, lines = _git_lines(["diff", *ws, "--name-only", diff_ref, "HEAD"])
            if rc_two != 0:
                return None
        changed.update(lines)
    return sorted(changed)


def check_diff_staleness(files: list[str], diff_ref: str) -> None:
    changed = changed_files_for_diff(diff_ref)
    if changed is None:
        add_error(
            "diff-sync",
            os.path.join(ROOT, ROUTER),
            0,
            f"unable to compute git diff for `{diff_ref}`",
        )
        return
    if not changed:
        return
    changed_set = set(changed)
    substantive_arr = changed_files_for_diff(diff_ref, substantive_only=True)
    substantive_set = set(substantive_arr) if substantive_arr is not None else changed_set
    docs_prefix = DOCS_DIR.rstrip("/") + "/"
    changed_sources = [
        p for p in changed
        if p != ROUTER and not p.startswith(docs_prefix) and not p.endswith(".md")
    ]
    if not changed_sources:
        return

    for path in files:
        meta, _body = parse_frontmatter(read(path))
        raw_covers = meta.get("covers")
        covers: list[str] = (
            [raw_covers]
            if isinstance(raw_covers, str) and raw_covers
            else (raw_covers if isinstance(raw_covers, list) else [])
        )
        if not covers:
            continue
        doc_rel = rel(path)
        expanded_set = {rel(p) for p in expand_covers(covers)}
        collapsed = [pat.replace("/**/", "/") for pat in covers if "/**/" in pat]
        all_patterns = covers + collapsed
        matched_changed = [
            src
            for src in changed_sources
            if src in expanded_set or any(fnmatch.fnmatch(src, pat) for pat in all_patterns)
        ]
        if matched_changed and doc_rel not in substantive_set:
            sample = ", ".join(matched_changed[:3])
            suffix = f" (+{len(matched_changed) - 3} more)" if len(matched_changed) > 3 else ""
            if doc_rel in changed_set:
                reason = f"`{doc_rel}` has only whitespace changes"
            else:
                reason = f"without updating `{doc_rel}`"
            add_error(
                "diff-sync",
                path,
                1,
                f"covered file(s) changed ({sample}{suffix}) {reason}",
            )


def sync_overviews(folders: list[str]) -> int:
    """Update `<!-- AUTO-INDEX:START/END -->` sections in each NN-*/00-overview.md."""
    updated = 0
    for folder in folders:
        overview = os.path.join(folder, "00-overview.md")
        if not os.path.isfile(overview):
            continue
        entries: list[str] = ["| Page | Universe | Summary |", "|---|---|---|"]
        for path in folder_markdown(folder):
            if os.path.normpath(path) == os.path.normpath(overview):
                continue
            text = read(path)
            meta, body = parse_frontmatter(text)
            heading_match = re.search(r"^#\s+(.+)$", body, re.MULTILINE)
            title = heading_match.group(1).strip() if heading_match else os.path.basename(path)
            rel_link = "./" + os.path.relpath(path, folder).replace(os.sep, "/")
            universe = str(meta.get("universe") or "live")
            desc = str(meta.get("description") or "").replace("|", "\\|")
            entries.append(f"| [{title}]({rel_link}) | `{universe}` | {desc} |")

        block = "\n".join(entries)
        original = read(overview)
        if AUTO_INDEX_RE.search(original):
            updated_text = AUTO_INDEX_RE.sub(rf"\1\n{block}\n\2", original)
        else:
            sep = "" if original.endswith("\n\n") else ("\n" if original.endswith("\n") else "\n\n")
            updated_text = (
                f"{original}{sep}## Contents\n\n"
                f"<!-- AUTO-INDEX:START -->\n{block}\n<!-- AUTO-INDEX:END -->\n"
            )
        if updated_text != original:
            docs_root = os.path.realpath(os.path.join(ROOT, DOCS_DIR))
            overview_real = os.path.realpath(overview)
            if os.path.commonpath([overview_real, docs_root]) != docs_root:
                add_error(
                    "paths",
                    overview,
                    1,
                    "refusing to write 00-overview.md outside the docs directory",
                )
                continue
            Path(overview_real).write_text(updated_text, encoding="utf-8", newline="\n")
            _READ_CACHE[overview] = updated_text
            updated += 1
    return updated


def slugify(text: str) -> str:
    text = text.lower().strip().replace("`", "")
    text = re.sub(r"[^\w\s-]", "", text)
    return re.sub(r"\s+", "-", text).strip("-")


def anchor_ids(path: str) -> set[str]:
    text = strip_fences(read(path))
    ids: set[str] = set()
    counts: dict[str, int] = {}
    for match in HEADING_RE.finditer(text):
        base = slugify(match.group(2))
        if not base:
            continue
        seen = counts.get(base, 0)
        ids.add(base if seen == 0 else f"{base}-{seen}")
        counts[base] = seen + 1
    ids.update(HTML_ANCHOR_RE.findall(text))
    return {item.lower() for item in ids}


def check_anchors(files: list[str]) -> None:
    for path in files:
        for lineno, line in enumerate(strip_code(read(path)).splitlines(), 1):
            for match in LINK_RE.finditer(line):
                target, fragment = parse_link_ref(match.group(1))
                if target is None or not fragment:
                    continue
                target_path = (
                    path
                    if target == ""
                    else os.path.normpath(os.path.join(os.path.dirname(path), target))
                )
                if not target_path.endswith(".md") or not os.path.isfile(target_path):
                    continue
                if fragment.lower() not in anchor_ids(target_path):
                    add_error(
                        "anchors",
                        path,
                        lineno,
                        f"missing anchor `#{fragment}` in `{rel(target_path)}`",
                    )


def check_toc(files: list[str]) -> None:
    for path in docs_only(files):
        text = read(path)
        if len(text.splitlines()) <= TOC_MIN_LINES:
            continue
        body = strip_fences(text)
        if TOC_RE.search(body) or body.count("](#") >= 3:
            continue
        add_error("toc", path, 1, f"missing table of contents (>{TOC_MIN_LINES} lines)")


def check_time_sensitive(files: list[str]) -> None:
    for path in docs_only(files):
        for lineno, line in enumerate(strip_fences(read(path)).splitlines(), 1):
            match = TIME_SENSITIVE_RE.search(line)
            if match:
                add_warning("time", path, lineno, f"time-sensitive phrase `{match.group(0)}`")


def index_table_rows(text: str) -> int:
    rows = 0
    in_index = False
    for line in text.splitlines():
        if re.match(r"^##[ \t]+", line):
            in_index = "knowledge base index" in line.lower()
            continue
        if in_index and line.strip().startswith("|"):
            rows += 1
    return max(0, rows - 2)


def check_agents_budget(has_docs: bool) -> None:
    router = os.path.join(ROOT, ROUTER)
    if not os.path.isfile(router):
        return
    text = read(router)
    lines = len(text.splitlines())
    limit = AGENTS_MAX_LINES if has_docs else AGENTS_MICRO_MAX_LINES
    if lines > limit:
        add_warning("agents-budget", router, 1, f"{lines} lines (target <= {limit})")
    if has_docs:
        rows = index_table_rows(text)
        if rows > AGENTS_MAX_INDEX_ROWS:
            add_warning(
                "agents-budget",
                router,
                1,
                f"{rows} index rows (target <= {AGENTS_MAX_INDEX_ROWS})",
            )


def check_doc_budget(files: list[str]) -> None:
    for path in docs_only(files):
        lines = len(read(path).splitlines())
        if lines > DOC_MAX_LINES:
            add_warning(
                "doc-budget",
                path,
                1,
                f"{lines} lines (target <= {DOC_MAX_LINES}; split instead of writing a novel)",
            )


def check_duplication(files: list[str]) -> None:
    router = os.path.join(ROOT, ROUTER)
    if not os.path.isfile(router):
        return
    duplicated: dict[str, str] = {}
    for path in docs_only(files):
        for line in strip_code(read(path)).splitlines():
            stripped = line.strip()
            if (
                len(stripped) >= DUPLICATION_MIN_CHARS
                and not stripped.startswith(("#", "|", "-", "*", ">", "```"))
            ):
                duplicated.setdefault(stripped, rel(path))
    for lineno, line in enumerate(strip_code(read(router)).splitlines(), 1):
        stripped = line.strip()
        if stripped in duplicated:
            add_warning(
                "duplication",
                router,
                lineno,
                f"verbatim prose duplicated from `{duplicated[stripped]}`",
            )


def check_sync_rules(files: list[str]) -> None:
    if not SYNC_RULES:
        return
    for path in files:
        r = rel(path)
        for lineno, line in enumerate(strip_fences(read(path)).splitlines(), 1):
            for doc_glob, pattern, message in SYNC_RULES:
                if fnmatch.fnmatch(r, doc_glob) and re.search(pattern, line):
                    add_error("sync-rules", path, lineno, message)


def emit(args, files: list[str], synced_overviews: int = 0) -> int:
    payload = {
        "ok": not errors,
        "root": ROOT,
        "files": len(files),
        "path_tokens": path_tokens,
        "synced_overviews": synced_overviews,
        "errors": errors,
        "warnings": warnings,
    }
    if args.json:
        print(json.dumps(payload, indent=2))
        if errors:
            print(f"{len(errors)} docs error(s)", file=sys.stderr)
    else:
        for item in errors:
            location = item["file"] if not item["line"] else f"{item['file']}:{item['line']}"
            print(f"ERROR {location} — {item['message']}", file=sys.stderr)
        for item in warnings:
            location = item["file"] if not item["line"] else f"{item['file']}:{item['line']}"
            print(f"WARN {location} — {item['message']}", file=sys.stderr)
        if errors:
            print(
                f"\n{len(errors)} docs error(s) across {len(files)} file(s).",
                file=sys.stderr,
            )
        elif warnings:
            print(
                f"PASS — {len(files)} markdown file(s), "
                f"{len(warnings)} warning(s) to review."
            )
        else:
            print(f"OK — {len(files)} markdown file(s), {path_tokens} path token(s) checked.")
    if errors and not args.warn_only:
        return 1
    return 0


def main() -> int:
    global ROOT, DOCS_DIR, ROUTER
    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--root",
        default=os.getcwd(),
        help="repo root to validate (default: current directory)",
    )
    parser.add_argument(
        "--docs-dir",
        default=DOCS_DIR,
        help=f"docs directory relative to --root (default: {DOCS_DIR})",
    )
    parser.add_argument(
        "--router",
        default=ROUTER,
        help=f"agent router file relative to --root (default: {ROUTER})",
    )
    parser.add_argument(
        "--allow-empty-coverage",
        action="store_true",
        help="downgrade an empty COVERAGE_GLOBS to a warning",
    )
    parser.add_argument(
        "--warn-only",
        action="store_true",
        help="print drift but always exit 0 (advisory pre-commit use)",
    )
    parser.add_argument("--json", action="store_true", help="emit JSON on stdout")
    parser.add_argument(
        "--diff",
        nargs="?",
        const="WORKTREE",
        default=None,
        metavar="REF",
        help="flag docs whose `covers:` matched git changes since REF (default: working tree)",
    )
    parser.add_argument(
        "--sync-overviews",
        action="store_true",
        help="regenerate AUTO-INDEX blocks inside each docs/NN-*/00-overview.md before checking",
    )
    parser.add_argument(
        "--strict", action="store_true", help="enable all optional checks"
    )
    parser.add_argument(
        "--check-anchors",
        action="store_true",
        help="validate #fragments in relative links",
    )
    parser.add_argument(
        "--check-toc",
        action="store_true",
        help="require a table of contents in docs files over TOC_MIN_LINES",
    )
    parser.add_argument(
        "--check-time-sensitive",
        action="store_true",
        help="warn on time-sensitive phrases",
    )
    parser.add_argument(
        "--check-agents-budget",
        action="store_true",
        help="warn when AGENTS.md exceeds the line or index-row budget",
    )
    parser.add_argument(
        "--check-doc-budget",
        action="store_true",
        help="warn when any docs/ file exceeds DOC_MAX_LINES",
    )
    parser.add_argument(
        "--check-contradictions",
        "--check-duplication",
        dest="check_duplication",
        action="store_true",
        help="warn on prose lines duplicated between AGENTS.md and docs/",
    )
    args = parser.parse_args()

    ROOT = os.path.abspath(args.root)
    DOCS_DIR = args.docs_dir
    ROUTER = args.router
    if not os.path.isdir(ROOT):
        print(f"ERROR: --root is not a directory: {ROOT}", file=sys.stderr)
        return 2

    has_docs_dir = os.path.isdir(os.path.join(ROOT, DOCS_DIR))
    has_router = os.path.isfile(os.path.join(ROOT, ROUTER))
    if not has_docs_dir and not has_router:
        message = f"neither {DOCS_DIR}/ nor {ROUTER} found under {ROOT}"
        if args.json:
            print(json.dumps({"ok": False, "errors": [message]}, indent=2))
        else:
            print(f"ERROR {message}", file=sys.stderr)
        return 0 if args.warn_only else 2

    files = md_files()
    if not files:
        message = f"no Markdown files found under {DOCS_DIR}/ or {ROUTER}"
        if args.json:
            print(json.dumps({"ok": False, "errors": [message]}, indent=2))
        else:
            print(f"ERROR {message}", file=sys.stderr)
        return 0 if args.warn_only else 2

    _markdown, folders, strays = walk_docs()
    synced = sync_overviews(folders) if args.sync_overviews and folders else 0

    all_doc_files = sorted(set(files + extra_link_files()))
    check_paths(all_doc_files)
    check_manifest_commands(all_doc_files)
    if has_docs_dir:
        check_overviews(folders, strays)
        check_backlinks(folders)
        check_router(folders)
    check_links(all_doc_files)
    check_coverage(files, args.allow_empty_coverage)
    check_sync_rules(all_doc_files)
    check_frontmatter_and_symbols(files)
    if args.diff is not None:
        check_diff_staleness(files, args.diff)

    if args.strict or args.check_anchors:
        check_anchors(all_doc_files)
    if args.strict or args.check_toc:
        check_toc(files)
    if args.strict or args.check_time_sensitive:
        check_time_sensitive(files)
    if args.strict or args.check_agents_budget:
        check_agents_budget(has_docs_dir)
    if args.strict or args.check_doc_budget:
        check_doc_budget(files)
    if args.strict or args.check_duplication:
        check_duplication(files)
    return emit(args, files, synced_overviews=synced)


if __name__ == "__main__":
    raise SystemExit(main())
