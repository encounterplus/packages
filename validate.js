// Validation rules for package definitions (the YAML files in this repository)
// and for release manifests (the manifest.json each package publishes).
//
// Definitions are reviewed before they're merged, so they're trusted. Manifests
// are downloaded on every build and published without review, so everything
// taken from them is checked here first.

import fs from 'fs'
import path from 'path'

export const DEFINITION_KEYS = ['id', 'name', 'repository', 'package', 'website', 'authors', 'media', 'content', 'recommends']
export const PACKAGE_TYPES = ['system', 'module']
export const MEDIA_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp']
export const MAX_MEDIA_BYTES = 1024 * 1024

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const VERSION_PATTERN = /^\d+(\.\d+){0,3}([-+][0-9A-Za-z.+-]+)?$/

// Hosts shared by many owners, where the first path segment names the owner.
// On these hosts "the same site" means the same owner, not the whole host.
const SHARED_HOSTS = ['github.com', 'gitlab.com', 'codeberg.org', 'bitbucket.org']

/** Returns the parsed URL if `value` is a plain https URL, otherwise null. */
export function parseHttpsUrl(value) {
    if (typeof value !== 'string') return null
    let url
    try {
        url = new URL(value)
    } catch {
        return null
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
    return url
}

/**
 * Returns the site a URL belongs to: `https://github.com/<owner>/` on shared
 * hosts, `https://<host>/` elsewhere. Null when the URL isn't a plain https URL.
 */
export function siteOf(value) {
    const url = parseHttpsUrl(value)
    if (!url) return null
    const host = url.hostname.toLowerCase()
    if (SHARED_HOSTS.includes(host)) {
        const owner = url.pathname.split('/')[1]
        if (!owner) return null
        return `https://${host}/${owner.toLowerCase()}/`
    }
    return `https://${host}/`
}

/** True when `value` is served from the same site as the package repository. */
export function isSameSite(value, repository) {
    const site = siteOf(value)
    return site !== null && site === siteOf(repository)
}

/** Compares the numeric part of two versions: negative, zero or positive. */
export function compareVersions(a, b) {
    const parts = v => String(v).split(/[-+]/)[0].split('.').map(Number)
    const pa = parts(a)
    const pb = parts(b)
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
        if (diff !== 0) return diff
    }
    return 0
}

export function isValidVersion(value) {
    return typeof value === 'string' && VERSION_PATTERN.test(value)
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function checkText(errors, label, value, { required = false, max = 2000 } = {}) {
    if (value === undefined || value === null) {
        if (required) errors.push(`${label} is missing`)
        return
    }
    if (typeof value !== 'string' || value.trim() === '') {
        errors.push(`${label} must be a non-empty string`)
    } else if (value.length > max) {
        errors.push(`${label} is longer than ${max} characters`)
    }
}

function checkHttpsUrl(errors, label, value, { required = false } = {}) {
    if (value === undefined || value === null) {
        if (required) errors.push(`${label} is missing`)
        return
    }
    if (!parseHttpsUrl(value)) errors.push(`${label} must be an https URL: ${value}`)
}

export function validateAuthors(authors, label = 'authors') {
    const errors = []
    if (!Array.isArray(authors) || authors.length === 0) {
        return [`${label} must be a non-empty list`]
    }
    authors.forEach((author, i) => {
        if (!isPlainObject(author)) {
            errors.push(`${label}[${i}] must be a mapping with a name`)
            return
        }
        checkText(errors, `${label}[${i}].name`, author.name, { required: true, max: 100 })
        checkHttpsUrl(errors, `${label}[${i}].url`, author.url)
    })
    return errors
}

function validateRecommendList(recommends, label) {
    const errors = []
    if (!Array.isArray(recommends)) return [`${label} must be a list`]
    recommends.forEach((entry, i) => {
        if (!isPlainObject(entry)) {
            errors.push(`${label}[${i}] must be a mapping with an id`)
            return
        }
        if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) {
            errors.push(`${label}[${i}].id is missing or invalid`)
        }
        if (entry.type !== undefined && !PACKAGE_TYPES.includes(entry.type)) {
            errors.push(`${label}[${i}].type must be one of: ${PACKAGE_TYPES.join(', ')}`)
        }
        checkHttpsUrl(errors, `${label}[${i}].manifest`, entry.manifest)
        checkText(errors, `${label}[${i}].reason`, entry.reason, { max: 300 })
    })
    return errors
}

/**
 * Validates a package definition loaded from `<dir>/<name>.yaml`.
 * Returns a list of errors, empty when the definition is valid.
 */
export function validateDefinition(definition, dir) {
    if (!isPlainObject(definition)) return ['the file must contain a YAML mapping']

    const errors = []

    for (const key of Object.keys(definition)) {
        if (!DEFINITION_KEYS.includes(key)) errors.push(`unknown key "${key}"`)
    }

    if (typeof definition.id !== 'string' || !ID_PATTERN.test(definition.id)) {
        errors.push('id is missing or contains characters other than letters, digits, ".", "_" and "-"')
    }
    checkText(errors, 'name', definition.name, { required: true, max: 100 })
    checkText(errors, 'content', definition.content, { required: true })
    checkHttpsUrl(errors, 'repository', definition.repository, { required: true })
    checkHttpsUrl(errors, 'package', definition.package, { required: true })
    checkHttpsUrl(errors, 'website', definition.website)

    if (parseHttpsUrl(definition.repository) && parseHttpsUrl(definition.package)
        && !isSameSite(definition.package, definition.repository)) {
        errors.push(`package must be served from the same site as the repository (${siteOf(definition.repository)})`)
    }

    if (definition.authors !== undefined) errors.push(...validateAuthors(definition.authors))
    if (definition.recommends !== undefined) errors.push(...validateRecommendList(definition.recommends, 'recommends'))

    if (definition.media !== undefined) {
        if (!Array.isArray(definition.media)) {
            errors.push('media must be a list of file names')
        } else {
            definition.media.forEach((name, i) => {
                if (typeof name !== 'string' || name !== path.basename(name) || name.startsWith('.')) {
                    errors.push(`media[${i}] must be a file name in the package directory`)
                    return
                }
                if (!MEDIA_EXTENSIONS.includes(path.extname(name).toLowerCase())) {
                    errors.push(`media file ${name} must be one of: ${MEDIA_EXTENSIONS.join(', ')}`)
                    return
                }
                const file = path.join(dir, name)
                if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
                    errors.push(`media file ${name} doesn't exist`)
                } else if (fs.statSync(file).size > MAX_MEDIA_BYTES) {
                    errors.push(`media file ${name} is larger than ${MAX_MEDIA_BYTES / 1024} KB`)
                }
            })
        }
    }

    return errors
}

/**
 * Validates a release manifest against the definition it was downloaded for.
 * Returns a list of errors, empty when the manifest is valid.
 */
export function validateManifest(manifest, definition) {
    if (!isPlainObject(manifest)) return ['the manifest must be a JSON object']

    const errors = []

    if (manifest.id !== definition.id) {
        errors.push(`manifest id "${manifest.id}" doesn't match the definition id "${definition.id}"`)
    }
    if (manifest.type !== undefined && manifest.type !== definition.type) {
        errors.push(`manifest type "${manifest.type}" doesn't match the definition type "${definition.type}"`)
    }
    if (!isValidVersion(manifest.version)) {
        errors.push(`version is missing or invalid: ${manifest.version}`)
    }

    checkHttpsUrl(errors, 'download', manifest.download, { required: true })
    if (parseHttpsUrl(manifest.download) && !isSameSite(manifest.download, definition.repository)) {
        errors.push(`download must be served from the same site as the repository (${siteOf(definition.repository)}): ${manifest.download}`)
    }

    checkText(errors, 'description', manifest.description)
    checkText(errors, 'category', manifest.category, { max: 100 })
    checkHttpsUrl(errors, 'website', manifest.website)

    if (manifest.compatibility !== undefined) {
        if (!isPlainObject(manifest.compatibility)) {
            errors.push('compatibility must be a mapping')
        } else {
            for (const [key, value] of Object.entries(manifest.compatibility)) {
                if (typeof value !== 'string' || value.length > 50) {
                    errors.push(`compatibility.${key} must be a short string`)
                }
            }
        }
    }

    if (manifest.authors !== undefined && definition.authors === undefined) {
        errors.push(...validateAuthors(manifest.authors))
    }
    if (manifest.recommends !== undefined && definition.recommends === undefined) {
        errors.push(...validateRecommendList(manifest.recommends, 'recommends'))
    }

    return errors
}

/**
 * Turns recommendations into package entries for the app.
 *
 * A recommendation of a package defined in this repository always uses that
 * definition's type and manifest. Any other recommendation must give its own
 * type and manifest, and when it comes from a release manifest, that manifest
 * must be served from the same site as the recommending package.
 */
export function resolveRecommends(recommends, definition, definitions, { fromManifest }) {
    const entries = []
    const errors = []

    for (const recommend of recommends) {
        if (recommend.id === definition.id) continue

        const target = definitions.find(d => d.id === recommend.id)
        const entry = {
            id: recommend.id,
            type: target ? target.type : recommend.type,
            manifest: target ? target.package : recommend.manifest,
        }
        if (recommend.reason) entry.reason = recommend.reason

        if (!entry.type || !entry.manifest) {
            errors.push(`recommendation ${recommend.id} isn't defined in this repository and has no type or manifest`)
            continue
        }
        if (!target && fromManifest && !isSameSite(entry.manifest, definition.repository)) {
            errors.push(`recommendation ${recommend.id} must be defined in this repository or served from the same site as the repository (${siteOf(definition.repository)})`)
            continue
        }

        entries.push(entry)
    }

    return { entries, errors }
}
