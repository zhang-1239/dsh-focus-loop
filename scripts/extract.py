"""Extract plain text from a DOCX or PDF file.

Called by the focus-loop Host half:

    python extract.py <input> <output.json>

Writes {"kind": "...", "text": "...", "pages": n?, "warning": "..."} and exits 0
even for a readable-but-empty file, so the Host can tell "no text layer" apart
from "the tool failed".
"""
import json
import os
import sys


def docx_text(path):
    from docx import Document

    document = Document(path)
    blocks = []
    for paragraph in document.paragraphs:
        text = paragraph.text.strip()
        if text:
            blocks.append(text)
    for table in document.tables:
        for row in table.rows:
            cells = [cell.text.strip() for cell in row.cells if cell.text.strip()]
            if cells:
                blocks.append(" | ".join(cells))
    return "\n".join(blocks), {}


def pdf_text(path):
    from pypdf import PdfReader

    reader = PdfReader(path)
    parts = []
    for index, page in enumerate(reader.pages, start=1):
        try:
            text = page.extract_text() or ""
        except Exception:  # noqa: BLE001
            text = ""
        parts.append("[[p%d]]\n%s" % (index, text))
    joined = "\n".join(parts)
    return joined, {"pages": len(reader.pages)}


def main():
    if len(sys.argv) < 3:
        print("usage: extract.py <input> <output.json>", file=sys.stderr)
        return 2
    source, target = sys.argv[1], sys.argv[2]
    ext = os.path.splitext(source)[1].lower().lstrip(".")
    result = {"kind": ext, "text": ""}
    try:
        if ext in ("txt", "md", "markdown", "csv"):
            with open(source, "r", encoding="utf-8", errors="replace") as handle:
                result["text"] = handle.read()
        elif ext == "docx":
            result["text"], extra = docx_text(source)
            result.update(extra)
        elif ext == "pdf":
            result["text"], extra = pdf_text(source)
            result.update(extra)
        else:
            result["warning"] = "unsupported-extension"
    except Exception as exc:  # noqa: BLE001
        result["warning"] = "%s: %s" % (type(exc).__name__, str(exc)[:300])

    text = result.get("text") or ""
    if result.get("warning") is None and len(text.strip()) == 0:
        result["warning"] = "no-text-layer"
    result["chars"] = len(text)
    with open(target, "w", encoding="utf-8") as handle:
        json.dump(result, handle, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
