/**
 * 发布前闸门：tag、package.json 版本、发布说明必须三者一致。
 * CI 在 tag 构建时运行；本地也可以 `npm run release:check -- v0.3.1`。
 */
import fs from 'node:fs'
import path from 'node:path'

const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME ?? ''
const fail = (message) => {
  console.error(`[release-check] ${message}`)
  process.exit(1)
}

if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
  fail(`tag 必须形如 v1.2.3 或 v1.2.3-beta.1，收到：${JSON.stringify(tag)}`)
}

const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'))
const version = pkg.version
const expected = tag.slice(1)
if (version !== expected) {
  fail(`package.json 版本 ${version} 与 tag ${tag} 不一致（应为 ${expected}）`)
}

const notes = path.resolve('docs', `release-${version}.md`)
if (!fs.existsSync(notes)) {
  fail(`缺少发布说明 docs/release-${version}.md`)
}

const changelog = path.resolve('CHANGELOG.md')
if (!fs.existsSync(changelog)) fail('缺少 CHANGELOG.md')
const changelogText = fs.readFileSync(changelog, 'utf8')
if (!changelogText.includes(`## ${version}`) && !changelogText.includes(`## v${version}`)) {
  fail(`CHANGELOG.md 缺少 ${version} 的条目`)
}

console.log(`[release-check] ok: ${tag} · package ${version} · docs/release-${version}.md · CHANGELOG`)
