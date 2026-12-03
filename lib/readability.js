/**
 * Article body extraction, shared by every pull path.
 *
 * Deliberately dependency-free and heuristic: remove chrome containers, keep
 * paragraph/dense text lines, drop menu-like short lines. It never invents text:
 * when nothing qualifies it returns '' and the caller reports "no-text".
 */

const ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  mdash: '—',
  hellip: '…',
  middot: '·',
  times: '×',
}

const decode = (value) =>
  value
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (all, name) => ENTITIES[name.toLowerCase()] ?? all)

const strip = (html) =>
  decode(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()

const CHROME = /<(script|style|nav|header|footer|aside|form|noscript|iframe|select)\b[\s\S]*?<\/\1>/gi

/** Lines that are navigation, sharing widgets, or the page's own title. */
const isNoise = (line, title) => {
  const flat = line.replace(/\s+/g, '')
  if (flat.length < 25) return true
  if (title !== '' && flat === title.replace(/\s+/g, '')) return true
  if (/^(打开|分享|收藏|打印|返回|关闭|更多|相关阅读|责任编辑|扫一扫|上一篇|下一篇|返回目录)/.test(flat)) return true
  if (/版权所有|许可证|ICP证|ICP备|Copyright|违法和不良信息|举报|互联网新闻信息服务|公网安备/.test(flat)) return true
  if ((line.match(/[|｜]/g) ?? []).length >= 3) return true
  return false
}

/**
 * @param {string} html page source
 * @param {string} [fallbackTitle] used to drop the headline repeated in the body
 * @returns {{ body: string, blocks: number }}
 */
export function extractArticle(html, fallbackTitle = '') {
  const cleaned = html.replace(CHROME, ' ')
  const title =
    strip((/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(cleaned) ?? [])[1] ?? '') || fallbackTitle

  // 1. Known containers first: 人民网/人民日报 mark their article body.
  let container = ''
  const enpStart = cleaned.indexOf('<!--enpcontent-->')
  const enpEnd = cleaned.indexOf('<!--/enpcontent-->')
  if (enpStart >= 0 && enpEnd > enpStart) {
    container = cleaned.slice(enpStart + 17, enpEnd)
  } else {
    const ozoom = cleaned.indexOf('id="ozoom"')
    if (ozoom >= 0) container = cleaned.slice(ozoom, ozoom + 80000)
  }

  // 2. Paragraphs, then any block text (div/br separated pages).
  const paragraphs = [...cleaned.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((match) => strip(match[1]))
    .filter((text) => text.length >= 20)

  const blocks = cleaned
    .replace(/<\/(p|div|section|article|h2|h3|li|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .split('\n')
    .map((line) => strip(line))
    .filter((line) => !isNoise(line, title))

  const candidates = [
    container === ''
      ? ''
      : [...container.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
          .map((match) => strip(match[1]))
          .filter((text) => text.length >= 20 && !isNoise(text, title))
          .join('\n') || strip(container),
    paragraphs.join('\n'),
    blocks.join('\n'),
  ].sort((left, right) => right.length - left.length)

  const longest = candidates[0].replace(/\n{3,}/g, '\n\n').trim()
  // Final pass: whatever candidate won, chrome lines never belong in the body.
  const body = longest
    .split('\n')
    .filter((line) => !isNoise(line, title))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { body, blocks: paragraphs.length }
}

export default extractArticle
