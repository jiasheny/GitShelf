#!/usr/bin/env python3
"""Convert everything queued in the storage repository, one file at a time.

Storage repository layout:
  library.json                 folders and finished files (the page edits it too)
  inbox/{job}.json             one queued upload; ``error`` is set when it failed
  files/{id}/text.md           Markdown without images
  files/{id}/bundle.NNN        ZIP parts: Markdown with images
  branch upload/{batch}        source bytes, removed once every job of it is done

Each result is pushed as soon as it is ready. Every push re-applies its change on
top of the latest main, because the page renames, moves and deletes meanwhile.

Usage: python scripts/worker.py --storage PATH
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

try:
    from .convert import convert_single_docx, convert_single_pdf, generate_book_id
    from .package_book import PackagedBook, package_book, package_markdown
except ImportError:
    from convert import convert_single_docx, convert_single_pdf, generate_book_id
    from package_book import PackagedBook, package_book, package_markdown

ACCEPTED_EXTENSIONS = {".pdf", ".epub", ".docx", ".md"}
TOKEN_RE = re.compile(r"^[a-z0-9-]{6,64}$")
MAX_PUSH_ATTEMPTS = 6
# Leave room for the last file before the Actions job limit (350 minutes).
STOP_STARTING_AFTER_SECONDS = 3 * 60 * 60


def utc_now() -> str:
    return datetime.now(tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def read_json(path: Path, default: dict) -> dict:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


class Storage:
    """Git checkout of the storage repository."""

    def __init__(self, root: Path):
        self.root = root.resolve()

    def git(self, *args: str, check: bool = True) -> subprocess.CompletedProcess[bytes]:
        result = subprocess.run(["git", *args], cwd=self.root, capture_output=True)
        if check and result.returncode != 0:
            detail = result.stderr.decode("utf-8", "replace").strip()
            raise RuntimeError(f"git {args[0]} failed: {detail}")
        return result

    def sync(self) -> None:
        self.git("fetch", "--depth=1", "origin", "+refs/heads/main:refs/remotes/origin/main")
        self.git("reset", "--hard", "refs/remotes/origin/main")
        self.git("clean", "-fdq")

    def publish(self, message: str, change: Callable[[], bool]) -> bool:
        """Apply *change* to the latest main and push. False when it declines."""
        for attempt in range(1, MAX_PUSH_ATTEMPTS + 1):
            self.sync()
            if not change():
                return False
            self.git("add", "-A")
            if self.git("diff", "--cached", "--quiet", check=False).returncode == 0:
                return True
            self.git("commit", "-q", "-m", message)
            pushed = self.git("push", "-q", "origin", "HEAD:refs/heads/main", check=False)
            if pushed.returncode == 0:
                return True
            print(f"  Push attempt {attempt} was rejected; retrying on the latest main.")
            time.sleep(attempt)
        detail = pushed.stderr.decode("utf-8", "replace").strip()
        raise RuntimeError(f"Could not push after {MAX_PUSH_ATTEMPTS} attempts: {detail}")

    # --- Jobs ---
    def job_path(self, job_id: str) -> Path:
        return self.root / "inbox" / f"{job_id}.json"

    def jobs(self) -> list[dict]:
        inbox = self.root / "inbox"
        jobs = [read_json(path, {}) for path in sorted(inbox.glob("*.json"))] if inbox.is_dir() else []
        return sorted(jobs, key=lambda job: (job.get("queued_at", ""), job.get("id", "")))

    def fetch_source(self, job: dict, target: Path) -> None:
        """Rebuild the uploaded file from its parts."""
        self.git("fetch", "--depth=1", "origin", f"refs/heads/upload/{job['batch']}")
        with target.open("wb") as output:
            for number in range(1, int(job["parts"]) + 1):
                part = self.git("cat-file", "blob", f"FETCH_HEAD:{job['id']}/{number:05d}")
                output.write(part.stdout)
        if target.stat().st_size != job["size"]:
            raise ValueError(
                f"Upload is incomplete: expected {job['size']} bytes, got {target.stat().st_size}."
            )

    def drop_batch_if_done(self, batch: str) -> None:
        if any(job.get("batch") == batch for job in self.jobs()):
            return
        self.git("push", "-q", "origin", f":refs/heads/upload/{batch}", check=False)


def validate_job(job: dict) -> None:
    for key in ("id", "batch"):
        if not TOKEN_RE.match(str(job.get(key, ""))):
            raise ValueError(f"Invalid job {key}.")
    name = job.get("filename")
    if not isinstance(name, str) or Path(name).name != name or "\\" in name:
        raise ValueError("Invalid filename.")
    if Path(name).suffix.lower() not in ACCEPTED_EXTENSIONS:
        raise ValueError(f"Unsupported file type: {name}")


def _ebook_convert() -> str:
    """Locate Calibre, installing it on the Actions runner only when an EPUB needs it."""
    binary = shutil.which("ebook-convert")
    if not binary and os.environ.get("GITHUB_ACTIONS") == "true":
        subprocess.run(["sudo", "apt-get", "update", "-q"], check=True)
        subprocess.run(
            ["sudo", "apt-get", "install", "-y", "-q", "calibre", "fonts-noto-cjk"], check=True
        )
        binary = shutil.which("ebook-convert")
    if not binary:
        raise RuntimeError("Calibre's ebook-convert is required for EPUB files.")
    return binary


def read_markdown(path: Path) -> str:
    """Decode a Markdown file, allowing for the GBK files Chinese Windows tools write."""
    data = path.read_bytes()
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("gb18030")


def convert_source(source: Path, work_dir: Path) -> tuple[PackagedBook, dict]:
    """Convert one source file. Returns the downloads and facts about them."""
    title, suffix = source.stem, source.suffix.lower()
    if suffix == ".md":
        return package_markdown(read_markdown(source), title), {}

    books_dir = work_dir / "out" / "books"
    if suffix == ".docx":
        convert_single_docx(source, books_dir)
    elif suffix == ".epub":
        pdf = work_dir / "epub" / f"{title}.pdf"
        pdf.parent.mkdir()
        result = subprocess.run(
            [_ebook_convert(), str(source), str(pdf)], capture_output=True, text=True
        )
        if result.returncode != 0 or not pdf.exists():
            lines = (result.stderr or result.stdout or "").strip().splitlines()
            raise RuntimeError(f"Calibre could not read this EPUB: {lines[-1] if lines else 'no output'}")
        convert_single_pdf(pdf, books_dir, source_name=source.name)
    else:
        convert_single_pdf(source, books_dir)

    book_dir = next(path for path in books_dir.iterdir() if path.is_dir())
    meta = read_json(book_dir / "meta.json", {})
    facts = {"pages": meta.get("page_count") or None, "ocr": bool(meta.get("ocr_used"))}
    return package_book(book_dir, title), facts


def unique_id(filename: str, taken: set[str]) -> str:
    base = generate_book_id(Path(filename))
    candidate, index = base, 2
    while candidate in taken:
        candidate = f"{base}-{index}"
        index += 1
    return candidate


def store_item(
    storage: Storage,
    packaged: PackagedBook,
    *,
    filename: str,
    source_size: int | None,
    folder: str = "",
    replaces: str | None = None,
    item_id: str | None = None,
    facts: dict | None = None,
    created_at: str | None = None,
) -> dict:
    """Write the downloads and the library entry into the working tree."""
    library_path = storage.root / "library.json"
    library = read_json(library_path, {"version": 1, "folders": [], "items": []})
    previous = next((item for item in library["items"] if item["id"] == replaces), None)
    taken = {item["id"] for item in library["items"]}
    new_id = previous["id"] if previous else item_id or unique_id(filename, taken)

    target = storage.root / "files" / new_id
    shutil.rmtree(target, ignore_errors=True)
    target.mkdir(parents=True)
    (target / "text.md").write_bytes(packaged.text)
    parts = []
    for number, data in enumerate(packaged.bundle_parts, start=1):
        path = target / f"bundle.{number:03d}"
        path.write_bytes(data)
        parts.append(path.relative_to(storage.root).as_posix())

    now = utc_now()
    folder = previous["folder"] if previous else folder
    item = {
        "id": new_id,
        "name": previous["name"] if previous else Path(filename).stem,
        "source": filename,
        "source_size": source_size,
        "folder": folder if folder in library["folders"] else "",
        "pages": None,
        "ocr": False,
        **(facts or {}),
        "images": packaged.image_count,
        "text": {"path": f"files/{new_id}/text.md", "size": len(packaged.text)},
        "bundle": {"parts": parts, "size": packaged.bundle_size},
        "created_at": (previous or {}).get("created_at") or created_at or now,
        "updated_at": created_at or now,
    }
    library["items"] = [entry for entry in library["items"] if entry["id"] != new_id] + [item]
    write_json(library_path, library)
    return item


def process_job(storage: Storage, job: dict) -> bool:
    """Convert one job and publish the outcome. Returns whether it succeeded."""
    job_id = job["id"]
    print(f"::group::{job.get('filename', job_id)}")

    def _start() -> bool:
        current = read_json(storage.job_path(job_id), {})
        if not current:
            return False
        write_json(storage.job_path(job_id), {**current, "started_at": utc_now()})
        return True

    def _finish() -> bool:
        if not storage.job_path(job_id).exists():
            return False
        storage.job_path(job_id).unlink()
        store_item(
            storage,
            packaged,
            filename=job["filename"],
            source_size=job["size"],
            folder=job.get("folder") or "",
            replaces=job.get("replaces"),
            facts=facts,
        )
        return True

    def _fail() -> bool:
        current = read_json(storage.job_path(job_id), {})
        if not current:
            return False
        write_json(
            storage.job_path(job_id), {**current, "error": message, "failed_at": utc_now()}
        )
        return True

    try:
        try:
            validate_job(job)
            if not storage.publish(f"start: {job['filename']}", _start):
                print("Cancelled before it started.")
                return True
            with tempfile.TemporaryDirectory(prefix="gitshelf_") as tmp:
                work_dir = Path(tmp)
                source_dir = work_dir / "source"
                source_dir.mkdir()
                source = source_dir / job["filename"]
                storage.fetch_source(job, source)
                packaged, facts = convert_source(source, work_dir)
        except Exception as exc:
            message = str(exc)[:500] or type(exc).__name__
            print(f"FAILED: {message}", file=sys.stderr)
            storage.publish(f"failed: {job.get('filename', job_id)}", _fail)
            return False
        if storage.publish(f"add: {job['filename']}", _finish):
            print("Published.")
        else:
            print("Cancelled while converting; result discarded.")
        storage.drop_batch_if_done(job["batch"])
        return True
    finally:
        print("::endgroup::")


def run(storage: Storage, *, clock: Callable[[], float] = time.monotonic) -> tuple[int, bool]:
    """Work through the queue. Returns (failures, whether jobs were left over)."""
    started, failed, seen = clock(), 0, set()
    while True:
        storage.sync()
        waiting = [job for job in storage.jobs() if job.get("id") and not job.get("error")]
        # A retry gets a new queued_at, so it counts as new work even in this run.
        job = next((j for j in waiting if (j["id"], j.get("queued_at")) not in seen), None)
        if job is None:
            return failed, False
        if clock() - started > STOP_STARTING_AFTER_SECONDS:
            return failed, True
        seen.add((job["id"], job.get("queued_at")))
        failed += not process_job(storage, job)


def main() -> None:
    parser = argparse.ArgumentParser(description="Convert queued uploads.")
    parser.add_argument("--storage", type=Path, required=True)
    args = parser.parse_args()
    failed, leftover = run(Storage(args.storage))
    if output := os.environ.get("GITHUB_OUTPUT"):
        with open(output, "a", encoding="utf-8") as handle:
            handle.write(f"leftover={'true' if leftover else 'false'}\n")
    print(f"Queue finished: {failed} failed, leftover={leftover}")


if __name__ == "__main__":
    main()
