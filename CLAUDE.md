# CLAUDE.md

GitShelf is a file manager on GitHub Pages: batch-upload PDF/EPUB/DOCX/MD, convert to Markdown with MinerU, batch-download. There is no reader and no server. The interface is in Chinese.

## Two repositories

- **This one (public):** the page (`src/`), the conversion scripts (`scripts/`) and the seed for the storage repository (`storage/`). Never commit user files or conversion results here.
- **`gitshelf-files` (private):** all data plus `convert.yml`, which checks out `scripts/` from this repository's `main`. A change to `storage/.github/workflows/convert.yml` must also be copied there by hand.

## Data contract (storage repository)

| Path | Content | Written by |
|------|---------|-----------|
| `library.json` | `{ version, folders: [name], items: [...] }`; item shape is in `store_item` (`scripts/worker.py`) | page and worker |
| `inbox/{job}.json` | queued upload; `started_at` while converting, `error` after a failure | page and worker |
| `files/{id}/text.md` | Markdown without images | worker |
| `files/{id}/bundle.NNN` | parts of one ZIP: Markdown plus `images/` | worker |
| branch `upload/{batch}` | source parts at `{job}/{00001}`; orphan commit, deleted when its jobs are gone | page creates |

Both sides write `main` at the same time. Never write a file computed from stale state: go through `commitChange` (`src/lib/github.js`) or `Storage.publish` (`scripts/worker.py`), which re-apply the change to the newest commit when a push is rejected.

## Commands

```bash
npm run dev
npm run build   # to dist/
npm test
python -m unittest discover -s tests/scripts
```

`tests/fakeGithub.js` is an in-memory GitHub API. Tests use it, and it can be installed in the dev page to try the interface without a real token.

## Conventions

- Commits: `type(scope): summary`, scopes `page`, `pipeline`, `actions`.
- Preact, not React. Colors only through the CSS variables in `src/style.css`, with values for light and dark.
- Errors must reach the user; no silent fallbacks.
- The GitHub token goes only to `api.github.com`, and to `localStorage` only when the user ticks the box. `MINERU_TOKEN` exists only as a secret of the storage repository.
