import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const mobile = fileURLToPath(new URL('../mobile/', import.meta.url))

type Autolinked = { modules: { packageName: string; projects: { sourceDir: string; modules: { classifier: string }[] }[] }[] }

/** What Expo links into the Android build, as its build does. */
function autolinked() {
  const command = `${mobile}node_modules/.bin/expo-modules-autolinking`
  const output = execFileSync(command, ['resolve', '--platform', 'android', '--json'], { cwd: mobile, encoding: 'utf8' })
  return JSON.parse(output) as Autolinked
}

it('autolinks the Android Auth Tab module under the name the shell asks for, so Android phones get provider sign-in', () => {
  const [project] = autolinked().modules.find(({ packageName }) => packageName === 'stlquest-auth-tab')?.projects ?? []
  const [classifier = ''] = project?.modules.map((module) => module.classifier) ?? []
  const kotlinPackage = classifier.split('.').slice(0, -1).join('.')
  const source = (file: string) => readFileSync(`${project?.sourceDir ?? ''}/${file}`, 'utf8')
  const kotlin = source(`src/main/java/${classifier.replaceAll('.', '/')}.kt`)
  const asked = /requireOptionalNativeModule<[\s\S]*?>\('(\w+)'\)/.exec(readFileSync(`${mobile}src/verifiedAuthDevice.ts`, 'utf8'))?.[1]

  expect(classifier).toBe('quest.stl.authtab.STLQuestAuthTabModule')
  expect(kotlin).toContain(`package ${kotlinPackage}\n`)
  expect(kotlin).toContain(`class ${classifier.split('.').at(-1)} : Module()`)
  expect(kotlin).toContain(`Name("${asked}")`)
  expect(source('build.gradle')).toContain(`namespace "${kotlinPackage}"`)
})
