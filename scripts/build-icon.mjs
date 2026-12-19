import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'

const iconUrl = (name) => new URL(`../media/${name}`, import.meta.url)
const resvg = new Resvg(readFileSync(iconUrl('icon.svg'), 'utf8'), {
  fitTo: { mode: 'width', value: 256 },
  background: 'rgba(0, 0, 0, 0)'
})
writeFileSync(iconUrl('icon.png'), resvg.render().asPng())
console.log(
  `Neo Markdown Reader: wrote ${fileURLToPath(iconUrl('icon.png'))} from media/icon.svg`
)
