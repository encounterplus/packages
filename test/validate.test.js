import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
    compareVersions,
    isSameSite,
    resolveRecommends,
    siteOf,
    validateDefinition,
    validateManifest,
} from '../validate.js'

const repository = 'https://github.com/encounterplus/daggerheart'

function definition(overrides = {}) {
    return {
        id: 'daggerheart',
        name: 'Daggerheart',
        type: 'system',
        repository,
        package: `${repository}/releases/latest/download/manifest.json`,
        content: 'A fantasy roleplaying game.',
        ...overrides,
    }
}

// The YAML as written: the build adds `type` from the folder after validation.
function yamlDefinition(overrides = {}) {
    const { type, ...rest } = definition(overrides)
    return rest
}

function manifest(overrides = {}) {
    return {
        id: 'daggerheart',
        type: 'system',
        version: '0.9.1',
        download: `${repository}/releases/download/0.9.1/daggerheart.system`,
        compatibility: { minimum: '5.2.0' },
        ...overrides,
    }
}

function tempDir(files = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packages-test-'))
    for (const [name, size] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), Buffer.alloc(size))
    return dir
}

test('siteOf uses the owner on shared hosts and the host elsewhere', () => {
    assert.equal(siteOf('https://github.com/EncounterPlus/dnd5e/releases'), 'https://github.com/encounterplus/')
    assert.equal(siteOf('https://vendor.example/packages/manifest.json'), 'https://vendor.example/')
    assert.equal(siteOf('http://github.com/encounterplus/dnd5e'), null)
    assert.equal(siteOf('https://user:pass@vendor.example/'), null)
    assert.equal(siteOf('https://vendor.example:8443/'), null)
})

test('isSameSite allows other repositories of the same owner only', () => {
    assert.ok(isSameSite('https://github.com/encounterplus/czepeku-maps/releases', 'https://github.com/encounterplus/czepeku'))
    assert.ok(!isSameSite('https://github.com/someone-else/daggerheart/releases', repository))
    assert.ok(!isSameSite('https://objects.githubusercontent.com/file', repository))
})

test('compareVersions compares numeric parts', () => {
    assert.ok(compareVersions('0.9.16', '0.9.4') > 0)
    assert.ok(compareVersions('1.0', '1.0.1') < 0)
    assert.equal(compareVersions('1.2.0', '1.2'), 0)
    assert.equal(compareVersions('1.2.0-beta', '1.2.0'), 0)
})

test('a valid definition passes', () => {
    const dir = tempDir({ 'banner.jpg': 100 })
    assert.deepEqual(validateDefinition(yamlDefinition({ media: ['banner.jpg'] }), dir), [])
})

test('definition errors are reported', () => {
    const dir = tempDir({ 'huge.jpg': 2 * 1024 * 1024, 'notes.txt': 10 })
    const errors = validateDefinition(yamlDefinition({
        id: 'bad id',
        website: 'http://example.com',
        package: 'https://github.com/someone-else/daggerheart/releases/latest/download/manifest.json',
        media: ['../secret.jpg', 'huge.jpg', 'notes.txt', 'missing.png'],
        extra: true,
    }), dir)
    const text = errors.join('\n')
    assert.match(text, /unknown key "extra"/)
    assert.match(text, /id is missing/)
    assert.match(text, /website must be an https URL/)
    assert.match(text, /package must be served from the same site/)
    assert.match(text, /media\[0\] must be a file name/)
    assert.match(text, /huge.jpg is larger/)
    assert.match(text, /notes.txt must be one of/)
    assert.match(text, /missing.png doesn't exist/)
})

test('a valid manifest passes', () => {
    assert.deepEqual(validateManifest(manifest(), definition()), [])
})

test('a manifest must match the definition and serve downloads from its site', () => {
    const errors = validateManifest(manifest({
        id: 'other',
        type: 'module',
        version: 'latest',
        download: 'https://evil.example/daggerheart.system',
        compatibility: { minimum: 5 },
    }), definition()).join('\n')
    assert.match(errors, /manifest id "other"/)
    assert.match(errors, /manifest type "module"/)
    assert.match(errors, /version is missing or invalid/)
    assert.match(errors, /download must be served from the same site/)
    assert.match(errors, /compatibility.minimum/)
})

test('recommendations of defined packages use the reviewed definition', () => {
    const srd = definition({ id: 'daggerheart-srd', type: 'module', package: 'https://github.com/encounterplus/daggerheart-srd/releases/latest/download/manifest.json' })
    const { entries, errors } = resolveRecommends(
        [{ id: 'daggerheart-srd', type: 'system', manifest: 'https://evil.example/manifest.json', reason: 'SRD' }],
        definition(), [definition(), srd], { fromManifest: true })
    assert.deepEqual(errors, [])
    assert.deepEqual(entries, [{ id: 'daggerheart-srd', type: 'module', manifest: srd.package, reason: 'SRD' }])
})

test('manifest recommendations of other packages must be on the same site', () => {
    const ok = resolveRecommends(
        [{ id: 'pf2e-content', type: 'module', manifest: 'https://github.com/encounterplus/pf2e-content/releases/latest/download/manifest.json' }],
        definition(), [definition()], { fromManifest: true })
    assert.equal(ok.entries.length, 1)

    const bad = resolveRecommends(
        [{ id: 'other', type: 'module', manifest: 'https://evil.example/manifest.json' }],
        definition(), [definition()], { fromManifest: true })
    assert.equal(bad.entries.length, 0)
    assert.match(bad.errors[0], /same site/)
})
