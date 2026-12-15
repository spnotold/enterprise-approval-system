// uni-app 有时会把静态 src 改写为 /assets/带哈希的文件名，却只把原图复制到 /static。
// 直接校验编译结果，防止小程序构建成功但真机只显示空白。
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] || 'dist/build/mp-weixin')
const missing = new Set()
function check(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) check(path)
    else if (/\.(?:js|wxml|wxss|json)$/.test(entry.name)) {
      const source = readFileSync(path, 'utf8')
      for (const [, image] of source.matchAll(/["'(]\/?((?:assets|static)\/[\w./-]+\.(?:png|jpe?g|gif|webp|svg))["')]/gi)) {
        if (!existsSync(join(root, image))) missing.add(image)
      }
    }
  }
}
check(root)
if (missing.size) throw new Error(`微信小程序缺少图片：\n${[...missing].join('\n')}`)
