import io
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

import worker


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=cwd, check=True, capture_output=True
    ).stdout.decode("utf-8").strip()


class WorkerTest(unittest.TestCase):
    """Runs against a real bare repository standing in for GitHub."""

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.remote = self.root / "remote.git"
        git(self.root, "init", "-q", "--bare", "-b", "main", str(self.remote))
        self.page = self._clone("page")
        worker.write_json(self.page / "library.json", {"version": 1, "folders": ["规范"], "items": []})
        self._page_push("init")
        self.storage = worker.Storage(self._clone("worker"))

    def _clone(self, name: str) -> Path:
        path = self.root / name
        git(self.root, "-c", "core.autocrlf=false", "clone", "-q", str(self.remote), str(path))
        for key, value in (("user.name", "t"), ("user.email", "t@t.test"), ("core.autocrlf", "false")):
            git(path, "config", key, value)
        return path

    def _page_push(self, message: str) -> None:
        git(self.page, "add", "-A")
        git(self.page, "commit", "-q", "-m", message)
        git(self.page, "push", "-q", "origin", "HEAD:main")

    def _pull(self) -> None:
        git(self.page, "fetch", "-q", "origin", "main")
        git(self.page, "reset", "-q", "--hard", "origin/main")

    def _queue(self, *files: tuple[str, list[bytes]], batch: str = "batch-1", **extra) -> list[str]:
        self._pull()
        git(self.page, "checkout", "-q", "--orphan", "tmp")
        git(self.page, "rm", "-rqf", ".")
        ids = []
        for index, (_, parts) in enumerate(files):
            job_id = f"{batch}-job{index}"
            ids.append(job_id)
            (self.page / job_id).mkdir()
            for number, data in enumerate(parts, start=1):
                (self.page / job_id / f"{number:05d}").write_bytes(data)
        git(self.page, "add", "-A")
        git(self.page, "commit", "-q", "-m", "source")
        git(self.page, "push", "-q", "origin", f"HEAD:refs/heads/upload/{batch}")
        git(self.page, "checkout", "-q", "-f", "-B", "main", "origin/main")
        git(self.page, "branch", "-q", "-D", "tmp")
        for job_id, (name, parts) in zip(ids, files):
            worker.write_json(self.page / "inbox" / f"{job_id}.json", {
                "id": job_id, "batch": batch, "filename": name, "parts": len(parts),
                "size": sum(map(len, parts)), "queued_at": "2026-01-01T00:00:00Z", **extra,
            })
        self._page_push("queue")
        return ids

    def _run(self) -> tuple[int, bool]:
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            return worker.run(self.storage)

    def _library(self) -> dict:
        self._pull()
        return json.loads((self.page / "library.json").read_text(encoding="utf-8"))

    def _branches(self) -> str:
        return git(self.remote, "branch", "--list", "upload/*")

    def test_batch_is_converted_and_source_branch_removed(self) -> None:
        self._queue(("甲.md", [b"# A", b"\nmore"]), ("乙.md", ["# 中文".encode("gb18030")]), folder="规范")
        self.assertEqual(self._run(), (0, False))
        library = self._library()
        self.assertEqual([item["name"] for item in library["items"]], ["甲", "乙"])
        self.assertEqual({item["folder"] for item in library["items"]}, {"规范"})
        first, second = library["items"]
        self.assertEqual((self.page / first["text"]["path"]).read_bytes(), b"# A\nmore\n")
        self.assertEqual((self.page / second["text"]["path"]).read_text(encoding="utf-8"), "# 中文\n")
        with zipfile.ZipFile(self.page / first["bundle"]["parts"][0]) as archive:
            self.assertEqual(archive.namelist(), ["甲.md"])
        self.assertEqual(list((self.page / "inbox").glob("*")), [])
        self.assertEqual(self._branches(), "")

    def test_failure_is_recorded_and_does_not_block_others(self) -> None:
        bad, _ = self._queue(("坏.pdf", [b"x"]), ("好.md", [b"ok"]))
        with patch.object(worker, "convert_single_pdf", side_effect=RuntimeError("MinerU 拒绝")):
            self.assertEqual(self._run(), (1, False))
        self.assertEqual([item["name"] for item in self._library()["items"]], ["好"])
        job = json.loads((self.page / "inbox" / f"{bad}.json").read_text(encoding="utf-8"))
        self.assertEqual(job["error"], "MinerU 拒绝")
        self.assertIn("upload/batch-1", self._branches())  # kept so the job can be retried
        self.assertEqual(self._run(), (0, False))  # failed jobs wait for a retry

    def test_page_edits_during_conversion_survive(self) -> None:
        self._queue(("新.md", [b"new"]))
        original = worker.convert_source

        def edit_meanwhile(source, work_dir):
            self._pull()
            library = json.loads((self.page / "library.json").read_text(encoding="utf-8"))
            library["folders"].append("图集")
            worker.write_json(self.page / "library.json", library)
            self._page_push("add folder")
            return original(source, work_dir)

        with patch.object(worker, "convert_source", side_effect=edit_meanwhile):
            self.assertEqual(self._run(), (0, False))
        library = self._library()
        self.assertEqual(library["folders"], ["规范", "图集"])
        self.assertEqual(len(library["items"]), 1)

    def test_rejected_push_is_retried_on_latest_main(self) -> None:
        calls = []

        def change() -> bool:
            calls.append(1)
            (self.storage.root / "worker.txt").write_text("w")
            if len(calls) == 1:
                self._pull()
                (self.page / "page.txt").write_text("p")
                self._page_push("page wins the race")
            return True

        with redirect_stdout(io.StringIO()), patch.object(worker.time, "sleep"):
            self.assertTrue(self.storage.publish("worker", change))
        self._pull()
        self.assertEqual(len(calls), 2)
        self.assertTrue((self.page / "page.txt").exists() and (self.page / "worker.txt").exists())

    def test_job_cancelled_while_converting_is_discarded(self) -> None:
        job_id, = self._queue(("取消.md", [b"x"]))
        original = worker.convert_source

        def cancel(source, work_dir):
            self._pull()
            (self.page / "inbox" / f"{job_id}.json").unlink()
            self._page_push("cancel")
            return original(source, work_dir)

        with patch.object(worker, "convert_source", side_effect=cancel):
            self.assertEqual(self._run(), (0, False))
        self.assertEqual(self._library()["items"], [])
        self.assertFalse((self.page / "files").exists())

    def test_replacing_keeps_id_name_and_folder(self) -> None:
        self._queue(("泵.md", [b"v1"]), folder="规范")
        self._run()
        library = self._library()
        library["items"][0]["name"] = "我的泵"
        worker.write_json(self.page / "library.json", library)
        self._page_push("rename")
        self._queue(("泵.md", [b"v2"]), batch="batch-2", replaces="泵")
        self._queue(("泵.md", [b"v3"]), batch="batch-3")
        self._run()
        items = {item["id"]: item for item in self._library()["items"]}
        self.assertEqual(set(items), {"泵", "泵-2"})
        self.assertEqual((items["泵"]["name"], items["泵"]["folder"]), ("我的泵", "规范"))
        self.assertEqual((self.page / items["泵"]["text"]["path"]).read_bytes(), b"v2\n")

    def test_incomplete_upload_and_unsafe_name_fail(self) -> None:
        self._queue(("a.md", [b"abc"]), size=99)
        self._queue(("../evil.md", [b"abc"]), batch="batch-2")
        self.assertEqual(self._run(), (2, False))
        errors = [json.loads(p.read_text(encoding="utf-8"))["error"] for p in sorted((self.page / "inbox").glob("*")) ] if not self._pull() else []
        self.assertIn("incomplete", errors[0])
        self.assertIn("Invalid filename", errors[1])

    def test_time_budget_leaves_the_rest_for_the_next_run(self) -> None:
        self._queue(("a.md", [b"a"]))
        ticks = iter([0, worker.STOP_STARTING_AFTER_SECONDS + 1])
        self.assertEqual(worker.run(self.storage, clock=lambda: next(ticks)), (0, True))


if __name__ == "__main__":
    unittest.main()
