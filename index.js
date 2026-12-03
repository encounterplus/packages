// Builds dist/ for the central package repository: packages.json plus the
// package images, ready to publish to GitHub Pages.
//
// For each definition in systems/ and modules/, the build downloads the
// package's release manifest, validates it, and takes the current version and
// download URL from it. When a manifest is missing or fails validation, the
// package keeps the entry that's currently published, so a broken release
// never removes a package from the app.
//
// Usage: node index.js [--strict]
//   --strict  fail when any manifest is missing or invalid (used for pull requests)
//
// Environment:
//   BASE_URL       where dist/ will be served (default https://packages.encounter.plus/)
//   PUBLISHED_URL  the packages.json currently live (default https://packages.encounter.plus/packages.json)

import fs from 'fs'
import path from 'path'
import yaml from 'js-yaml'
import {
    compareVersions,
    resolveRecommends,
    validateDefinition,
    validateManifest,
} from './validate.js'

const BASE_URL = withTrailingSlash(process.env.BASE_URL || 'https://packages.encounter.plus/')
const PUBLISHED_URL = process.env.PUBLISHED_URL || 'https://packages.encounter.plus/packages.json'
const STRICT = process.argv.includes('--strict')
const DIST = 'dist'
const FETCH_TIMEOUT_MS = 20_000
const MAX_MANIFEST_BYTES = 1024 * 1024
const IN_ACTIONS = process.env.GITHUB_ACTIONS === 'true'

function withTrailingSlash(url) {
    return url.endsWith('/') ? url : url + '/'
}

// GitHub Actions annotations show up on the run page; locally they're plain lines.
function annotate(level, title, message) {
    if (IN_ACTIONS) {
        const clean = s => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
        console.log(`::${level} title=${clean(title)}::${clean(message)}`)
    } else {
        console.log(`${level.toUpperCase()} ${title}: ${message}`)
    }
}

function setOutput(name, value) {
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`)
}

function loadDefinitions(dir, type) {
    if (!fs.existsSync(dir)) return []

    return fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
        .map(entry => entry.name)
        .sort()
        .map(name => {
            const folder = path.join(dir, name)
            const file = path.join(folder, `${name}.yaml`)
            let definition
            let errors
            try {
                definition = yaml.load(fs.readFileSync(file, 'utf8'))
                errors = validateDefinition(definition, folder)
            } catch (error) {
                definition = {}
                errors = [error.code === 'ENOENT' ? `${name}.yaml is missing` : error.message]
            }
            return { ...definition, type, path: `${type}s/${name}`, file, errors }
        })
}

async function fetchWithTimeout(url, options = {}) {
    return fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), ...options })
}

async function fetchJson(url) {
    const response = await fetchWithTimeout(url, { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`)
    const length = Number(response.headers.get('content-length'))
    if (length > MAX_MANIFEST_BYTES) throw new Error(`${url} is larger than ${MAX_MANIFEST_BYTES} bytes`)
    const text = await response.text()
    if (text.length > MAX_MANIFEST_BYTES) throw new Error(`${url} is larger than ${MAX_MANIFEST_BYTES} bytes`)
    try {
        return JSON.parse(text)
    } catch {
        throw new Error(`${url} isn't valid JSON`)
    }
}

async function checkDownload(url) {
    const response = await fetchWithTimeout(url, { method: 'HEAD' })
    if (!response.ok) throw new Error(`download returns HTTP ${response.status}: ${url}`)
}

async function loadPublished() {
    try {
        const data = await fetchJson(PUBLISHED_URL)
        if (!Array.isArray(data)) throw new Error('not a list')
        return data
    } catch (error) {
        annotate('warning', 'Published packages unavailable', `Couldn't read ${PUBLISHED_URL}: ${error.message}`)
        return null
    }
}

// Assembles the entry the app reads. Fields from the definition always win;
// `release` holds the fields that come from a manifest (or the published entry).
function createPackage(definition, release) {
    const pkg = {
        id: definition.id,
        name: definition.name,
        type: definition.type,
        content: definition.content,
        repository: definition.repository,
        description: release.description,
        category: release.category,
        version: release.version,
        download: release.download,
    }
    if (release.compatibility) pkg.compatibility = release.compatibility
    pkg.website = definition.website ?? release.website
    pkg.authors = definition.authors ?? release.authors
    if (release.recommends && release.recommends.length > 0) pkg.recommends = release.recommends
    pkg.media = (definition.media ?? []).map(name => new URL(`assets/${definition.path}/${name}`, BASE_URL).href)
    return pkg
}

// Downloads and validates the manifest, and returns the release fields for a
// package. Throws with every problem found when the release can't be used.
async function loadRelease(definition, definitions, previous) {
    const manifest = await fetchJson(definition.package)

    const errors = validateManifest(manifest, definition)

    const fromManifest = definition.recommends === undefined
    const recommends = resolveRecommends(
        (fromManifest ? manifest.recommends : definition.recommends) ?? [],
        definition, definitions, { fromManifest })
    errors.push(...recommends.errors)

    if (errors.length === 0 && previous) {
        const order = compareVersions(manifest.version, previous.version)
        if (order < 0) {
            errors.push(`version ${manifest.version} is older than the published ${previous.version}`)
        } else if (order === 0 && manifest.download !== previous.download) {
            errors.push(`download changed without a new version (${previous.version})`)
        }
    }

    if (errors.length === 0) await checkDownload(manifest.download)

    if (errors.length > 0) throw new Error(errors.join('; '))

    return {
        description: manifest.description,
        category: manifest.category,
        version: manifest.version,
        download: manifest.download,
        compatibility: manifest.compatibility,
        website: manifest.website,
        authors: manifest.authors,
        recommends: recommends.entries,
    }
}

function copyMedia(definition) {
    const target = path.join(DIST, 'assets', definition.path)
    fs.mkdirSync(target, { recursive: true })
    for (const name of definition.media ?? []) {
        fs.copyFileSync(path.join(definition.path, name), path.join(target, name))
    }
}

function writeSummary(rows) {
    const lines = [
        `| Package | Version | Result |`,
        `| --- | --- | --- |`,
        ...rows.map(r => `| ${r.id} | ${r.version ?? '-'} | ${r.result.replace(/\|/g, '\\|')} |`),
    ]
    if (process.env.GITHUB_STEP_SUMMARY) {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Packages\n\n${lines.join('\n')}\n`)
    }
    console.log('\n' + lines.join('\n') + '\n')
}

async function main() {
    const definitions = [...loadDefinitions('systems', 'system'), ...loadDefinitions('modules', 'module')]

    // Definitions are reviewed input: any error stops the build.
    const seen = new Set()
    for (const definition of definitions) {
        if (definition.id && seen.has(definition.id)) definition.errors.push(`duplicate id "${definition.id}"`)
        seen.add(definition.id)
    }
    const invalid = definitions.filter(d => d.errors.length > 0)
    if (invalid.length > 0) {
        for (const d of invalid) {
            for (const error of d.errors) annotate('error', `Invalid definition ${d.file}`, error)
        }
        console.error(`\n${invalid.length} invalid definition(s). Nothing was built.`)
        process.exit(1)
    }

    const published = await loadPublished()
    const previousById = new Map((published ?? []).map(p => [p.id, p]))

    fs.rmSync(DIST, { recursive: true, force: true })
    fs.mkdirSync(DIST, { recursive: true })

    const packages = []
    const rows = []
    let problems = 0

    for (const definition of definitions) {
        const previous = previousById.get(definition.id)
        try {
            const release = await loadRelease(definition, definitions, previous)
            const pkg = createPackage(definition, release)
            packages.push(pkg)
            copyMedia(definition)
            const result = !previous ? 'new'
                : previous.version === pkg.version ? 'unchanged'
                : `updated from ${previous.version}`
            rows.push({ id: definition.id, version: pkg.version, result })
        } catch (error) {
            const reason = error.name === 'TimeoutError' ? 'manifest download timed out' : error.message
            if (previous) {
                // Keep what's live, refreshed with the reviewed definition.
                const recommends = definition.recommends !== undefined
                    ? resolveRecommends(definition.recommends, definition, definitions, { fromManifest: false }).entries
                    : previous.recommends
                packages.push(createPackage(definition, { ...previous, recommends }))
                copyMedia(definition)
                problems++
                annotate(STRICT ? 'error' : 'warning', `${definition.id}: kept ${previous.version}`, reason)
                rows.push({ id: definition.id, version: previous.version, result: `kept published version: ${reason}` })
            } else {
                if (STRICT) problems++
                annotate(STRICT ? 'error' : 'warning', `${definition.id}: not published`, reason)
                rows.push({ id: definition.id, version: null, result: `not published: ${reason}` })
            }
        }
    }

    writeSummary(rows)

    // Without the published list a failed manifest can't fall back, and the
    // package would silently disappear from the app.
    if (published === null && rows.some(r => r.version === null)) {
        console.error('The published packages.json is unavailable and some manifests failed, so live packages could be dropped. Nothing was built.')
        fs.rmSync(DIST, { recursive: true, force: true })
        process.exit(1)
    }

    const json = JSON.stringify(packages, null, 2)
    fs.writeFileSync(path.join(DIST, 'packages.json'), json)

    const changed = published === null || JSON.stringify(published, null, 2) !== json
    setOutput('changed', String(changed))
    setOutput('problems', String(problems))

    console.log(`${packages.length} package(s) written to ${DIST}/packages.json (${changed ? 'changed' : 'no change'} from the published list).`)

    if (STRICT && problems > 0) {
        console.error(`${problems} package(s) failed validation.`)
        process.exit(1)
    }
}

main().catch(error => {
    console.error(error)
    process.exit(1)
})
