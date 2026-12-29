import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

from package_book import package_book, package_markdown, rebase_images, strip_images


class PackageBookTest(unittest.TestCase):
    def test_strip_images_keeps_alt_text_and_other_links(self) -> None:
        text = strip_images('前 ![图1](../images/a.jpg) 后\n<img src="images/b.png" alt="泵房">\n[链接](x.md)\n')
        self.assertEqual(text, "前 图1 后\n泵房\n[链接](x.md)\n")

    def test_rebase_rewrites_local_images_only(self) -> None:
        text, paths = rebase_images(
            '![](../images/chunk-000/a.jpg)![](https://x.test/b.jpg)<img src="../images/c d.png">![](../images/../../etc)'
        )
        self.assertEqual(paths, ["chunk-000/a.jpg", "c d.png"])
        self.assertIn("![](images/chunk-000/a.jpg)", text)
        self.assertIn("https://x.test/b.jpg", text)
        self.assertIn('src="images/c d.png"', text)

    def test_chapters_follow_toc_order_and_parts_rejoin(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            book = Path(tmp) / "b"
            (book / "chapters").mkdir(parents=True)
            (book / "images").mkdir()
            (book / "images" / "a.jpg").write_bytes(b"\xff" * 500)
            (book / "images" / "unused.jpg").write_bytes(b"x")
            (book / "chapters" / "100-z.md").write_text("# Z", encoding="utf-8")
            (book / "chapters" / "99-a.md").write_text("# A\n![](../images/a.jpg)", encoding="utf-8")
            (book / "toc.json").write_text(
                json.dumps({"children": [
                    {"slug": "99-a", "children": [{"slug": "99-a", "anchor": "x"}]}, {"slug": "100-z"},
                ]}), encoding="utf-8")
            packaged = package_book(book, "书")
            self.assertEqual(packaged.text.decode(), "# A\n\n---\n\n# Z\n")
            self.assertEqual(packaged.image_count, 1)

            (book / "chapters" / "101-lost.md").write_text("lost", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "101-lost"):
                package_book(book, "书")

            split = package_markdown("![](images/a.jpg)", "书", book / "images", part_size=200)
            self.assertGreater(len(split.bundle_parts), 1)
            with zipfile.ZipFile(io.BytesIO(b"".join(split.bundle_parts))) as archive:
                self.assertEqual(sorted(archive.namelist()), ["images/a.jpg", "书.md"])


if __name__ == "__main__":
    unittest.main()
