# CI failures

Newest first. One entry per failed run: run id, UTC time, workflow, branch, failed step, what failed, how to fix.

Note: this file was lost when the repository history was reset on 2026-12-31. The first three entries below were restored from Tylian's build records.

## 2027-01-01 00:13 UTC - run 53058767250 - iOS unsigned IPA - main (02df629)

- Workflow: `iOS unsigned IPA`, job `Build unsigned RMFS.ipa` (job 164298326300), runner label `macos-15`.
- Conclusion: cancelled after 15 min 2 s, on commit 02df629 ("chore(ci): remove pass-1 transport workflow (sync.yml)"). Job `runner_id` 0, `runner_name` empty, and the job has no steps, so no step ran.
- What failed: the job was never picked up by a hosted runner, the same capacity problem as runs 53030711262 and 53036667923. Two annotations on the job. The app and the workflow did not fail. This commit only deleted `.github/workflows/sync.yml`, and the last verified green run, 53056393757 on 5ba6bd5, had already passed tests 18/18, capture, Simulator boot, the unsigned IPA and the release.
- How to fix: no code change. Re-run the workflow or push the next commit, which starts a fresh run. If macOS runners keep queueing, wait and re-run later rather than changing the workflow.

## 2026-12-31 22:58 UTC - run 53052017812 - sync - main (b17c18d)

- Workflow: `sync` (workflow_dispatch), job `sync` (job 164276472624), runner `ubuntu-26.04`.
- Failed step: `Fetch, verify, extract, commit` (step 3, exit code 1). The job ran 11 s. Checkout passed, then every later step was skipped, so nothing was committed or pushed.
- What failed: the step downloads a payload tarball from a temporary host:
  `curl -sS -L --max-time 120 -o /tmp/payload.tar.gz "https://tmpfiles.org/dl/1798756799.49d586c73f30c23f/wweXA5N0o32a/item1.tar.gz"`
  then checks it with `echo "b9e3325f..." | sha256sum -c -`. The download returned a file, but its sha256 did not match the expected hash, so `sha256sum` printed `WARNING: 1 computed checksum did NOT match` and `FAILED`, and `set -euo pipefail` stopped the step. The temp host either served an error or HTML page instead of the tarball, or the file changed after the hash was written. The commit message in the step was `feat(pass-1): item 1 - real sun, shadows, ACES tone mapping, haze, night look`.
- How to fix: do not push code through a temporary file host. Commit and push the files directly (the GitHub app or `git`), or attach the tarball to a GitHub release and download it from `https://github.com/Tyty97299/RMFS/releases/download/...`, which is stable. If a temp host stays, first check the download is a gzip file (`file /tmp/payload.tar.gz`, or `curl -sS -o /dev/null -w '%{http_code}'`) and fail with a clear message before the hash check. Re-run the step after that.

## 2026-12-31 22:17 UTC - run 53047134545 - iOS unsigned IPA - main (40bf60a)

- Workflow: `iOS unsigned IPA`, job `Build unsigned RMFS.ipa` (job 164260389765), runner `macos-15`.
- Failed step: `Capture evidence screenshots (iPhone 15 Pro viewport)` (exit code 1, annotation on workflow line 24). The whole job ran 38 s. Install web dependencies, 17/17 tests, the Vite build and the Playwright Chromium install passed. Every later step was skipped.
- What failed: `scripts/capture-screens.mjs` imports the `playwright` module (`import { chromium } from "playwright"`), but `playwright` is not in `package.json`, in dependencies or devDependencies. `npx playwright install chromium` downloads the browser only; it does not install the module that the script imports. So node stops at the import with `ERR_MODULE_NOT_FOUND: Cannot find package 'playwright'` and exits 1, before any screenshot or log. That is why the failure came about a second into the step.
- How to fix: add the module, `npm install --save-dev playwright` (free, open source), commit the updated `package.json` and `package-lock.json`, and keep `npx playwright install chromium` in the workflow after `npm ci`. Do the same for any other script that imports a package the project does not list.

## 2026-12-31 22:16 UTC - run 53047013604 - iOS unsigned IPA - main (4f9bb3b)

- Workflow: `iOS unsigned IPA`, job `Build unsigned RMFS.ipa` (job 164259987247), runner `macos-15`.
- Failed step: `Capture evidence screenshots (iPhone 15 Pro viewport)` (exit code 1, annotation on workflow line 24). The job ran 1 min 1 s. Install web dependencies, 17/17 tests, the Vite build and the Playwright Chromium install all passed. Upload and commit of the screenshots, XcodeGen, the simulator checks, Archive, IPA upload and the release were skipped.
- What failed: that step runs `node scripts/capture-screens.mjs`, but the file was not in commit 4f9bb3b. The `scripts/` folder at that commit holds only `build-airports.mjs`, `build-fleet.mjs` and `copy-cesium.mjs`, so node exits 1 because the module is missing. The workflow and the capture script were pushed as two commits.
- How to fix: commit a workflow and the script it calls in the same commit. This is already fixed: `scripts/capture-screens.mjs` arrived in 40bf60a. To stop the same failure again, add a guard step before the capture, `test -f scripts/capture-screens.mjs`, so a missing file fails with a clear message.

## 2026-12-31 21:08 UTC - run 53036667923 - iOS unsigned IPA - main (3c79025)

- Workflow: `iOS unsigned IPA`, job `Build unsigned RMFS.ipa` (job 164225888220), runner label `macos-15-arm64` (hosted).
- Conclusion: cancelled after 15 min 3 s, on commit 3c79025. No steps ran.
- What failed: the job was never picked up by a hosted runner. Annotation: "The job was not acquired by Runner of type hosted even after multiple attempts". Second annotation (notice): macOS arm64 runners can queue longer because of capacity limits.
- This is a GitHub runner capacity problem. The app and the workflow did not fail.
- How to fix: re-run the workflow, or push again to start a fresh run. No code change needed.

## 2026-12-31 20:36 UTC - run 53033341821 - iOS unsigned IPA - main (648264d)

- Workflow: `iOS unsigned IPA` (`.github/workflows/ios-ipa.yml`)
- Job: `Build unsigned RMFS.ipa` (job 164214941535), runner `macos-15-arm64`
- Failed step: `Boot smoke test in the iOS Simulator` (exit code 1, annotation on workflow line 152). It ran 20:28:38 to 20:35:38 UTC. Every step before it passed, including 17/17 tests, the web build, XcodeGen and the local HTTP server smoke test. Archive, packaging, IPA upload and release were skipped.
- What failed: the step picks an iPhone simulator, boots it, builds the app for the simulator, installs it, launches it and waits up to 90 s for the app console to print `RMFS_BOOT_OK`. It exited 1 in one of its own checks. The checks are: no iPhone simulator available, the simulator app was not built, the `RMFS.app` bundle is missing, or the boot marker was not found.
- How to fix: open the run's `xcodebuild-log` artifact (`ios/build.log`) and read the last lines. The step prints its own reason there, and the last 40 lines of `sim-console.log` when the marker is missing. If the simulator build failed, fix the Swift or project setting it names. If the marker was not found, make the app print `RMFS_BOOT_OK` early in launch (after the web view is ready), and make sure the launch does not crash on the simulator. Also useful: split the build and the launch into two steps, so a build error is not hidden behind the launch check.

## 2026-12-31 20:23 UTC - run 53030711262 - iOS unsigned IPA - main (648264d)

- Workflow: `iOS unsigned IPA`, job `Build unsigned RMFS.ipa` (job 164206296173), runner label `macos-15`
- Conclusion: cancelled after 15 min 23 s. No steps ran.
- What failed: the job was never picked up by a hosted runner. Annotation: "The job was not acquired by Runner of type hosted even after multiple attempts". Second annotation (notice): macOS arm64 runners can queue longer because of capacity limits.
- This is a GitHub runner capacity problem. The app and the workflow did not fail.
- How to fix: re-run the workflow, or push again to start a fresh run. No code change needed.

## 2026-12-31 19:36 UTC - run 53025653206 - iOS unsigned IPA - main (0ec156b)

- Failed step: `Archive unsigned app` (exit 65). Earlier steps passed, including 17/17 tests.
- What failed: `xcodebuild archive` with `-destination 'generic/platform=iOS'`, code signing off. The error text is in the run artifact `xcodebuild-log` (`ios/build.log`).
- How to fix: read the archive log, fix the build or scheme setting it names, then push again. Signing is already off, so the cause is in the project or the scheme.

## 2026-12-31 19:28 UTC - run 53025365054 - seed source - main (d5fd056)

- Failed step: push of the seed commit.
- What failed: push rejected because the GitHub App cannot write `.github/workflows/ios-ipa.yml` without the workflows permission.
- How to fix: give the App the workflows permission, or commit the workflow file from a branch where it already exists. Retry run 53025521658 passed after the fix.
