"""Turn a converted book directory into the two files people download.

``text.md``   merged Markdown with every image reference removed
``bundle``    a ZIP holding the merged Markdown plus the images it references,
              cut into parts that stay under GitHub's per-file limit
"""

from __future__ import annotations

import io
import json
import re
import zipfile
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote

BUNDLE_PART_SIZE = 45 * 1024 * 1024
CHAPTER_SEPARATOR = "\n\n---\n\n"

_MARKDOWN_IMAGE_RE = re.compile(
    r"!\[([^\]]*)\]\(\s*(<[^>\n]*>|(?:\\.|[^()\s\n]|\([^()\n]*\))+)([^)\n]*)\)"
)
_HTML_IMAGE_RE = re.compile(r"<img\b[^>]*\bsrc\s*=\s*([\"'])(.*?)\1[^>]*>", re.IGNORECASE)
_HTML_ALT_RE = re.compile(r"\balt\s*=\s*([\"'])(.*?)\1", re.IGNORECASE)
_LOCAL_IMAGE_RE = re.compile(r"^(?:\.\./|\./)*images/(.+)$", re.IGNORECASE)


@dataclass
class PackagedBook:
    text: bytes
    bundle_parts: list[bytes]
    image_count: int

    @property
    def bundle_size(self) -> int:
        return sum(len(part) for part in self.bundle_parts)


def _local_image_path(source: str) -> str | None:
    """Return the path below images/, or None for remote and unsafe references."""
    value = source.strip().strip("<>").replace("\\", "/")
    value = unquote(re.split(r"[?#]", value, maxsplit=1)[0])
    match = _LOCAL_IMAGE_RE.match(value)
    if not match:
        return None
    relative = match.group(1)
    if any(segment in {"", ".", ".."} for segment in relative.split("/")):
        return None
    return relative


def strip_images(markdown: str) -> str:
    """Drop image syntax, keeping alt text where there is any."""
    def _alt(match: re.Match[str]) -> str:
        alt = _HTML_ALT_RE.search(match.group(0))
        return alt.group(2).strip() if alt else ""

    text = _MARKDOWN_IMAGE_RE.sub(lambda match: match.group(1).strip(), markdown)
    text = _HTML_IMAGE_RE.sub(_alt, text)
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.rstrip() + "\n"


def rebase_images(markdown: str) -> tuple[str, list[str]]:
    """Point image references at ``images/...`` and list the files they need."""
    paths: dict[str, None] = {}

    def _markdown(match: re.Match[str]) -> str:
        path = _local_image_path(match.group(2))
        if path is None:
            return match.group(0)
        paths[path] = None
        target = f"images/{path}"
        if re.search(r"[\s()]", target):
            target = f"<{target}>"
        return f"![{match.group(1)}]({target}{match.group(3)})"

    def _html(match: re.Match[str]) -> str:
        path = _local_image_path(match.group(2))
        if path is None:
            return match.group(0)
        paths[path] = None
        quote = match.group(1)
        return match.group(0).replace(
            f"{quote}{match.group(2)}{quote}", f"{quote}images/{path}{quote}"
        )

    text = _MARKDOWN_IMAGE_RE.sub(_markdown, markdown)
    text = _HTML_IMAGE_RE.sub(_html, text)
    return text, list(paths)


def merge_chapters(book_dir: Path) -> str:
    """Join chapter files in table-of-contents order."""
    toc = json.loads((book_dir / "toc.json").read_text(encoding="utf-8"))
    slugs: dict[str, None] = {}

    def _walk(nodes: list[dict]) -> None:
        for node in nodes:
            slug = node.get("slug")
            if slug and (book_dir / "chapters" / f"{slug}.md").is_file():
                slugs[slug] = None
            _walk(node.get("children") or [])

    _walk(toc.get("children") or [])
    on_disk = {path.stem for path in (book_dir / "chapters").glob("*.md")}
    missing = on_disk - set(slugs)
    if missing:
        raise ValueError(f"Chapters missing from toc.json: {', '.join(sorted(missing))}")
    parts = [
        (book_dir / "chapters" / f"{slug}.md").read_text(encoding="utf-8").strip()
        for slug in slugs
    ]
    merged = CHAPTER_SEPARATOR.join(part for part in parts if part)
    if not merged:
        raise ValueError("The conversion produced no text.")
    return merged + "\n"


def _split(data: bytes, size: int) -> list[bytes]:
    return [data[offset:offset + size] for offset in range(0, len(data), size)]


def package_markdown(
    markdown: str,
    title: str,
    images_dir: Path | None = None,
    *,
    part_size: int = BUNDLE_PART_SIZE,
) -> PackagedBook:
    """Build both downloads from merged Markdown."""
    full, image_paths = rebase_images(markdown)
    buffer = io.BytesIO()
    image_count = 0
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(f"{title}.md", full, compress_type=zipfile.ZIP_DEFLATED)
        for path in image_paths:
            source = images_dir / path if images_dir else None
            if source is None or not source.is_file():
                print(f"  Warning: referenced image is missing: {path}")
                continue
            archive.write(source, f"images/{path}", compress_type=zipfile.ZIP_STORED)
            image_count += 1
    return PackagedBook(
        text=strip_images(markdown).encode("utf-8"),
        bundle_parts=_split(buffer.getvalue(), part_size),
        image_count=image_count,
    )


def package_book(book_dir: Path, title: str) -> PackagedBook:
    return package_markdown(merge_chapters(book_dir), title, book_dir / "images")
