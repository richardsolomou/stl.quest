import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const repositoryUrl = 'https://github.com/richardsolomou/stl.quest'
const rawRepositoryUrl = 'https://raw.githubusercontent.com/richardsolomou/stl.quest/main'
const profile = readFileSync('ca_profile.xml', 'utf8')

function requiredTag(xml: string, tag: string): string {
  const value = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`))?.[1].trim()
  assert(value, `Missing non-empty <${tag}>`)
  return value
}

function assertHttps(tag: string, value: string): void {
  assert.equal(new URL(value).protocol, 'https:', `<${tag}> must use HTTPS`)
}

assert.match(profile, /<CommunityApplications>/)
requiredTag(profile, 'Profile')
for (const tag of ['Icon', 'WebPage', 'Forum']) assertHttps(tag, requiredTag(profile, tag))
assert.equal(requiredTag(profile, 'WebPage'), repositoryUrl)

const templates = [
  {
    path: 'deploy/unraid/stlquest.xml',
    image: 'stl.quest',
    readMe: 'README.md',
    extraParams: '--user 99:100',
    webUi: true,
  },
  {
    path: 'deploy/unraid/stlquest-slicer-worker.xml',
    image: 'stl.quest-slicer-worker',
    readMe: 'slicer-worker/README.md',
    extraParams: '--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --memory 3g --cpus 2',
    webUi: false,
  },
]

assert.doesNotMatch(profile, /YOUR_|container_name|example-app/, 'ca_profile.xml contains a starter placeholder')

for (const { path, image, readMe, extraParams, webUi } of templates) {
  const template = readFileSync(path, 'utf8')
  assert.match(template, /<Container version="2">/, `${path} is not a version 2 template`)
  for (const tag of ['Name', 'Repository', 'Overview', 'Category']) requiredTag(template, tag)
  for (const tag of ['Registry', 'Support', 'Project', 'TemplateURL', 'ReadMe', 'Icon']) {
    assertHttps(tag, requiredTag(template, tag))
  }
  assert.equal(requiredTag(template, 'Project'), repositoryUrl)
  assert.equal(requiredTag(template, 'Repository'), `ghcr.io/richardsolomou/${image}:latest`)
  assert.equal(requiredTag(template, 'Registry'), `${repositoryUrl}/pkgs/container/${image}`)
  assert.equal(requiredTag(template, 'TemplateURL'), `${rawRepositoryUrl}/${path}`)
  assert.equal(requiredTag(template, 'ReadMe'), `${rawRepositoryUrl}/${readMe}`)
  assert.equal(requiredTag(template, 'ExtraParams'), extraParams)
  assert.equal(template.includes('<WebUI>'), webUi, `${path} ${webUi ? 'needs' : 'must not have'} a <WebUI>`)
  assert.doesNotMatch(template, /YOUR_|container_name|example-app/, `${path} contains a starter placeholder`)
}

console.log('Validated Unraid Community Apps metadata.')
