from __future__ import annotations

import csv
import io
from datetime import datetime, timezone
from typing import Iterable, List, Sequence


def _escape_csv_cell(value: object) -> object:
    if isinstance(value, str) and value and value[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{value}"
    return value


def build_csv_bytes(headers: Sequence[str], rows: Iterable[Sequence[object]]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow([_escape_csv_cell(h) for h in headers])
    for row in rows:
        writer.writerow([_escape_csv_cell(cell) for cell in row])
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


def _pdf_escape_text(text: str) -> str:
    safe = (
        str(text)
        .encode("latin-1", "replace")
        .decode("latin-1")
        .replace("\\", "\\\\")
        .replace("(", "\\(")
        .replace(")", "\\)")
    )
    return safe


def build_pdf_bytes(
    title: str,
    subtitle: str,
    headers: Sequence[str],
    rows: Sequence[Sequence[object]],
) -> bytes:
    """Generate a standards-compliant multi-page PDF without external native deps."""
    page_width = 792  # Landscape Letter
    page_height = 612
    margin_x = 36
    usable_width = page_width - 2 * margin_x
    line_height = 14
    max_lines_per_page = 34

    def format_row(cells: Sequence[object]) -> str:
        col_count = max(1, len(headers))
        col_width = max(8, int((usable_width / 4.8) / col_count))
        parts = []
        for cell in cells:
            text = str("" if cell is None else cell).replace("\n", " ").replace("\r", " ")
            if len(text) > col_width - 1:
                text = text[: max(1, col_width - 2)] + "."
            parts.append(text.ljust(col_width))
        return " ".join(parts)

    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    content_lines: List[str] = [
        f"Report: {title}",
        subtitle,
        f"Generated: {generated_at} | Rows: {len(rows)} | Fictional/Demo Data Disclaimer",
        "-" * 118,
        format_row(headers),
        "-" * 118,
    ]
    for row in rows:
        content_lines.append(format_row(row))
    if not rows:
        content_lines.append("No matching records found.")

    pages: List[List[str]] = [
        content_lines[i : i + max_lines_per_page]
        for i in range(0, len(content_lines), max_lines_per_page)
    ]

    # Build PDF objects:
    # 1: Catalog, 2: Pages, 3: Font (Courier), then pairs of (Page, ContentStream)
    objects: List[bytes] = []
    objects.append(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")

    page_obj_nums = [4 + i * 2 for i in range(len(pages))]
    kids = " ".join(f"{n} 0 R" for n in page_obj_nums)
    objects.append(
        f"2 0 obj\n<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>\nendobj\n".encode(
            "latin-1"
        )
    )
    objects.append(
        b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n"
    )

    for idx, lines in enumerate(pages):
        page_num = 4 + idx * 2
        stream_num = page_num + 1

        cmds: List[str] = [
            "BT",
            "/F1 8.5 Tf",
            f"{margin_x} {page_height - 40} Td",
        ]
        for line_i, line in enumerate(lines):
            if line_i > 0:
                cmds.append(f"0 -{line_height} Td")
            cmds.append(f"({_pdf_escape_text(line)}) Tj")
        cmds.append("ET")
        stream_body = "\n".join(cmds).encode("latin-1")

        page_obj = (
            f"{page_num} 0 obj\n"
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {page_width} {page_height}] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {stream_num} 0 R >>\n"
            f"endobj\n"
        ).encode("latin-1")
        stream_obj = (
            f"{stream_num} 0 obj\n<< /Length {len(stream_body)} >>\nstream\n".encode("latin-1")
            + stream_body
            + b"\nendstream\nendobj\n"
        )
        objects.append(page_obj)
        objects.append(stream_obj)

    out = io.BytesIO()
    out.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: List[int] = [0]
    for obj in objects:
        offsets.append(out.tell())
        out.write(obj)

    xref_pos = out.tell()
    out.write(f"xref\n0 {len(offsets)}\n".encode("latin-1"))
    out.write(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.write(f"{off:010d} 00000 n \n".encode("latin-1"))

    out.write(
        (
            f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\n"
            f"startxref\n{xref_pos}\n%%EOF\n"
        ).encode("latin-1")
    )
    return out.getvalue()
