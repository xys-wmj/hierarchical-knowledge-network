# Release and distribution guide

This document covers publishing releases and getting the plugin into the [Obsidian Community directory](https://community.obsidian.md), which enables in-app download and automatic updates.

Official references:

- [Submit your plugin](https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin)
- [Community directory setup and claiming](https://docs.obsidian.md/Community+directory/Set+up+and+claim)
- [Submission requirements for plugins](https://docs.obsidian.md/Community+directory/Submission+requirements+for+plugins)
- [Developer policies](https://docs.obsidian.md/Community+directory/Developer+policies)

## How distribution works

- **GitHub Releases are the source of truth.** Every plugin version is a tag **without a `v` prefix** (for example `1.0.0`). The release must attach exactly these files: `main.js`, `manifest.json`, `styles.css`.
- **Obsidian Community directory.** Submission is done once through [community.obsidian.md](https://community.obsidian.md) (not a pull request to `obsidian-releases`). After the plugin is published there, users install it from **Settings → Community plugins → Browse**.
- **Updates are automatic.** Once listed, Obsidian reads `manifest.json` from the default branch and downloads the files from the GitHub Release whose tag matches its `version`. No resubmission is needed for new versions.
- **BRAT.** Users who want early builds can add `xys-wmj/hierarchical-knowledge-network` as a beta plugin; BRAT also reads GitHub Releases.
- `versions.json` maps each plugin version to the minimum Obsidian version it supports.

> The plugin ID `hierarchical-knowledge-network` is permanent in the directory. Never change it after the first submission.

## One-time repository setup

1. Replace every `xys-wmj` placeholder in the user-facing files (do not edit `scripts/verify-release.mjs`, which intentionally contains the placeholder token for its release check):
   ```bash
   sed -i 's/xys-wmj/your-github-username/g' \
     README.md README.zh-CN.md manifest.json package.json \
     SECURITY.md CODE_OF_CONDUCT.md RELEASING.md
   grep -rn "xys-wmj" --exclude-dir=node_modules --exclude-dir=.git --exclude=verify-release.mjs .
   ```
   The final `grep` should print nothing. Then verify the release metadata:

   ```bash
   node scripts/verify-release.mjs 1.0.0
   ```

2. Create a **public** GitHub repository named `hierarchical-knowledge-network`. Do not initialize it with a README, `.gitignore`, or license, because this repository already contains them.
3. Push the local repository to GitHub:
   ```bash
   git add -A
   git commit -m "chore: prepare 1.0.0 for public release"
   git remote add origin https://github.com/xys-wmj/hierarchical-knowledge-network.git
   git push -u origin main
   ```
4. In the repository settings:
   - Add a description and topics: `obsidian`, `obsidian-plugin`, `graph-view`, `knowledge-management`, `pkm`.
   - Confirm GitHub detects the MIT license (the **MIT license** badge appears on the repository page).
   - Enable **Settings → Code security → Private vulnerability reporting** (used by `SECURITY.md`).
   - Under **Settings → Actions → General → Workflow permissions**, select **Read and write permissions** so the release workflow can create releases and attestations.
   - Recommended: enable Dependabot alerts and security updates, and protect `main` by requiring the CI check before merging.
5. Make sure Actions are enabled. The CI workflow runs on the first push; wait for it to pass.

## Publishing the first release (1.0.0)

The repository is already configured for `1.0.0` in `package.json`, `manifest.json`, and `versions.json`. Do not bump the version again for the first release.

1. Make sure `CHANGELOG.md` contains the release notes.
2. Commit everything if needed, then create an annotated tag with the **exact** version and push it:
   ```bash
   git add -A
   git commit -m "chore(release): 1.0.0"   # only if there are still uncommitted changes
   git tag -a 1.0.0 -m "1.0.0"
   git push origin main
   git push origin 1.0.0
   ```
3. The **Release** workflow verifies that the tag, `package.json`, `manifest.json`, and `versions.json` agree, builds the plugin, generates an artifact attestation, and creates a **draft** GitHub release with the three required assets.
4. Open the repository on GitHub:
   - Go to **Actions** and wait for the Release workflow to finish successfully.
   - Go to **Releases**, open the draft release `1.0.0`, select **Edit** (pencil icon), add the release notes (you can copy the `1.0.0` section of `CHANGELOG.md`), then select **Publish release**.
5. Confirm the published release contains **only** `main.js`, `manifest.json`, and `styles.css`.

> If the workflow fails, fix the problem, delete the local and remote tag, and repeat. Never edit release assets by hand.
>
> If you prefer to release entirely through the GitHub website, disable the **Release** workflow first, build locally with `npm run build`, and upload `main.js`, `manifest.json`, and `styles.css` to a release tagged `1.0.0`. The automated workflow is recommended because it keeps tags, versions, source, and assets consistent.

## Submitting to the Obsidian Community directory (one-time)

Do this **after** the 1.0.0 release is published.

1. Confirm `manifest.json` on the default branch (`main`) has `"version": "1.0.0"` and the release tag is exactly `1.0.0`.
2. Sign in at <https://community.obsidian.md> with an [Obsidian account](https://obsidian.md/account/) (create one if needed).
3. Connect your GitHub account: on the community profile page, under **GitHub**, select **Connect** and authorize read-only access to your public profile. This is required to verify repository ownership.
4. In the sidebar, open **Plugins** and select **New plugin**.
5. Fill out the submission form:
   - **GitHub repository URL**: `https://github.com/xys-wmj/hierarchical-knowledge-network`
   - **Owner**: yourself (or an organization you belong to).
6. Review and agree to the [Developer policies](https://docs.obsidian.md/Community+directory/Developer+policies) and confirm that you will support the plugin or transfer/remove it if you can no longer provide support. Then select **Submit**.
7. The directory runs an automated review covering **Manifest**, **Releases**, **Source code**, and **Build verification**. Each result is an error, warning, recommendation, or pass.
   - To check before publishing a release, use **Review branch → Run preview scan** on the entry page.
   - The scanner runs the first script it finds among `build`, `build:plugin`, `compile`. This repository's `build` script runs typecheck plus the production bundle.
8. If the review reports errors, fix the repository, publish a new release with an incremented version, and let the directory re-review (or use **Request review**). Warnings do not block publication, but address them where possible.
9. Once the entry is published, the plugin appears in Obsidian's community plugin browser. Users install it from **Settings → Community plugins → Browse**, and Obsidian will pick up future releases automatically.

Requirements checked by the directory:

- [x] Public GitHub repository with `LICENSE`, `README.md`, `manifest.json`, and `versions.json` at the root.
- [x] `manifest.json`: `id` contains only lowercase letters and hyphens, does not end with `plugin`, and does not contain `obsidian`; `name` is unique and does not contain "Obsidian" or "Plugin"; `description` is at most 250 characters, ends with a period, and contains no emoji or special characters.
- [x] `fundingUrl` is present only if you accept donations (currently omitted).
- [x] Release tag exactly matches `manifest.json` `version` (no `v` prefix).
- [x] Release assets: `main.js`, `manifest.json`, `styles.css` (no zip, no extra files).
- [x] `isDesktopOnly` accurately declared (`true`); the plugin does not use Node.js or Electron APIs on mobile.
- [x] Obsidian is only a dev dependency; the bundle never includes the Obsidian API.
- [x] Open-source license (MIT) and complete author metadata.
- [x] Command IDs do not include the plugin ID (Obsidian prefixes them automatically).
- [x] No sample code, telemetry, network requests, or self-update code.

## Publishing an update (for example 1.0.1)

1. Add the changes to `CHANGELOG.md`.
2. Bump the version (`patch`, `minor`, or `major`). The `version` lifecycle script updates `manifest.json` and `versions.json` automatically:
   ```bash
   npm version patch --no-git-tag-version
   ```
   `--no-git-tag-version` is important: it prevents npm from creating a `v1.0.1` tag, which the directory rejects.
3. Commit, tag without a prefix, and push:
   ```bash
   git add package.json package-lock.json manifest.json versions.json CHANGELOG.md
   git commit -m "chore(release): 1.0.1"
   git tag -a 1.0.1 -m "1.0.1"
   git push origin main
   git push origin 1.0.1
   ```
4. The Release workflow creates a draft release for `1.0.1`. Review it, then select **Publish release**.
5. The directory periodically checks for new releases. To trigger a check immediately, open the entry page and select **... → Check for new releases**. No new submission is needed.
6. If the automated review reports errors after a release, fix the repository and publish an incremented version.

## Rules to keep auto-updates working

- Never delete or re-create a published tag, and never move a tag to a different commit.
- Never reuse a version number.
- Always update `manifest.json` and `versions.json` together (the version script does this).
- Always publish all three assets; a missing `main.js` or `manifest.json` breaks installation and updates.
- Keep `minAppVersion` at the lowest Obsidian version you actually support. If a release needs a newer app, bump it; `versions.json` lets older apps stay on their last compatible release.
- Do not rename the plugin ID in `manifest.json`. The directory identifier is permanent; changing it resets downloads and requires all users to reinstall.
- Keep `manifest.json` on the default branch accurate: the directory processes it at the branch HEAD before installation.
- Users can report security issues privately via `SECURITY.md`; publish fixes as normal releases.

## Manual and BRAT installs (for testing before listing)

**Manual install:** download `main.js`, `manifest.json`, and `styles.css` from the latest published GitHub release into:

```text
<vault>/.obsidian/plugins/hierarchical-knowledge-network/
```

Then enable the plugin in Settings → Community plugins.

**BRAT:** install the BRAT plugin, run `BRAT: Add a beta plugin for testing`, and enter `xys-wmj/hierarchical-knowledge-network`.
