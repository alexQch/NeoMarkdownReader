import { runTests } from '@vscode/test-electron'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

try {
  await runTests({
    extensionDevelopmentPath: root,
    extensionTestsPath: path.join(root, 'test', 'integration'),
    launchArgs: [path.join(root, 'test', 'fixtures', 'vault'), '--disable-extensions']
  })
} catch (error) {
  console.error(error)
  process.exit(1)
}
