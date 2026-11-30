import * as esbuild from 'esbuild'

const watch = process.argv.includes('--watch')

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  sourcemap: true,
  minify: !watch,
  logLevel: 'info'
}

/** @type {import('esbuild').BuildOptions} */
const extensionOptions = {
  ...common,
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.js',
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode']
}

/** @type {import('esbuild').BuildOptions} */
const webviewOptions = {
  ...common,
  entryPoints: { reader: 'src/webview/main.ts' },
  outdir: 'media',
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  loader: {
    '.woff': 'file',
    '.woff2': 'file',
    '.ttf': 'file'
  },
  assetNames: '[name]',
  entryNames: '[name]'
}

if (watch) {
  const [extensionContext, webviewContext] = await Promise.all([
    esbuild.context(extensionOptions),
    esbuild.context(webviewOptions)
  ])
  await Promise.all([extensionContext.watch(), webviewContext.watch()])
  console.log('Neo Markdown Reader: watching for changes')
} else {
  await Promise.all([
    esbuild.build(extensionOptions),
    esbuild.build(webviewOptions)
  ])
}
