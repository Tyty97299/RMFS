# CI failures

One entry per failed or unusual Actions run. Newest first.

## 2026-12-31 19:28 UTC. Seed source, run 53025365054

- Workflow: `Seed source` (`.github/workflows/seed.yml`), event `workflow_dispatch`
- Branch: `main`, commit 751a362
- Failed job: `seed`, step `Commit and push source` (exit code 1)
- What failed: GitHub rejected the push. Message: `refusing to allow a GitHub App to create or update workflow .github/workflows/ios-ipa.yml without workflows permission`. The commit b3a0781 had 64 files, but none of them reached `main`.
- Cause: the push token is a GitHub App token with `contents: write` and no Workflows permission. The old source archive in the same run did contain a workflow file.
- How to fix: do not put `.github/workflows/` files in the seed archive. Add workflow files with a token that has the Workflows permission, or add them by hand in the GitHub web editor.
- Retry: run 53025521658 on commit d5fd056 (`Seed: skip workflow files during import`). That run finished later and the source files are now on `main`.

[skip ci]
