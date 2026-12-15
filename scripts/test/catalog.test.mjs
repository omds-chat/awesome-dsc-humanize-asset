import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkPresetTags, checkRemoved, readCatalog, readPresetTags, AUTHOR_NAME_RE, BASE_URL_RE } from '../lib/catalog.mjs'
import { buildResult, mergeResults, problem } from '../lib/check-report.mjs'

const tempRoots = []

after(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'asset-catalog-test-'))
  tempRoots.push(dir)
  return dir
}

function writeJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(value), 'utf8')
}

function emptyCatalog() {
  const root = tempDir()
  const catalogDir = join(root, 'catalog')
  mkdirSync(catalogDir, { recursive: true })
  return { root, catalogDir }
}

function validAuthor(catalogDir, name, overrides = {}) {
  writeJson(join(catalogDir, name, 'author.json'), {
    username: name,
    profile: 'https://github.com/' + name,
    ...overrides,
  })
}

function validPackage(catalogDir, author, name, overrides = {}) {
  writeJson(join(catalogDir, author, name, 'package.json'), {
    id: name,
    base_url: 'https://' + author + '.example/',
    repo_link: 'https://github.com/' + author + '/' + name,
    tags: ['alpha'],
    ...overrides,
  })
}

function codes(problems) {
  return problems.map((item) => item.code)
}

function errorCodes(problems) {
  return problems.filter((item) => item.level === 'error').map((item) => item.code)
}

function warningCodes(problems) {
  return problems.filter((item) => item.level === 'warning').map((item) => item.code)
}

function countCode(problems, code) {
  return problems.filter((item) => item.code === code).length
}

test('AUTHOR_NAME_RE accepts GitHub-style names', () => {
  const accepted = ['a', 'User-123', 'Mixed-Case-9', 'a'.repeat(39), 'a-b-c-d-e']
  for (const name of accepted) assert.equal(AUTHOR_NAME_RE.test(name), true, name)
})

test('AUTHOR_NAME_RE rejects malformed names', () => {
  const rejected = ['-alice', 'alice-', 'a--b', 'alice.bob', 'alice bob', '', 'a'.repeat(40)]
  for (const name of rejected) assert.equal(AUTHOR_NAME_RE.test(name), false, name)
})

test('BASE_URL_RE accepts absolute http and https URLs ending with slash', () => {
  const accepted = ['http://example.com/', 'https://example.com/', 'https://example.com/assets/demo/']
  for (const url of accepted) assert.equal(BASE_URL_RE.test(url), true, url)
})

test('BASE_URL_RE rejects missing slash, query, fragment and whitespace', () => {
  const rejected = [
    'https://example.com',
    'https://example.com/?tag=x',
    'https://example.com/path?tag=x',
    'https://example.com/#section',
    'https://example.com/path#section/',
    'https://example.com /',
    'ftp://example.com/',
  ]
  for (const url of rejected) assert.equal(BASE_URL_RE.test(url), false, url)
})

test('readPresetTags reports missing file', () => {
  const dir = tempDir()
  const problems = []
  const tagsPath = join(dir, 'tags.json')
  assert.deepEqual(readPresetTags(tagsPath, problems), [])
  assert.deepEqual(codes(problems), ['TAGS_FILE_MISSING'])
  assert.equal(problems[0].path, 'tags.json')
})

test('readPresetTags rejects non-array top level', () => {
  const dir = tempDir()
  const tagsPath = join(dir, 'tags.json')
  writeJson(tagsPath, { tags: ['alpha'] })
  const problems = []
  assert.deepEqual(readPresetTags(tagsPath, problems), [])
  assert.deepEqual(codes(problems), ['TAGS_NOT_ARRAY'])
})

test('readPresetTags skips invalid and duplicate entries', () => {
  const dir = tempDir()
  const tagsPath = join(dir, 'tags.json')
  writeJson(tagsPath, ['alpha', '', '   ', 5, 'alpha', 'beta'])
  const problems = []
  assert.deepEqual(readPresetTags(tagsPath, problems), ['alpha', 'beta'])
  assert.deepEqual(codes(problems), [
    'TAGS_INVALID_ENTRY',
    'TAGS_INVALID_ENTRY',
    'TAGS_INVALID_ENTRY',
    'TAGS_DUPLICATE',
  ])
})

test('readCatalog reads matching author and package metadata', () => {
  const { catalogDir } = emptyCatalog()
  validAuthor(catalogDir, 'alice')
  validPackage(catalogDir, 'alice', 'good-pkg')
  const problems = []
  const result = readCatalog({ catalogDir, problems })
  assert.deepEqual(problems, [])
  assert.equal(result.authors.length, 1)
  assert.deepEqual(result.authors[0], {
    username: 'alice',
    profile: 'https://github.com/alice',
    packages: [
      {
        author: 'alice',
        id: 'good-pkg',
        dirName: 'good-pkg',
        tags: ['alpha'],
        baseUrl: 'https://alice.example/',
        repoLink: 'https://github.com/alice/good-pkg',
        packageRel: 'catalog/alice/good-pkg',
      },
    ],
    authorRel: 'catalog/alice',
  })
  assert.equal(result.packages.length, 1)
})

test('readCatalog rejects author username mismatch', () => {
  const { catalogDir } = emptyCatalog()
  validAuthor(catalogDir, 'alice', { username: 'bob' })
  const problems = []
  readCatalog({ catalogDir, problems })
  assert.deepEqual(errorCodes(problems), ['AUTHOR_NAME_MISMATCH'])
})

test('readCatalog rejects author directories differing only by case', () => {
  const { catalogDir } = emptyCatalog()
  validAuthor(catalogDir, 'kelvin')
  validAuthor(catalogDir, 'Kelvin', { username: 'kelvin' })
  const problems = []
  readCatalog({ catalogDir, problems })
  assert.deepEqual(errorCodes(problems), [
    'AUTHOR_NAME_MISMATCH',
    'AUTHOR_NAME_COLLISION',
  ])
})

test('readCatalog rejects unknown author fields', () => {
  const { catalogDir } = emptyCatalog()
  validAuthor(catalogDir, 'alice', { extra: true })
  const problems = []
  readCatalog({ catalogDir, problems })
  assert.deepEqual(errorCodes(problems), ['AUTHOR_UNKNOWN_FIELD'])
})

test('readCatalog rejects author directory without author.json', () => {
  const { catalogDir } = emptyCatalog()
  mkdirSync(join(catalogDir, 'ghost'), { recursive: true })
  const problems = []
  const result = readCatalog({ catalogDir, problems })
  assert.deepEqual(errorCodes(problems), ['AUTHOR_FILE_MISSING'])
  assert.deepEqual(result.authors, [])
})

test('readCatalog rejects package id mismatch and keeps directory name as id', () => {
  const { catalogDir } = emptyCatalog()
  validAuthor(catalogDir, 'alice')
  validPackage(catalogDir, 'alice', 'dir-pkg', { id: 'other-pkg' })
  const problems = []
  const result = readCatalog({ catalogDir, problems })
  assert.deepEqual(errorCodes(problems), ['PACKAGE_ID_MISMATCH'])
  assert.equal(result.packages[0].id, 'dir-pkg')
})

test('readCatalog rejects duplicate package id across authors', () => {
  const { catalogDir } = emptyCatalog()
  validAuthor(catalogDir, 'alice')
  validAuthor(catalogDir, 'bob')
  validPackage(catalogDir, 'alice', 'shared-pkg')
  validPackage(catalogDir, 'bob', 'shared-pkg')
  const problems = []
  readCatalog({ catalogDir, problems })
  assert.deepEqual(errorCodes(problems), ['PACKAGE_ID_COLLISION'])
})

test('readCatalog rejects unknown package fields', () => {
  const { catalogDir } = emptyCatalog()
  validAuthor(catalogDir, 'alice')
  validPackage(catalogDir, 'alice', 'demo', { extra: true })
  const problems = []
  readCatalog({ catalogDir, problems })
  assert.deepEqual(errorCodes(problems), ['PACKAGE_UNKNOWN_FIELD'])
})

test('readCatalog rejects invalid base_url, empty repo_link and bad tags', () => {
  const { catalogDir } = emptyCatalog()
  validAuthor(catalogDir, 'alice')
  validPackage(catalogDir, 'alice', 'demo', {
    base_url: 'https://alice.example',
    repo_link: '   ',
    tags: ['ok', '', 'ok', 5],
  })
  const problems = []
  const result = readCatalog({ catalogDir, problems })
  assert.deepEqual(errorCodes(problems), [
    'PACKAGE_BASE_URL_INVALID',
    'PACKAGE_REPO_LINK_INVALID',
    'PACKAGE_TAGS_INVALID',
    'PACKAGE_TAGS_DUPLICATE',
    'PACKAGE_TAGS_INVALID',
  ])
  assert.deepEqual(result.packages[0].tags, ['ok'])
})

test('readCatalog warns about stray catalog entries', () => {
  const { catalogDir } = emptyCatalog()
  writeFileSync(join(catalogDir, 'README.md'), 'ok', 'utf8')
  writeFileSync(join(catalogDir, 'removed.json'), '[]', 'utf8')
  writeFileSync(join(catalogDir, 'notes.txt'), 'stray', 'utf8')
  validAuthor(catalogDir, 'alice')
  validPackage(catalogDir, 'alice', 'demo')
  writeFileSync(join(catalogDir, 'alice', 'notes.md'), 'stray', 'utf8')
  writeFileSync(join(catalogDir, 'alice', 'demo', 'README.md'), 'stray', 'utf8')
  mkdirSync(join(catalogDir, 'alice', 'demo', 'versions'), { recursive: true })
  const problems = []
  readCatalog({ catalogDir, problems })
  assert.deepEqual(errorCodes(problems), [])
  assert.deepEqual(warningCodes(problems), [
    'CATALOG_STRAY_FILE',
    'AUTHOR_STRAY_FILE',
    'PACKAGE_STRAY_FILE',
    'PACKAGE_STRAY_DIR',
  ])
})

test('checkPresetTags reports tags outside the preset vocabulary', () => {
  const problems = []
  checkPresetTags(
    [{ author: 'alice', id: 'demo', tags: ['unknown'], packageRel: 'catalog/alice/demo' }],
    ['alpha'],
    problems,
  )
  assert.deepEqual(codes(problems), ['PACKAGE_TAG_UNKNOWN'])
  assert.equal(problems[0].path, 'catalog/alice/demo/package.json')
})

test('checkRemoved requires removed.json', () => {
  const { catalogDir } = emptyCatalog()
  const problems = []
  assert.equal(checkRemoved({ catalogDir, packages: [], problems }), 0)
  assert.deepEqual(codes(problems), ['REMOVED_FILE_MISSING'])
})

test('checkRemoved rejects non-array removed.json', () => {
  const { catalogDir } = emptyCatalog()
  writeJson(join(catalogDir, 'removed.json'), [])
  writeJson(join(catalogDir, 'removed.json'), { removed: [] })
  const problems = []
  assert.equal(checkRemoved({ catalogDir, packages: [], problems }), 0)
  assert.deepEqual(codes(problems), ['REMOVED_NOT_ARRAY'])
})

test('checkRemoved validates entry fields', () => {
  const { catalogDir } = emptyCatalog()
  const base = { id: 'good-pkg', author: 'alice', base_url: 'https://alice.example/', removed_in: '1.0.0' }
  writeJson(join(catalogDir, 'removed.json'), [
    {},
    { ...base, extra: true },
    { ...base, id: 'Bad_ID' },
    { ...base, id: 'other-pkg', note: '   ' },
  ])
  const problems = []
  assert.equal(checkRemoved({ catalogDir, packages: [], problems }), 4)
  assert.deepEqual(codes(problems), [
    'REMOVED_FIELD_INVALID',
    'REMOVED_FIELD_INVALID',
    'REMOVED_FIELD_INVALID',
    'REMOVED_FIELD_INVALID',
    'REMOVED_UNKNOWN_FIELD',
    'REMOVED_ID_INVALID',
    'REMOVED_NOTE_INVALID',
  ])
})

test('checkRemoved rejects duplicates and still registered packages', () => {
  const { catalogDir } = emptyCatalog()
  const entry = { id: 'good-pkg', author: 'alice', base_url: 'https://alice.example/', removed_in: '1.0.0' }
  writeJson(join(catalogDir, 'removed.json'), [entry, entry])
  const problems = []
  assert.equal(checkRemoved({ catalogDir, packages: [{ author: 'alice', id: 'good-pkg' }], problems }), 2)
  assert.equal(countCode(problems, 'REMOVED_DUPLICATE'), 1)
  assert.equal(countCode(problems, 'REMOVED_STILL_REGISTERED'), 2)
})

test('problem normalizes backslash paths and defaults missing path to null', () => {
  assert.deepEqual(problem('error', 'X', 'message'), {
    code: 'X',
    path: null,
    message: 'message',
    level: 'error',
  })
  assert.equal(problem('warning', 'Y', 'message', 'catalog\\alice\\demo').path, 'catalog/alice/demo')
})

test('buildResult counts errors and warnings and normalizes paths', () => {
  const result = buildResult({
    check: 'catalog',
    title: 'Catalog',
    target: 'catalog\\root',
    problems: [
      problem('error', 'E', 'bad', 'catalog\\x\\y.json'),
      problem('warning', 'W', 'warn', null),
    ],
    stats: { authors: 1 },
  })
  assert.equal(result.ok, false)
  assert.equal(result.target, 'catalog/root')
  assert.deepEqual(result.counts, { errors: 1, warnings: 1, problems: 2 })
  assert.equal(result.problems[0].path, 'catalog/x/y.json')
  assert.deepEqual(result.stats, { authors: 1 })
})

test('buildResult is ok with warnings only', () => {
  const result = buildResult({
    check: 'tags',
    title: 'Tags',
    problems: [problem('warning', 'W', 'warn', 'tags.json')],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.counts, { errors: 0, warnings: 1, problems: 1 })
})

test('mergeResults aggregates counts and source markers', () => {
  const first = buildResult({
    check: 'tags',
    title: 'Tags',
    target: 'site\\tags.json',
    problems: [problem('error', 'E', 'bad', 'tags.json')],
    stats: { tags: 2 },
  })
  const second = buildResult({
    check: 'catalog',
    title: 'Catalog',
    target: 'catalog',
    problems: [problem('warning', 'W', 'warn', null)],
    stats: { authors: 1 },
  })
  const merged = mergeResults([first, second], { check: 'quality', title: 'Quality' })
  assert.equal(merged.ok, false)
  assert.equal(merged.check, 'quality')
  assert.equal(merged.title, 'Quality')
  assert.equal(merged.target, null)
  assert.deepEqual(merged.counts, { errors: 1, warnings: 1, problems: 2 })
  assert.deepEqual(merged.problems.map((item) => item.check), ['tags', 'catalog'])
  assert.deepEqual(merged.checks, [
    {
      check: 'tags',
      title: 'Tags',
      ok: false,
      target: 'site/tags.json',
      counts: { errors: 1, warnings: 0, problems: 1 },
    },
    {
      check: 'catalog',
      title: 'Catalog',
      ok: true,
      target: 'catalog',
      counts: { errors: 0, warnings: 1, problems: 1 },
    },
  ])
  assert.deepEqual(merged.stats, { checks: 2 })
})
