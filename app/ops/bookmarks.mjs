import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

const host = '127.0.0.1'

// This program serves a static document only. The old app must be stopped first.
// All storage access, validation and file creation happen in the user's browser.
function documentFor(nonce) {
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>导出本机收藏 · 私选</title><style nonce="' +
    nonce +
    '">' +
    '*{box-sizing:border-box}body{margin:0;background:#fff;color:#141414;font:16px/1.8 system-ui,"Microsoft YaHei",sans-serif}' +
    'main{width:min(90%,560px);margin:10vh auto}h1{font-size:1.8rem;letter-spacing:-.05em;margin:2em 0 .5em}' +
    'strong{display:block;border-bottom:1px solid #ddd;padding-bottom:16px;font-size:1.3rem}p{margin:.6em 0;color:#555}' +
    'button{font:inherit;font-weight:600;cursor:pointer;border:0;border-radius:6px;background:#151515;color:white;padding:.65em 1.25em;margin:1em 0}' +
    '</style></head><body><main><strong>私选</strong><h1>导出本机收藏</h1>' +
    '<p>请使用曾经收藏作品的浏览器和用户配置。点击按钮后，浏览器会把本机收藏的作品编号保存为 JSON 文件。</p>' +
    '<p>导出不会上传任何收藏，也不会删除或修改原记录。</p>' +
    '<button id="export" type="button">导出收藏文件</button><p id="status" role="status"></p>' +
    '<noscript>请启用 JavaScript 后再导出。</noscript></main><script nonce="' +
    nonce +
    '">' +
    '(' +
    exportInBrowser.toString() +
    ')()</script></body></html>'
  )
}

function exportInBrowser() {
  const button = document.getElementById('export')
  const status = document.getElementById('status')
  let offset = 0
  let ids = []
  button.onclick = () => {
    try {
      if (!offset) {
        const value = JSON.parse(localStorage.getItem('sixuan-bookmarks') || '[]')
        if (!Array.isArray(value)) throw new Error()
        ids = [...new Set(value.filter((id) => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)))]
      }
      if (!ids.length) {
        status.textContent = '没有找到收藏。请核对浏览器、用户配置和旧站端口。'
        return
      }
      const portion = ids.slice(offset, offset + 2000)
      const blob = new Blob([JSON.stringify({ ids: portion })], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.download =
        ids.length > 2000 ? 'sixuan-bookmarks-' + (offset / 2000 + 1) + '.json' : 'sixuan-bookmarks.json'
      link.href = url
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
      offset += portion.length
      const more = offset < ids.length
      status.textContent =
        '已请求下载 ' +
        portion.length +
        ' 个作品编号。' +
        (more
          ? '还有 ' + (ids.length - offset) + ' 个编号待导出。'
          : '请在浏览器下载列表中确认文件，完成后关闭本机导出工具。')
      button.textContent = more ? '下载下一份' : '重新导出'
      if (!more) {
        offset = 0
        ids = []
      }
    } catch {
      status.textContent = '无法读取本机收藏。请检查浏览器的站点存储权限及原收藏格式。'
    }
  }
}

export function bookmarkServer() {
  const server = createServer((req, res) => {
    const nonce = randomBytes(20).toString('base64')
    const policy = [
      "default-src 'none'",
      "script-src 'nonce-" + nonce + "'",
      "style-src 'nonce-" + nonce + "'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'none'",
      "connect-src 'none'",
    ].join('; ')
    res.setHeader('Content-Security-Policy', policy)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (req.headers.host !== host + ':' + server.address()?.port || req.socket.remoteAddress !== host) {
      res.writeHead(403).end()
    } else if (req.method !== 'GET' || req.url !== '/') {
      res.writeHead(404).end()
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(documentFor(nonce))
    }
  })
  return server
}

async function main() {
  const value = process.argv[2] || ''
  const port = Number(value)
  if (!/^[1-9]\d{0,4}$/.test(value) || port > 65535 || process.argv.length !== 3) {
    throw new Error('请先退出旧版，再运行 node ops/bookmarks.mjs <旧站本机端口号>')
  }
  const server = bookmarkServer()
  server.listen(port, host)
  await once(server, 'listening')
  const input = createInterface({ input: process.stdin })
  function stop() {
    input.close()
    server.close()
    server.closeAllConnections()
  }
  input.on('line', (line) => {
    if (line.trim().toLowerCase() === 'q') stop()
  })
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  console.log('请用收藏时的浏览器打开 http://127.0.0.1:' + port + '/')
  console.log('完成下载后输入 q 并回车，或按 Ctrl+C 退出。')
}

if (import.meta.main ?? resolve(process.argv[1] || '') === import.meta.filename) {
  main().catch((error) => {
    console.error(
      error.code === 'EADDRINUSE'
        ? '旧站端口已被占用，导出工具未启动。请确认旧版已完全退出，勿改用其他端口。'
        : error.message,
    )
    process.exitCode = 1
  })
}
