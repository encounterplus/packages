# Encounter+ Central Package Repository

The list of systems and modules users can install from inside Encounter+. It's published to GitHub Pages at <https://packages.encounter.plus>, and the app reads `packages.json` from there.

## How it works

Each package has a definition in this repository. A definition is reviewed before it's merged, and it names where the package publishes its releases. The build downloads each package's latest release manifest, validates it, and writes the current version and download URL into `packages.json`.

A GitHub Actions workflow ([.github/workflows/packages.yml](.github/workflows/packages.yml)) runs the build:

| When | What happens |
| --- | --- |
| Four times a day (every 6 hours) | Picks up new releases. Deploys only when `packages.json` changed. |
| A package repository sends a `package-released` dispatch | Same as the scheduled run, without waiting. |
| Push to `main` | Builds and deploys, so definition and image changes go live right away. |
| Pull request | Validates all definitions and manifests strictly. Never deploys. |
| Run workflow button | Builds and deploys. |

The build job's summary lists every package with its version and what happened to it.

## Adding a package

1. Create `systems/<name>/` or `modules/<name>/` with a `<name>.yaml` definition and its images.
2. Check that the package works in the app (see [Testing in the app](#testing-in-the-app)).
3. Open a pull request. The workflow validates it; merging deploys it.

```yaml
id: daggerheart                       # must match the id in the release manifest
name: Daggerheart
repository: https://github.com/encounterplus/daggerheart
package: https://github.com/encounterplus/daggerheart/releases/latest/download/manifest.json
website: https://www.daggerheart.com  # optional, otherwise taken from the manifest
authors:                              # optional, otherwise taken from the manifest
  - name: Darrington Press
  - name: Encounter+ Dev Team
    url: https://encounter.plus       # optional
media:                                # optional, files in this directory
  - banner.jpg
content: >
  The description shown in the app.
recommends:                           # optional, otherwise taken from the manifest
  - id: daggerheart-srd
    reason: Free SRD content like adversaries, domains and equipment.
```

The `package` URL should always point at the *latest* release (for GitHub, `releases/latest/download/manifest.json`), so new releases are picked up without changing the definition.

The package's release manifest must contain `id`, `version` and `download`, and can contain `type`, `description`, `category`, `compatibility`, `website`, `authors` and `recommends`.

## Validation

**Definitions** are checked on every build. Any error stops the build, and nothing is deployed:

- only the keys shown above are allowed;
- `id`, `name`, `repository`, `package` and `content` are required, and ids are unique;
- every URL is `https`, without a port or credentials;
- `package` is served from the same site as `repository`;
- each `media` entry is a `.jpg`, `.jpeg`, `.png` or `.webp` file in the package directory, at most 1 MB.

**Release manifests** come from the package's own releases and aren't reviewed, so the build only uses a release that passes all of these:

- the manifest downloads within 20 seconds, is at most 1 MB and is valid JSON;
- its `id` matches the definition, and its `type`, if given, matches the folder (`systems/` or `modules/`);
- `version` is a version number like `1.2.3`, and isn't lower than the published version;
- a release with the same version as the published one has the same `download` URL;
- `download` is an `https` URL on the same site as `repository`, and responds successfully;
- `compatibility` values, `description`, `category`, `website` and `authors` have the expected types;
- recommendations either name a package defined in this repository (its reviewed manifest URL is used) or have a manifest on the same site as `repository`.

"The same site" means the same owner on GitHub, GitLab, Codeberg and Bitbucket (`https://github.com/encounterplus/…`), and the same host anywhere else.

When a release fails, the package **keeps the version that's currently published**, and the run fails so GitHub sends a notification. A broken or tampered release never removes a package from the app or replaces a good version. A new package whose release fails is left out until its release is fixed (in pull requests, that fails the check).

If the published `packages.json` can't be read and any release fails, nothing is built, because the package couldn't fall back to its published entry.

## Local development

Requires Node.js 22 or later.

```sh
npm ci          # install dependencies
npm test        # unit tests for the validation rules
npm run build   # build dist/ the way the scheduled run does
npm run check   # build with strict validation, the way pull requests do
```

### Testing in the app

To point a development build of the app at your machine, build with your address as the base URL and serve `dist/`:

```sh
BASE_URL=http://<your-mac-address>:8080/ npm run build
npm run serve   # serves dist/ on port 8080
```

## Deployment setup

GitHub Pages must use **Settings > Pages > Source: GitHub Actions**. The custom domain `packages.encounter.plus` is set in the same settings page, so no `CNAME` file is needed.

GitHub turns off scheduled workflows in public repositories after 60 days without activity. The workflow re-enables itself on each scheduled run to prevent that. If it's turned off anyway, re-enable it under **Actions > Packages**.

### Publishing releases immediately

A package repository you control can trigger a build as soon as it publishes a release, instead of waiting up to 6 hours for the next scheduled run. Add a step to its release workflow, with a fine-grained token that has *Contents: write* access to this repository stored as a secret:

```yaml
- run: gh api repos/encounterplus/packages/dispatches -f event_type=package-released
  env:
    GH_TOKEN: ${{ secrets.PACKAGES_DISPATCH_TOKEN }}
```
