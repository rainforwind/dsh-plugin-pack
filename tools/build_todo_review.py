#!/usr/bin/env python3
"""Render TODO.md into the reviewable docs/architecture/review/todo-review.html."""
from __future__ import annotations

import html
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "TODO.md"
OUT = ROOT / "docs/architecture/review/todo-review.html"


def inline(text: str) -> str:
    text = html.escape(text)
    codes: list[str] = []

    def keep_code(match: re.Match) -> str:
        codes.append("<code>" + match.group(1) + "</code>")
        return f"\x00CODE{len(codes) - 1}\x00"

    text = re.sub(r"`([^`]+)`", keep_code, text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", text)
    for i, code in enumerate(codes):
        text = text.replace(f"\x00CODE{i}\x00", code)
    return text


lines = SRC.read_text(encoding="utf-8").splitlines()
blocks: list[str] = []
i = 0
while i < len(lines):
    line = lines[i]
    if line.startswith("```"):
        lang = line[3:].strip()
        i += 1
        buf: list[str] = []
        while i < len(lines) and not lines[i].startswith("```"):
            buf.append(lines[i])
            i += 1
        i += 1
        blocks.append(
            '<pre class="code" data-lang="' + html.escape(lang) + '"><code>'
            + html.escape("\n".join(buf)) + "</code></pre>"
        )
        continue

    heading = re.match(r"^(#{1,4}) (.*)$", line)
    if heading:
        level = len(heading.group(1))
        blocks.append(f"<h{level}>{inline(heading.group(2).strip())}</h{level}>")
        i += 1
        continue

    todo = re.match(r"^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$", line)
    if todo:
        checked = todo.group(2).lower() == "x"
        tick = "☑" if checked else "☐"
        blocks.append(
            f'<p class="todo" data-done="{"true" if checked else "false"}">'
            f'<span aria-hidden="true">{tick}</span> {inline(todo.group(3))}</p>'
        )
        i += 1
        continue

    bullet = re.match(r"^(\s*)[-*]\s+(.*)$", line)
    if bullet:
        indent = len(bullet.group(1))
        blocks.append(
            f'<p class="bullet" style="margin-left:{min(indent, 8)}px">• '
            f'{inline(bullet.group(2))}</p>'
        )
        i += 1
        continue

    if line.strip() in ("---", "***", "___"):
        blocks.append("<hr>")
        i += 1
        continue

    if not line.strip():
        i += 1
        continue

    buf = [line.strip()]
    i += 1
    while i < len(lines) and lines[i].strip() and not lines[i].startswith("```"):
        nxt = lines[i]
        if re.match(r"^(#{1,4}) ", nxt) or re.match(r"^\s*[-*]\s+", nxt):
            break
        buf.append(nxt.strip())
        i += 1
    blocks.append("<p>" + inline(" ".join(buf)) + "</p>")

CSS = r"""
:root{--bg:#f5f7fb;--panel:#fff;--ink:#172033;--dim:#64748b;--line:#dce3ed;--hair:#ecf0f6;--accent:#1d6bd8;--accent-soft:#e9f1ff;--code:#f3f5f9;--codeink:#1e3a5f;--green:#0b7c5a}
@media(prefers-color-scheme:dark){:root{--bg:#0d131e;--panel:#151e2d;--ink:#e8eef8;--dim:#94a5ba;--line:#2b3a4e;--hair:#243044;--accent:#7db4ff;--accent-soft:#172a44;--code:#1b2638;--codeink:#b9d7ff;--green:#4cd4a5}}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.68 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Noto Sans SC",sans-serif}
a{color:var(--accent);text-decoration:none}.top{display:flex;gap:12px;align-items:center;padding:10px 22px;border-bottom:1px solid var(--hair);background:var(--bg)}
.top .brand{font-weight:700;white-space:nowrap}.top .crumbs{color:var(--dim);font-size:12px}.top .spacer{flex:1}.top .pill{font-size:11px;padding:3px 9px;border-radius:99px;background:var(--accent-soft);color:var(--accent);white-space:nowrap}
.topbtn{display:inline-flex;align-items:center;border:1px solid var(--line);border-radius:8px;padding:5px 10px;font-size:12px;color:var(--ink);background:var(--panel);white-space:nowrap}
.hero{padding:34px 22px 10px;max-width:980px;margin:auto}.hero .kicker{font-size:12px;color:var(--accent);text-transform:uppercase;letter-spacing:.12em;font-weight:700}.hero h1{font-size:clamp(27px,5vw,40px);line-height:1.15;margin:8px 0 12px}.hero p.lead{color:var(--dim);font-size:15px;max-width:760px;margin:0 0 8px}
.wrap{max-width:980px;margin:0 auto;padding:8px 22px 70px}.doc{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:22px clamp(16px,3vw,36px);box-shadow:0 4px 24px rgba(20,40,70,.05)}
.doc h1{margin-top:0;font-size:29px}.doc h2{font-size:22px;margin:34px 0 10px;padding-top:10px;border-top:1px solid var(--hair)}.doc h3{font-size:17px;margin:22px 0 8px}.doc h4{margin:16px 0 6px}
.doc p{margin:9px 0}.doc .todo{display:flex;gap:9px;align-items:flex-start;margin:4px 0;padding:5px 8px;border-radius:8px;background:color-mix(in srgb,var(--hair) 50%,transparent)}.doc .todo[data-done=true]{color:var(--dim);background:transparent}.doc .todo[data-done=true] span:first-child{color:var(--green)}.doc .bullet{margin:4px 0;padding-left:12px}
.doc code{background:var(--code);color:var(--codeink);border-radius:5px;padding:1px 5px;font:.9em ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}.doc pre.code{background:var(--code);border:1px solid var(--hair);border-radius:10px;padding:12px 14px;overflow:auto;line-height:1.55;font-size:12px}.doc pre.code code{background:none;padding:0;color:var(--codeink);white-space:pre}
.doc blockquote{margin:12px 0;padding:10px 14px;background:var(--accent-soft);border-left:3px solid var(--accent);border-radius:0 8px 8px 0}
.foot{color:var(--dim);font-size:12px;margin-top:16px}.foot code{font-size:11px}
@media(max-width:700px){body{font-size:14px}.hero{padding:24px 14px 8px}.wrap{padding:6px 14px 54px}.doc{padding:16px}.doc h2{font-size:19px}.doc h3{font-size:16px}.top{padding:8px 12px}.top .crumbs{display:none}}
"""

page = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>dsh-doc-review 多项目适配 TODO</title>
<style>{CSS}</style>
</head>
<body>
<div class="top"><span class="brand">dsh-plugin-pack · TODO review</span><span class="crumbs">/ TODO.md</span><span class="spacer"></span><a class="topbtn" href="../../../TODO.md">Markdown 原稿</a><span class="pill">试验文档</span></div>
<header class="hero">
  <div class="kicker">Doc review pilot · 2026-12-26</div>
  <h1>dsh-doc-review 多项目适配 TODO</h1>
  <p class="lead">把「文档 Review」从单一文档下拉扩到「项目 → 文档」两级；这个 TODO 自己就是 dsh-plugin-pack 项目下的第一份试验文档。</p>
</header>
<main class="wrap">
<article class="doc">
{DOC}
</article>
<div class="foot">由 <code>TODO.md</code> 经 <code>tools/build_todo_review.py</code> 生成。notes: <code>docs/reviews/todo.json</code>；在 DSH「文档 Review → dsh-plugin-pack → 这个文档」里选中文字加批注。</div>
</main>
</body>
</html>
"""

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(page.replace("{CSS}", CSS).replace("{DOC}", "\n".join(blocks)), encoding="utf-8")
print(f"wrote {OUT} ({len(page):,} template chars; {len(blocks)} blocks)")
