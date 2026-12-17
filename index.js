/**
 * Host half of the focus-loop bundle.
 *
 * Everything the browser half shows is derived from an append-only event log on
 * disk, so the panel can be closed, the app restarted, and the numbers still come
 * from the same file. `state/snapshot.json` is only a cache: delete it and the
 * next request rebuilds it from `events/*.jsonl`.
 *
 * Storage layout (under the configured dataRoot):
 *   events/YYYY-MM.jsonl    one JSON event per line, append-only, never rewritten
 *   state/snapshot.json     derived summary, safe to delete
 *
 * Routes (same origin, JSON, DSH-checked):
 *   GET  /focus-loop/state    the whole panel state
 *   POST /focus-loop/action   one of the actions handled by `act()`
 *
 * Every request passes the DSH access check before any route logic:
 * `ctx.connection.requestRejection(req)` runs the Host/Origin fence (403) and
 * the browser-session/API-Peer check (401), so a page from another origin or a
 * caller without DSH's `dsh-auth-*` credential reaches nothing. The explicit
 * same-origin check stays in front as a cheap first fence.
 */
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractArticle } from './lib/readability.js'

const ROUTE = '/focus-loop'
const HERE = dirname(fileURLToPath(import.meta.url))
const USER_DATA = join(homedir(), '.focus-loop')
const insideNodeModules = (path) => path.split(/[\\/]+/).includes('node_modules')

/**
 * 数据目录优先级：
 *   1. 插件配置 dataRoot（cordis.patch.yml 的 config.dataRoot）
 *   2. 环境变量 DSH_FOCUS_LOOP_DATA
 *   3. 仓库内 data/（仅开发：插件目录不在 node_modules，且该目录已存在）
 *   4. 用户目录 ~/.focus-loop
 * 任何一步落在 node_modules 里都退回用户目录；安装后的包永远不写自己的安装目录。
 */
const resolveRoot = (config) => {
  const explicit = typeof config?.dataRoot === 'string' ? config.dataRoot.trim() : ''
  if (explicit !== '') return resolve(explicit)
  const fromEnv = typeof process.env.DSH_FOCUS_LOOP_DATA === 'string' ? process.env.DSH_FOCUS_LOOP_DATA.trim() : ''
  if (fromEnv !== '') return resolve(fromEnv)
  const repoData = join(HERE, 'data')
  if (!insideNodeModules(HERE) && existsSync(repoData)) return repoData
  return USER_DATA
}

const PYTHON_NAMES = process.platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python']
const findPythonOnPath = () => {
  for (const dir of String(process.env.PATH ?? '').split(delimiter)) {
    if (dir.trim() === '') continue
    for (const name of PYTHON_NAMES) {
      const candidate = join(dir, name)
      if (existsSync(candidate)) return candidate
    }
  }
  return ''
}

/**
 * 文档抽取用的 Python。优先插件配置，其次环境变量，然后本机 DSH 自带的运行时，
 * 最后在 PATH 里找。都找不到时返回空串，宿主只报 `python-missing`，不影响其它功能。
 */
const resolvePython = (config) => {
  const explicit = typeof config?.pythonPath === 'string' ? config.pythonPath.trim() : ''
  if (explicit !== '') return explicit
  const fromEnv = typeof process.env.DSH_FOCUS_LOOP_PYTHON === 'string' ? process.env.DSH_FOCUS_LOOP_PYTHON.trim() : ''
  if (fromEnv !== '') return fromEnv
  const bundled = join(
    homedir(),
    '.dsh',
    'dsh-runtimes',
    'dsh-primary-runtime',
    'dependencies',
    'python',
    process.platform === 'win32' ? 'python.exe' : join('bin', 'python3'),
  )
  if (existsSync(bundled)) return bundled
  return findPythonOnPath()
}

/** 额外的 Python 包目录（PYTHONPATH）。装在其他机器上通常为空。 */
const resolveVendor = (config) => {
  const explicit = typeof config?.vendorPath === 'string' ? config.vendorPath.trim() : ''
  if (explicit !== '') return explicit
  const fromEnv = typeof process.env.DSH_FOCUS_LOOP_VENDOR === 'string' ? process.env.DSH_FOCUS_LOOP_VENDOR.trim() : ''
  return fromEnv
}
const STEPS = [1, 2, 4, 7, 15]
const MAX_BODY_BYTES = 256 * 1024
const MAX_UPLOAD_BYTES = 32 * 1024 * 1024
const MAX_TEXT_RETURN = 60000
const MIN_OUTPUT_CHARS = 60
const BLOCK_SIZE = 4

/** Feynman levels: mechanical thresholds, stated on screen, never a judge of truth. */
const LEVELS = {
  L1: { chars: 60, keywords: 0.6, markers: [] },
  L2: { chars: 150, keywords: 0.6, markers: ['反例', '易混', '混淆'] },
  L3: { chars: 300, keywords: 0.6, markers: ['边界', '反例', '适用', '局限'] },
}

/** Uploaded kinds this build can turn into text. Images are kept as essay scans. */
const TEXT_KINDS = ['txt', 'md', 'markdown', 'csv', 'docx', 'pdf']
const DOC_KINDS = ['docx', 'pdf']
const IMAGE_KINDS = ['jpg', 'jpeg', 'png', 'webp']

/** Topic words for the rule-based auto tagging. No model involved. */
const TOPIC_WORDS = {
  治理效能: ['治理', '基层', '考核', '监管', '法治', '政务服务'],
  经济发展: ['经济', '产业', '消费', '投资', '就业', '市场'],
  民生保障: ['民生', '教育', '医疗', '养老', '住房', '社保'],
  文化自信: ['文化', '传统', '文明', '文艺', '精神'],
  生态文明: ['生态', '环保', '绿色', '碳', '污染'],
  科技与安全: ['科技', '创新', '数字', '人工智能', '安全'],
}

/** Phase-4 sources. Both are personal-study only, and both can break. */
const RMRB_LAYOUT = (key) => {
  const [year, month, day] = key.split('-')
  return `http://paper.people.com.cn/rmrb/pc/layout/${year}${month}/${day}/node_05.html`
}
const GITHUB_REPO = 'DaleksInGHB/gwy'
const EXAM_DIR = '国考/试卷'
const ANSWERS_DIR = '国考/答案'

/** 计划从今天起算，到 2027-10-31；只排素材 + 真题（不再有 300 天教案主线）。 */

/** Editable pull sources. Stored next to the snapshots, not in the event log. */
const DEFAULT_SOURCES = [
  { id: 'rmrb-today', label: '人民日报 · 今日评论', kind: 'rmrb', limit: 1, url: '' },
  { id: 'rmrb-all', label: '人民日报 · 本版全部', kind: 'rmrb', limit: 8, url: '' },
]

/** Fixed micro-skill table: attributing a wrong answer to one of these is the point. */
const SKILLS = {
  常识判断: ['记忆缺失', '概念混淆', '时代错位'],
  言语理解: ['主旨抓偏', '选项迷惑', '词语辨析', '过度推断'],
  数量关系: ['题型识别', '列式错误', '计算失误', '时间预算'],
  判断推理: ['规律不成型', '论证方向反', '定义要件漏', '空间想象'],
  资料分析: ['题型识别', '找数定位', '列式错误', '速算失误', '单位与量级'],
  申论: ['要点遗漏', '结构松散', '语言口语化', '对策不落地'],
}

/** Fixed topic table for 申论 material, so search stays predictable. */
const TOPICS = ['治理效能', '经济发展', '民生保障', '文化自信', '生态文明', '科技与安全']

/** Single-question red line, in seconds. 0 means the module is not timed. */
const LIMITS = {
  常识判断: 30,
  言语理解: 45,
  数量关系: 90,
  判断推理: 60,
  资料分析: 90,
  申论: 0,
}

/**
 * 申论真题的五种作答要求。分值和字数固定照真卷；题干由模型按当前文章生成。
 * `exam` 事件只存题干和要求，分值/字数始终以这里为准。
 */
const EXAM_KINDS = [
  { kind: 'summary', label: '归纳概括', score: 10, maxChars: 250 },
  { kind: 'view', label: '谈谈看法', score: 15, maxChars: 350 },
  { kind: 'comment', label: '写短评', score: 20, maxChars: 450 },
  { kind: 'advice', label: '对策建议', score: 20, maxChars: 400 },
  { kind: 'essay', label: '写文章', score: 35, minChars: 1000, maxChars: 1200 },
]

/** 批改风格；只影响语气和给分宽严，不是自定义人设。 */
const GRADING_STYLES = ['strict', 'standard', 'encouraging']
const STYLE_HINTS = {
  strict: '按最严的申论阅卷标准：先挑硬伤，分数压着给，不空夸。',
  standard: '按国考申论常规阅卷尺度给分：先看采分点，再看结构和语言。',
  encouraging: '先肯定写对的部分，再指出最该改的一两处；分数给得宽容一点。',
}

export const inject = ['webServer', 'connection']

export function apply(ctx, config) {
  const requestedRoot = resolveRoot(config)
  const root = insideNodeModules(requestedRoot) ? USER_DATA : requestedRoot
  if (root !== requestedRoot) {
    ctx.logger?.warn?.('focus-loop: 数据目录不能位于 node_modules，已改用 ~/.focus-loop')
  }
  const pythonPath = resolvePython(config)
  const vendorPath = resolveVendor(config)
  const pluginDir = HERE
  // Surfaced in /state so a stale host (not restarted) is easy to spot.
  const PLUGIN_VERSION = (() => {
    try {
      const manifest = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8'))
      return typeof manifest.version === 'string' ? manifest.version : ''
    } catch {
      return ''
    }
  })()
  const eventsDir = join(root, 'events')
  const stateDir = join(root, 'state')
  const materialsDir = join(root, 'materials')
  const sourcesFile = join(stateDir, 'sources.json')
  mkdirSync(eventsDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  mkdirSync(materialsDir, { recursive: true })

  /* ---------------------------------------------------------------- dates */

  const pad = (value) => String(value).padStart(2, '0')
  // Local wall-clock ISO, so a 07:30 check-in is not filed under yesterday (UTC).
  const nowLocal = () => {
    const date = new Date()
    const offset = -date.getTimezoneOffset()
    const sign = offset >= 0 ? '+' : '-'
    const abs = Math.abs(offset)
    const local = new Date(date.getTime() + offset * 60000).toISOString().slice(0, 19)
    return `${local}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  }
  const dayKey = (date = new Date()) =>
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const shift = (key, days) => {
    const [year, month, day] = key.split('-').map(Number)
    const date = new Date(year, month - 1, day)
    date.setDate(date.getDate() + days)
    return dayKey(date)
  }
  const today = () => dayKey()

  // 总任务从今天起算；终点固定 2027-10-31。计划只排素材 + 真题。
  const PLAN_START = today()
  const PLAN_END = '2027-10-31'
  const PLAN_DAYS = Math.max(
    1,
    Math.round(
      (Date.parse(`${PLAN_END}T00:00:00Z`) - Date.parse(`${PLAN_START}T00:00:00Z`)) / 86400000,
    ) + 1,
  )
  const PLAN_PAPER_YEARS = ['2024', '2025', '2023', '2022', '2021', '2020', '2019', '2018', '2017', '2016']

  /* ----------------------------------------------------------- curriculum */

  const CURRICULUM = (() => {
    try {
      const raw = readFileSync(join(pluginDir, 'data', 'curriculum.json'), 'utf8')
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed.modules) ? parsed.modules : []
    } catch (error) {
      ctx.logger?.warn?.('focus-loop: curriculum not loaded: ' + String(error?.message ?? error))
      return []
    }
  })()

  const LESSONS = (() => {
    try {
      const raw = readFileSync(join(pluginDir, 'data', 'lessons.json'), 'utf8')
      const parsed = JSON.parse(raw)
      return parsed.lessons ?? {}
    } catch (error) {
      ctx.logger?.warn?.('focus-loop: lessons not loaded: ' + String(error?.message ?? error))
      return {}
    }
  })()

  const LECTURES = CURRICULUM.flatMap((group) =>
    (group.units ?? []).map((unit) => ({
      ...unit,
      module: group.module,
      ...(LESSONS[`${group.module}#${unit.no}`] ?? {}),
    })),
  )

  /** Short recall keywords come from the lecture title and its key points. */
  const lectureKeywords = (lecture) => {
    const words = []
    const push = (word) => {
      const value = String(word ?? '').trim()
      if (value.length >= 2 && value.length <= 8 && !words.includes(value)) words.push(value)
    }
    for (const part of String(lecture.title ?? '').split(/[、：:，,／/\s]+|与|和/)) push(part)
    for (const key of lecture.keys ?? []) {
      // Key points are sentences; their Chinese runs are the usable terms.
      for (const match of String(key).matchAll(/[\u4e00-\u9fff]{2,6}/g)) push(match[0])
    }
    return words
  }

  // The 300-day schedule is derived, not stored: same input, same calendar.
  // One flat queue of lecture-days, laid out over the calendar; a weekly
  // rebalance re-cuts the coming week from the last two weeks of wrong answers.
  const BASE_QUEUE = (() => {
    const queue = []
    for (const lecture of LECTURES) {
      const days = Math.max(1, Number(lecture.days) || 1)
      for (let day = 1; day <= days; day += 1) {
        queue.push({
          module: lecture.module,
          title: lecture.title,
          no: lecture.no,
          inLecture: day,
          days,
          kind: day === 1 ? 'teach' : 'train',
        })
      }
    }
    return queue
  })()

  /**
   * Lay `queue` over the 300 days. A rebalance directive names queue positions:
   * `skip` slots are pulled out (returned as `deferred`, scheduled after all
   * normal content) and an `extra` slot is repeated right after itself. That is
   * the calendar meaning of "one day less / one day more for this module": the
   * module's block shrinks or grows and the rest shifts by the same amount.
   */
  const layoutPlan = (queue, directive) => {
    const days = []
    const deferred = []
    const pending = []
    const skip = new Set((directive?.skip ?? []).map(String))
    const extra = new Set((directive?.extra ?? []).map(String))
    let cursor = 0
    for (let day = 1; day <= PLAN_DAYS; day += 1) {
      const date = shift(PLAN_START, day - 1)
      if (day % 7 === 0) {
        days.push({ date, day, kind: 'recap' })
        continue
      }
      let slot
      let slotIndex = -1
      if (pending.length > 0) {
        const next = pending.shift()
        slot = next
        slotIndex = next.slotIndex
      } else {
        while (cursor < queue.length && skip.has(String(cursor))) {
          deferred.push(queue[cursor])
          cursor += 1
        }
        if (cursor < queue.length) {
          slotIndex = cursor
          slot = queue[cursor]
          cursor += 1
        }
      }
      if (slot === undefined) {
        days.push({ date, day, kind: 'mock' })
        continue
      }
      days.push({
        date,
        day,
        kind: slot.kind,
        module: slot.module,
        title: slot.title,
        no: slot.no,
        inLecture: slot.inLecture,
        days: slot.days,
        slot: slotIndex,
        repeat: slot.repeat === true,
        deferred: slot.deferred === true,
      })
      // One more day for a weak module: repeat this lecture as a drill day.
      if (slot.repeat !== true && extra.has(String(slotIndex))) {
        extra.delete(String(slotIndex))
        pending.push({ ...slot, kind: 'train', repeat: true, slotIndex })
      }
    }
    return { days, deferred }
  }

  /**
   * The plan as data: one article a day, plus 20 papers (10 years × 行测/申论)
   * spread over the first ten months. No lecture queue any more.
   */
  const planOf = () => {
    const days = []
    for (let index = 0; index < PLAN_DAYS; index += 1) {
      days.push({ date: shift(PLAN_START, index), day: index + 1, kind: 'article' })
    }
    const byMonth = new Map()
    for (const entry of days) {
      const month = entry.date.slice(0, 7)
      if (!byMonth.has(month)) byMonth.set(month, [])
      byMonth.get(month).push(entry)
    }
    const months = [...byMonth.keys()].sort()
    for (let index = 0; index < Math.min(PLAN_PAPER_YEARS.length, months.length); index += 1) {
      const monthDays = byMonth.get(months[index])
      const first = monthDays[Math.floor(monthDays.length / 3)]
      const second = monthDays[Math.floor((monthDays.length * 2) / 3)]
      if (first !== undefined) {
        first.kind = 'paper'
        first.paperKind = 'xingce'
        first.year = PLAN_PAPER_YEARS[index]
      }
      if (second !== undefined && second !== first) {
        second.kind = 'paper'
        second.paperKind = 'shenlun'
        second.year = PLAN_PAPER_YEARS[index]
      }
    }
    return days
  }

  const isSunday = (key) => {
    const [year, month, day] = key.split('-').map(Number)
    return new Date(year, month - 1, day).getDay() === 0
  }

  /** Every 7th day of the 300-day plan is a recap day: the app's weekly edge. */
  const isRecapDay = (key) => {
    if (key < PLAN_START) return false
    const [y1, m1, d1] = PLAN_START.split('-').map(Number)
    const [y2, m2, d2] = key.split('-').map(Number)
    const days = Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000) + 1
    return days > 0 && days % 7 === 0
  }

  /* ------------------------------------------------------- weekly rebalance */
  /** Fewer answered questions than this is noise, not a signal. */
  const REBALANCE_MIN_ITEMS = 6
  const REBALANCE_WINDOW_DAYS = 14
  const WEAK_ACCURACY = 70
  const STRONG_ACCURACY = 85

  /** Per-module right/total over the last two weeks, from graded practice only. */
  const moduleAccuracy = (state, key) => {
    const byId = new Map(state.questions.map((question) => [question.id, question]))
    const since = shift(key, -(REBALANCE_WINDOW_DAYS - 1))
    const buckets = new Map()
    for (const [entry, value] of state.answers.entries()) {
      const parts = entry.split('|')
      if (parts.length < 3) continue
      const [date, questionId, mode] = parts
      if (date < since || date > key) continue
      if (mode !== 'timed' && mode !== 'untimed' && mode !== 'mock') continue
      const question = byId.get(questionId)
      if (question === undefined || question.module === '') continue
      const bucket = buckets.get(question.module) ?? { total: 0, right: 0 }
      bucket.total += 1
      if (value.correct === true) bucket.right += 1
      buckets.set(question.module, bucket)
    }
    return buckets
  }

  /**
   * The cut itself, from the last two weeks of answers: a weak module's next
   * block grows by a day, a strong one's block loses its last day (that
   * lecture-day moves after all normal content). `state` must not already
   * contain today's rebalance.
   */
  const rebalanceOf = (state, key) => {
    const plan = planOf(state)
    const from = shift(key, 1)
    // Look two weeks ahead: a module's block can straddle the week boundary.
    const horizon = shift(key, 14)
    const upcoming = plan.filter((entry) => entry.date >= from && entry.date <= horizon && entry.no !== undefined)
    const skip = []
    const extra = []
    const decisions = []
    const buckets = [...moduleAccuracy(state, key).entries()].sort((left, right) => left[1].total - right[1].total)
    for (const [module, bucket] of buckets) {
      if (bucket.total < REBALANCE_MIN_ITEMS) continue
      const accuracy = Math.round((bucket.right / bucket.total) * 100)
      const slots = upcoming.filter((entry) => entry.module === module && entry.repeat !== true)
      if (slots.length === 0) continue
      if (accuracy < WEAK_ACCURACY) {
        // Very weak (under 50%) gets two extra days.
        const count = accuracy < 50 ? 2 : 1
        const targets = slots.slice(0, count)
        if (targets.length < count) continue
        for (const target of targets) extra.push(target.slot)
        decisions.push({ module, delta: count, accuracy, total: bucket.total })
        continue
      }
      if (accuracy >= STRONG_ACCURACY && slots.length >= 2) {
        // Drop one *training* day from its next block, never the teaching day:
        // a strong module spends one day less, the drill is what goes.
        const train = slots.filter((entry) => entry.kind === 'train')
        const target = (train.length > 0 ? train[train.length - 1] : slots[slots.length - 1])
        skip.push(target.slot)
        decisions.push({ module, delta: -1, accuracy, total: bucket.total })
      }
    }
    const summary = decisions
      .map((item) => `${item.module} ${item.delta > 0 ? '+' : '−'}${Math.abs(item.delta)} 天（正确率 ${item.accuracy}%）`)
      .join('，')
    return { at: key, directive: { skip, extra }, decisions, summary }
  }

  /** A shallow copy of the state without today's rebalance, so a re-cut is not stacked. */
  const withoutTodayRebalance = (state, key) => {
    const rebalances = new Map(state.rebalances ?? [])
    rebalances.delete(key)
    return { ...state, rebalances }
  }

  /* ---------------------------------------------------------------- files */

  const files = () => {
    try {
      return readdirSync(eventsDir)
        .filter((name) => /^\d{4}-\d{2}\.jsonl$/.test(name))
        .sort()
    } catch {
      return []
    }
  }

  const readEvents = () => {
    const out = []
    for (const name of files()) {
      let raw = ''
      try {
        raw = readFileSync(join(eventsDir, name), 'utf8')
      } catch {
        continue
      }
      for (const line of raw.split('\n')) {
        const trimmed = line.trim()
        if (trimmed === '') continue
        try {
          const parsed = JSON.parse(trimmed)
          if (parsed !== null && typeof parsed === 'object' && typeof parsed.type === 'string') {
            out.push(parsed)
          }
        } catch {
          /* a torn line must never take the whole month down */
        }
      }
    }
    return out
  }

  const append = (event) => {
    const at = event.at ?? nowLocal()
    const line = JSON.stringify({ ...event, at })
    appendFileSync(join(eventsDir, `${at.slice(0, 7)}.jsonl`), `${line}\n`, 'utf8')
    return { ...event, at }
  }

  const writeSnapshot = (state, key) => {
    const payload = {
      v: 2,
      builtAt: nowLocal(),
      eventCount: state.events.length,
      cards: state.cards.length,
      questions: state.questions.length,
      dueToday: dueCards(state, key).length,
      xp: state.xp,
      streak: streakOf(state, key),
    }
    // The snapshot is a cache: losing it must never fail a request.
    try {
      mkdirSync(stateDir, { recursive: true })
      writeFileSync(join(stateDir, 'snapshot.json'), `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    } catch (error) {
      ctx.logger?.warn?.(`focus-loop: snapshot not written: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /* ------------------------------------------------------------- materials */

  const extractText = (source, ext, outJson) => {
    if (!DOC_KINDS.includes(ext)) {
      try {
        return { text: readFileSync(source, 'utf8'), kind: ext }
      } catch (error) {
        return { text: '', warning: 'read-failed', kind: ext, detail: String(error?.message ?? '') }
      }
    }
    if (!existsSync(pythonPath)) return { text: '', warning: 'python-missing', kind: ext }
    const script = join(pluginDir, 'scripts', 'extract.py')
    if (!existsSync(script)) return { text: '', warning: 'extractor-missing', kind: ext }
    const run = spawnSync(pythonPath, [script, source, outJson], {
      timeout: 120000,
      windowsHide: true,
      env: {
        ...process.env,
        ...(vendorPath === '' ? {} : { PYTHONPATH: vendorPath }),
        PYTHONIOENCODING: 'utf-8',
      },
    })
    if (run.error !== undefined || run.status !== 0) {
      return {
        text: '',
        warning: 'extract-failed',
        kind: ext,
        detail: String(run.error?.message ?? run.stderr ?? '').slice(0, 300),
      }
    }
    try {
      return JSON.parse(readFileSync(outJson, 'utf8'))
    } catch {
      return { text: '', warning: 'extract-unreadable', kind: ext }
    }
  }

  /**
   * Rule-based "auto explain": where can this article be used, and which
   * sentence is worth memorising. No model, no network, no money.
   * 国考评论文的结构通常是「是什么—为什么—怎么办」，所以对策句优先从后半段找。
   */
  const EXPLAIN_ACTION = /(必须|应当|应该|需要|要加强|完善|推动|健全|构建|坚持|落实|建立|强化|优化|深化|提升|加快|严控|杜绝|防止|用好|管住)/
  const EXPLAIN_PROBLEM = /(问题|不足|短板|困境|难题|压力|风险|矛盾|缺位|滞后|隐患)/
  const EXPLAIN_ANALYSIS = /(意义|影响|原因|体现了|折射出|根源|本质上)/
  const EXPLAIN_DOC = /(倡议书|宣传|通知|公开信|动员|致信)/
  const EXPLAIN_CONCLUSION = /(总之|因此|可见|归根到底|说到底|唯有)/

  const explainOf = (clean, sentences) => {
    const total = sentences.length
    if (total === 0) return null
    const where = (index) => (index < total * 0.34 ? 'head' : index < total * 0.67 ? 'mid' : 'tail')
    // 对策句：只取后半段、长度像一句完整的话、动词打头的那种。
    const policy = []
    for (let index = Math.floor(total * 0.4); index < total; index += 1) {
      const sentence = sentences[index]
      if (!EXPLAIN_ACTION.test(sentence)) continue
      if (sentence.length < 14 || sentence.length > 80) continue
      if (policy.some((item) => item.text === sentence)) continue
      policy.push({ text: sentence, where: where(index) })
      if (policy.length >= 3) break
    }
    const useFor = []
    if (policy.length > 0) useFor.push('提出对策')
    if (EXPLAIN_PROBLEM.test(clean)) useFor.push('归纳概括')
    if (EXPLAIN_ANALYSIS.test(clean)) useFor.push('综合分析')
    if (EXPLAIN_DOC.test(clean)) useFor.push('贯彻执行')
    if (EXPLAIN_CONCLUSION.test(clean)) useFor.push('大作文')
    if (useFor.length === 0) useFor.push('归纳概括')
    const note =
      policy.length === 0
        ? '没找到明显的对策句：这篇更像在讲道理，适合抓论点和句式，对策自己补。'
        : `后半篇有 ${policy.length} 句可以直接改成对策（主体 + 做法 + 效果）；背的时候遮住原文，自己复原一遍。`
    return { useFor, recite: policy.slice(0, 2), note, source: 'rule' }
  }

  /** Rule-based first pass: summary, reusable sentences, topic. No model call. */
  const analyzeText = (text) => {
    const clean = text.replace(/\[\[p\d+\]\]/g, '\n').replace(/[ \t]+/g, ' ')
    const sentences = clean
      .split(/[。！？\n]/)
      .map((sentence) => sentence.trim())
      .filter((sentence) => sentence.length >= 12)
    const summary = (sentences[0] ?? clean.trim().slice(0, 60)).slice(0, 60)
    const quotes = sentences
      .filter((sentence) => /必须|应当|需要|关键|重在|要/.test(sentence))
      .slice(0, 3)
      .map((sentence) => sentence.slice(0, 60))
    let topic = ''
    let best = 0
    for (const [name, words] of Object.entries(TOPIC_WORDS)) {
      const score = words.reduce((sum, word) => sum + (clean.split(word).length - 1), 0)
      if (score > best) {
        best = score
        topic = name
      }
    }
    return { summary, quotes, topic, explain: explainOf(clean, sentences), source: 'rule' }
  }

  /** 行测 / 申论 paper tag: decided by the file name, never guessed from content. */
  const paperFromName = (name) => {
    const value = String(name ?? '')
    if (/申论/.test(value)) return 'shenlun'
    if (/行测|行政职业能力/.test(value)) return 'xingce'
    return ''
  }

  /**
   * Article date from the URL: people.com.cn uses /n1/2026/1116/c… patterns and
   * the paper layout uses /20261116/. Returns '' rather than a guessed date.
   */
  const dateFromUrl = (url) => {
    const value = String(url ?? '')
    const build = (year, month, day) => {
      const m = Number(month)
      const d = Number(day)
      return m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${year}-${month}-${day}` : ''
    }
    const patterns = [
      /\/(20\d{2})\/(\d{2})(\d{2})\//,
      // 人民日报版面页：/rmrb/pc/layout/202611/16/node_05.html
      /\/(20\d{2})(\d{2})\/(\d{2})\//,
      /\/(20\d{2})(\d{2})(\d{2})\//,
      /\/(20\d{2})-(\d{2})-(\d{2})(?:\/|$)/,
    ]
    for (const pattern of patterns) {
      const hit = pattern.exec(value)
      if (hit === null) continue
      const date = build(hit[1], hit[2], hit[3])
      if (date !== '') return date
    }
    return ''
  }

  /** Human name of a source host; 人民网 variants collapse to one name. */
  const sourceHost = (url) => {
    try {
      const host = new URL(String(url)).hostname.replace(/^www\./i, '')
      if (/people\.com\.cn$/i.test(host)) return '人民网'
      if (/github\.com$/i.test(host)) return 'GitHub'
      return host
    } catch {
      return ''
    }
  }

  /**
   * Where a question came from: a piece of 素材 (label + date), or a 真题
   * (行测/申论 + year). Displayed on the 错题 page.
   */
  const materialSourceOf = (material) => {
    if (material === null || material === undefined) return null
    if (material.kind === 'article') {
      const label =
        material.sourceLabel ||
        (typeof material.edition === 'string' && material.edition !== ''
          ? String(material.edition).split(' ')[0]
          : '') ||
        sourceHost(material.sourceUrl)
      return {
        type: 'article',
        year: '',
        label: label || '',
        date: material.articleDate || dateFromUrl(material.sourceUrl) || String(material.createdAt ?? '').slice(0, 10),
        materialId: material.id,
        materialTitle: String(material.title || material.name || '').replace(/\.(txt|pdf|docx?|md)$/i, ''),
        materialKind: 'article',
      }
    }
    const yearHit = /(20\d{2})/.exec(`${material.title ?? ''} ${material.name ?? ''} ${material.edition ?? ''}`)
    return {
      type: (material.paper || paperFromName(material.name)) === 'shenlun' ? 'shenlun' : 'xingce',
      year:
        yearHit === null
          ? typeof material.articleDate === 'string'
            ? material.articleDate.slice(0, 4)
            : ''
          : yearHit[1],
      label: '',
      date: '',
      materialId: material.id,
      materialTitle: String(material.title || material.name || '').replace(/\.(txt|pdf|docx?|md)$/i, ''),
      materialKind: material.kind,
    }
  }

  const questionSourceFields = (material, body) => {
    const source = materialSourceOf(material)
    if (source !== null) return source
    return {
      type: ['article', 'xingce', 'shenlun'].includes(body?.sourceType) ? body.sourceType : '',
      year: String(body?.sourceYear ?? '').replace(/[^\d]/g, '').slice(0, 4),
      label: String(body?.sourceLabel ?? '').trim().slice(0, 60),
      date: String(body?.sourceDate ?? '').trim().slice(0, 10),
    }
  }

  const questionOptions = (value) => {
    if (!Array.isArray(value)) return []
    const out = []
    for (const item of value.slice(0, 10)) {
      if (item === null || typeof item !== 'object') continue
      const letter = String(item.letter ?? '').trim().toUpperCase().slice(0, 2)
      const text = String(item.text ?? '').trim().slice(0, 500)
      if (text === '') continue
      out.push({ letter, text })
    }
    return out
  }

  const questionKeyOf = (value) => String(value ?? '').trim().toUpperCase().slice(0, 4)

  const saveMaterial = (name, buffer, extra = {}) => {
    const ext = extname(name).toLowerCase().replace('.', '')
    if (ext === '') return { ok: false, error: 'name-required' }
    const isImage = IMAGE_KINDS.includes(ext)
    if (!TEXT_KINDS.includes(ext) && !isImage) return { ok: false, error: 'unsupported-kind', kind: ext }
    const sha256 = createHash('sha256').update(buffer).digest('hex')
    // Same bytes twice is the same paper: refuse instead of piling up duplicates.
    const duplicate = fold(readEvents()).materials.find((item) => item.sha256 === sha256)
    if (duplicate !== undefined) {
      return { ok: false, error: 'duplicate', existing: duplicate.id, name: duplicate.name }
    }
    const id = `mat_${randomUUID().slice(0, 8)}`
    const dir = join(materialsDir, id)
    mkdirSync(dir, { recursive: true })
    const original = join(dir, `original.${ext}`)
    writeFileSync(original, buffer)
    const extracted = isImage
      ? { text: '', warning: 'image-no-ocr' }
      : extractText(original, ext, join(dir, 'extracted.json'))
    const text = typeof extracted.text === 'string' ? extracted.text : ''
    writeFileSync(join(dir, 'text.md'), text, 'utf8')
    const auto = isImage || text.trim() === '' ? null : analyzeText(text)
    const meta = {
      id,
      name,
      ext,
      chars: text.length,
      pages: typeof extracted.pages === 'number' ? extracted.pages : null,
      warning: typeof extracted.warning === 'string' ? extracted.warning : null,
      createdAt: nowLocal(),
      kind: isImage ? 'essay' : extra.kind === 'exam' ? 'exam' : 'article',
      paper: paperFromName(name) || (isImage ? 'shenlun' : ''),
      auto,
      sourceKind: extra.sourceKind ?? null,
      sha256,
      sourceUrl: extra.sourceUrl ?? null,
      // Where it came from and when it was published, shown under the title.
      sourceLabel: typeof extra.sourceLabel === 'string' && extra.sourceLabel !== '' ? extra.sourceLabel : null,
      articleDate: typeof extra.articleDate === 'string' && extra.articleDate !== '' ? extra.articleDate : null,
      edition: extra.edition ?? null,
      license: extra.license ?? null,
    }
    writeFileSync(join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
    append({
      type: 'material.add',
      payload: {
        materialId: id,
        name,
        ext,
        chars: meta.chars,
        pages: meta.pages,
        warning: meta.warning,
        kind: meta.kind,
        paper: meta.paper,
        auto: meta.auto,
        sha256: meta.sha256,
        sourceKind: meta.sourceKind,
        sourceUrl: meta.sourceUrl,
        sourceLabel: meta.sourceLabel,
        articleDate: meta.articleDate,
        edition: meta.edition,
        license: meta.license,
      },
    })
    return { ok: true, meta }
  }

  const readMaterial = (id) => {
    if (typeof id !== 'string' || !/^mat_[A-Za-z0-9]+$/.test(id)) return null
    const dir = join(materialsDir, id)
    if (!existsSync(dir)) return null
    let meta = null
    try {
      meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
    } catch {
      return null
    }
    let text = ''
    try {
      text = readFileSync(join(dir, 'text.md'), 'utf8')
    } catch {
      text = ''
    }
    const truncated = text.length > MAX_TEXT_RETURN
    return { meta, text: truncated ? text.slice(0, MAX_TEXT_RETURN) : text, truncated }
  }

  /* --------------------------------------------------------------- network */

  const httpGet = async (url, headers = {}, timeoutMs = 30000) => {
    const response = await fetch(url, {
      headers: { 'user-agent': 'focus-loop/0.4 (personal study tool)', ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    })
    const buffer = Buffer.from(await response.arrayBuffer())
    const type = response.headers.get('content-type') ?? ''
    const charsetMatch = /charset=([\w-]+)/i.exec(type)
    let text = ''
    try {
      text = new TextDecoder(charsetMatch ? charsetMatch[1].toLowerCase() : 'utf-8').decode(buffer)
    } catch {
      text = buffer.toString('utf8')
    }
    return { status: response.status, buffer, text, type }
  }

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
    copy: '©',
  }

  const decodeEntities = (value) =>
    value
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
      .replace(/&([a-z]+);/gi, (all, name) => ENTITIES[name.toLowerCase()] ?? all)

  /** HTML fragment → readable text. Good enough for 人民网 article markup. */
  const toText = (html) =>
    decodeEntities(
      html
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>/gi, '\n')
        .replace(/<[^>]+>/g, ''),
    )
      .replace(/\r/g, '')
      .replace(/[ \t\u00a0]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()

  const parseLayout = (html, baseUrl) => {
    const links = []
    const seen = new Set()
    const pattern = /<a\b[^>]*\bhref=["']([^"']+content_\d+\.html)["'][^>]*>([\s\S]{2,160}?)<\/a>/gi
    for (const match of html.matchAll(pattern)) {
      const title = toText(match[2]).replace(/\s+/g, ' ').trim()
      if (title === '' || title.includes('本版责编') || title === '图片报道') continue
      let url = ''
      try {
        url = new URL(match[1], baseUrl).href
      } catch {
        continue
      }
      if (seen.has(url)) continue
      seen.add(url)
      links.push({ title, url })
    }
    return links
  }

  /** Paragraphs only: keeps the article body and drops navigation, headers, footers. */
  const paragraphsText = (html) => {
    const cleaned = html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
    const blocks = []
    for (const match of cleaned.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
      const text = toText(match[1]).replace(/\s+/g, ' ').trim()
      if (text.length >= 20) blocks.push(text)
    }
    return blocks.join('\n')
  }

  const parseArticle = (html) => {
    const grab = (pattern) => {
      const hit = pattern.exec(html)
      return hit === null ? '' : toText(hit[1]).replace(/\s*\n\s*/g, ' ').trim()
    }
    const title = grab(/<h1[^>]*>([\s\S]*?)<\/h1>/)
    const subtitle = grab(/<h2[^>]*>([\s\S]*?)<\/h2>/)
    const byline = grab(/<p[^>]+class="sec"[^>]*>([\s\S]*?)<\/p>/)
    let body = ''
    const start = html.indexOf('<!--enpcontent-->')
    const end = html.indexOf('<!--/enpcontent-->')
    if (start >= 0 && end > start) {
      body = toText(html.slice(start + 17, end))
    } else {
      const open = html.indexOf('id="ozoom"')
      if (open >= 0) body = toText(html.slice(open, open + 60000))
    }
    // Generic sites: shared extractor keeps the body and drops chrome.
    if (body.length < 300) {
      const generic = extractArticle(html, title)
      if (generic.body.length > body.length) body = generic.body
    }
    return { title, subtitle, byline, body }
  }

  const pullRrmb = async (body) => {
    const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date ?? '')) ? String(body.date) : today()
    const layoutUrl = RMRB_LAYOUT(dateKey)
    let page
    try {
      page = await httpGet(layoutUrl)
    } catch (error) {
      return { ok: false, error: 'network', detail: String(error?.message ?? error).slice(0, 160) }
    }
    if (page.status !== 200) return { ok: false, error: 'layout-unreachable', status: page.status }
    const links = parseLayout(page.text, layoutUrl)
    if (links.length === 0) return { ok: false, error: 'layout-empty' }

    const known = new Set(fold(readEvents()).materials.map((item) => item.sourceUrl).filter(Boolean))
    // One click pulls one article; `limit` lets the panel pull the whole page at once.
    const limit = Math.min(MAX_PULL, Math.max(1, Number(body.limit) || 1))
    const fresh = links.filter((link) => !known.has(link.url)).slice(0, limit)
    if (fresh.length === 0) return { ok: true, added: [], skipped: links.length, note: 'all-known' }

    const added = []
    const startedAt = Date.now()
    for (const link of fresh) {
      if (Date.now() - startedAt > PULL_BUDGET_MS) break
      let article
      try {
        article = await httpGet(link.url)
      } catch {
        continue
      }
      if (article.status !== 200) continue
      const parsed = parseArticle(article.text)
      if (parsed.body.length < 120) continue
      const text = [
        `# ${parsed.title || link.title}`,
        parsed.subtitle === '' ? '' : `> ${parsed.subtitle}`,
        parsed.byline === '' ? '' : parsed.byline,
        `来源：${link.url}`,
        '',
        parsed.body,
      ]
        .filter((line) => line !== '')
        .join('\n')
      const saved = saveMaterial(`${(parsed.title || link.title).slice(0, 100)}.txt`, Buffer.from(text, 'utf8'), {
        sourceKind: 'rmrb',
        sourceUrl: link.url,
        sourceLabel: '人民日报',
        articleDate: dateKey,
        edition: `人民日报 ${dateKey} 第 05 版`,
        license: '仅个人学习使用，不二次分发',
      })
      if (saved.ok === true) added.push({ id: saved.meta.id, title: parsed.title || link.title, chars: saved.meta.chars })
    }
    if (added.length === 0) return { ok: false, error: 'no-article-extracted', tried: fresh.length }
    return { ok: true, added, tried: fresh.length, layoutUrl }
  }

  const examListing = async (dir = EXAM_DIR) => {
    const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/${encodeURIComponent(dir)}?ref=main`
    let page
    try {
      page = await httpGet(url, { accept: 'application/vnd.github+json' })
    } catch (error) {
      return { ok: false, error: 'network', detail: String(error?.message ?? error).slice(0, 160) }
    }
    if (page.status !== 200) return { ok: false, error: 'github-unreachable', status: page.status }
    let list
    try {
      list = JSON.parse(page.text)
    } catch {
      return { ok: false, error: 'github-unreadable' }
    }
    if (!Array.isArray(list)) return { ok: false, error: 'github-unreadable' }
    const files = list
      .filter((item) => item.type === 'file' && /\.pdf$/i.test(item.name))
      .map((item) => ({ name: item.name, path: item.path, size: item.size, sha: item.sha }))
    return { ok: true, files, repo: GITHUB_REPO, dir }
  }

  const pullExam = async (body) => {
    const path = String(body.path ?? '')
    if ((!path.startsWith(`${EXAM_DIR}/`) && !path.startsWith(`${ANSWERS_DIR}/`)) || path.includes('..') || !/\.pdf$/i.test(path)) {
      return { ok: false, error: 'bad-path' }
    }
    const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/${encodeURIComponent(path)}?ref=main`
    let file
    try {
      file = await httpGet(url, { accept: 'application/vnd.github.raw' }, 180000)
    } catch (error) {
      return { ok: false, error: 'network', detail: String(error?.message ?? error).slice(0, 160) }
    }
    if (file.status !== 200) return { ok: false, error: 'download-failed', status: file.status }
    if (file.buffer.length < 1000) return { ok: false, error: 'download-empty' }
    const sha256 = createHash('sha256').update(file.buffer).digest('hex')
    const name = path.split('/').pop()
    const saved = saveMaterial(name, file.buffer, {
      kind: 'exam',
      sourceKind: 'github',
      sourceUrl: `https://github.com/${GITHUB_REPO}/blob/main/${path}`,
      sha256,
      license: '第三方整理，非官方发布，仅个人学习使用',
    })
    if (saved.ok !== true) return saved
    // An answer sheet matches the papers it belongs to without any extra click.
    if (name.includes('答案')) {
      const auto = await act({ type: 'answer.attach', materialId: saved.meta.id })
      return { ok: true, meta: saved.meta, answers: auto }
    }
    return { ok: true, meta: saved.meta }
  }

  /* --------------------------------------------------------------- sources */

  /** One pull fetches at most this many articles; the UI lets it be 1–50. */
  const MAX_PULL = 50
  /** How long one pull may spend fetching before it returns what it has. */
  const PULL_BUDGET_MS = 120000

  const clampLimit = (value, fallback) => {
    const number = Number(value)
    if (!Number.isFinite(number) || number <= 0) return fallback
    return Math.max(1, Math.min(MAX_PULL, Math.round(number)))
  }

  /**
   * Effective per-pull count. URL sources stored a placeholder `1` before the
   * number was configurable, so an entry without `limitSet` defaults to 8;
   * 人民日报 sources keep their historical 1 (today's one) / 8 (whole page).
   */
  const sourceLimit = (source) => {
    if (source?.kind === 'rmrb') return clampLimit(source.limit, 1)
    return clampLimit(source?.limitSet === true ? source.limit : undefined, 8)
  }

  const readSources = () => {
    let list
    try {
      const parsed = JSON.parse(readFileSync(sourcesFile, 'utf8'))
      list = Array.isArray(parsed.sources) ? parsed.sources : DEFAULT_SOURCES
    } catch {
      list = DEFAULT_SOURCES
    }
    return list.map((entry) => ({ ...entry, limit: sourceLimit(entry) }))
  }

  const writeSources = (list) => {
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(sourcesFile, `${JSON.stringify({ sources: list }, null, 2)}\n`, 'utf8')
  }

  /* -------------------------------------------------------------- settings */
  /**
   * Grading settings live next to the sources, not in the event log: they are
   * configuration, not study history, and losing them must not corrupt a day.
   * The model is a DSH provider route plus an exact catalog model id.
   */
  const GRADE_FIELDS = [
    'summary',
    'why',
    'keywords',
    'quotes',
    'thesis',
    'points',
    'evidence',
    'methods',
    'opening',
    'closing',
    'recall',
  ]
  const DEFAULT_GRADE_FIELDS = ['summary', 'why', 'thesis', 'points', 'recall']
  const GRADE_LABELS = {
    summary: '一句话摘要',
    why: '为什么值得读',
    keywords: '关键词',
    quotes: '可套用句式',
    thesis: '中心论点',
    points: '分论点',
    evidence: '论据类型',
    methods: '论证方法',
    opening: '可借鉴的开头',
    closing: '可借鉴的结尾',
    recall: '复述',
  }
  const settingsFile = join(stateDir, 'settings.json')

  /* ---------------------------------------------------- breakdown fields */
  /**
   * The breakdown form is user-shaped config, not study history: it lives in
   * settings.json next to the grade config. Built-in fields keep their id
   * forever (events reference them) and may only be renamed or reordered;
   * custom ones get a `cf_…` id and can be added, renamed, removed.
   */
  const CUSTOM_FIELD_ID = /^cf_[a-z0-9]{4,12}$/
  const MAX_FIELDS = 24
  const MAX_FIELD_LABEL = 20

  const defaultFields = () => GRADE_FIELDS.map((id) => ({ id, label: GRADE_LABELS[id], kind: 'builtin' }))

  /**
   * Breakdown fields, in display order. Built-ins keep their shipped id (events
   * reference it) but can be renamed, reordered **and removed**; custom ones get
   * a `cf_…` id. `article.save` only requires what the form still shows.
   */
  const normalizeFields = (value) => {
    const out = []
    const seen = new Set()
    for (const entry of Array.isArray(value) ? value : []) {
      const id = String(entry?.id ?? '').trim()
      const builtin = GRADE_FIELDS.includes(id)
      if (!builtin && !CUSTOM_FIELD_ID.test(id)) continue
      if (seen.has(id)) continue
      const label = String(entry?.label ?? '').trim().slice(0, MAX_FIELD_LABEL) || (builtin ? GRADE_LABELS[id] : '')
      if (label === '') continue
      seen.add(id)
      out.push({ id, label, kind: builtin ? 'builtin' : 'custom' })
      if (out.length >= MAX_FIELDS) break
    }
    return out.length === 0 ? defaultFields() : out
  }

  /** Custom values live in `material.custom`; built-ins stay top-level. */
  const fieldValue = (material, field) => {
    const id = typeof field === 'string' ? field : String(field?.id ?? '')
    if (CUSTOM_FIELD_ID.test(id)) {
      const custom = material?.custom !== null && typeof material?.custom === 'object' ? material.custom : {}
      return String(custom[id] ?? '')
    }
    const raw = material?.[id]
    return Array.isArray(raw) ? raw.join('、') : String(raw ?? '')
  }

  /** Topics are user-editable; the built-in table is only the starting point. */
  const normalizeTopics = (value) => {
    const list = (Array.isArray(value) ? value : [])
      .map((topic) => String(topic).trim())
      .filter((topic) => topic.length >= 1 && topic.length <= 20)
    return list.length > 0 ? [...new Set(list)] : [...TOPICS]
  }

  /** 素材阅读版式：申论试卷正文默认宋体五号；行测试卷可用仿宋小四。 */
  const DISPLAY_FONTS = ['serif', 'fangsong', 'sans']
  const DISPLAY_SIZES = ['wu', 'xiaosi', 'si', 'xiaosan', 'san']
  const FEEDBACK_SIZES = ['small', 'medium', 'large', 'xlarge']
  const normalizeDisplay = (value) => {
    const raw = value !== null && typeof value === 'object' ? value : {}
    return {
      font: DISPLAY_FONTS.includes(raw.font) ? raw.font : 'serif',
      size: DISPLAY_SIZES.includes(raw.size) ? raw.size : 'wu',
      feedbackSize: FEEDBACK_SIZES.includes(raw.feedbackSize) ? raw.feedbackSize : 'medium',
    }
  }

  /** 元 per million tokens; 0 means "do not estimate money". */
  const normalizePricing = (value) => ({
    inputPerM: Math.max(0, Number(value?.inputPerM) || 0),
    outputPerM: Math.max(0, Number(value?.outputPerM) || 0),
  })

  const normalizeGrade = (value, knownFields) => {
    const raw = value !== null && typeof value === 'object' ? value : {}
    const known = Array.isArray(knownFields) && knownFields.length > 0 ? knownFields : GRADE_FIELDS
    const fields = (Array.isArray(raw.fields) ? raw.fields : [])
      .map((field) => String(field))
      .filter((field) => known.includes(field))
    // A fresh install ticks the shipped default; once 拆解设置 removed those
    // fields, fall back to the first few that still exist instead of ids that
    // have no input left.
    const shipped = DEFAULT_GRADE_FIELDS.filter((id) => known.includes(id))
    const fallback = shipped.length > 0 ? shipped : known.slice(0, 5)
    return {
      fields: fields.length > 0 ? [...new Set(fields)] : fallback,
      provider: typeof raw.provider === 'string' ? raw.provider.trim() : '',
      model: typeof raw.model === 'string' ? raw.model.trim() : '',
      style: GRADING_STYLES.includes(raw.style) ? raw.style : 'standard',
      pricing: normalizePricing(raw.pricing),
    }
  }

  const readSettings = () => {
    try {
      const parsed = JSON.parse(readFileSync(settingsFile, 'utf8'))
      const fields = normalizeFields(parsed?.fields)
      return {
        grade: normalizeGrade(parsed?.grade, fields.map((field) => field.id)),
        topics: normalizeTopics(parsed?.topics),
        display: normalizeDisplay(parsed?.display),
        fields,
      }
    } catch {
      const fields = defaultFields()
      return {
        grade: normalizeGrade(null, fields.map((field) => field.id)),
        topics: normalizeTopics(null),
        display: normalizeDisplay(null),
        fields,
      }
    }
  }

  const writeSettings = (settings) => {
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  }

  /* ----------------------------------------------------------------- model */

  /** The DSH LLM service, or null when this profile has no provider adapter. */
  const llmService = () => {
    try {
      return ctx.get('llm') ?? null
    } catch {
      return null
    }
  }

  /** Every model the mounted provider adapters advertise, in catalog order. */
  const modelCatalog = async () => {
    const llm = llmService()
    if (llm === null) return { ok: false, error: 'llm-unavailable', models: [] }
    let providers
    try {
      providers = llm.listProviders()
    } catch {
      return { ok: false, error: 'llm-unavailable', models: [] }
    }
    const models = []
    const errors = []
    for (const provider of Array.isArray(providers) ? providers : []) {
      const id = typeof provider?.id === 'string' ? provider.id : ''
      if (id === '') continue
      let list
      try {
        list = await llm.listModels(id)
      } catch (error) {
        // One broken adapter must not hide the models the others advertise.
        errors.push(`${id}: ${String(error?.code ?? error?.message ?? 'error')}`)
        continue
      }
      for (const model of Array.isArray(list) ? list : []) {
        if (typeof model?.id !== 'string' || model.id === '') continue
        models.push({
          provider: id,
          id: model.id,
          name: typeof model.name === 'string' && model.name !== '' ? model.name : model.id,
        })
      }
    }
    return { ok: true, models, errors }
  }

  /** Token counts from a `usage` chunk, whichever field names the adapter uses. */
  const normalizeUsage = (usage) => {
    if (usage === null || typeof usage !== 'object') return null
    const input = Number(usage.inputTokens ?? usage.promptTokens ?? usage.input ?? usage.input_tokens ?? 0) || 0
    const output = Number(usage.outputTokens ?? usage.completionTokens ?? usage.output ?? usage.output_tokens ?? 0) || 0
    return input === 0 && output === 0 ? null : { input, output }
  }

  /** One text-only call through the LLM service; returns the joined text. */
  const completeText = async ({ provider, model, prompt, maxTokens = 1200 }) => {
    const llm = llmService()
    if (llm === null) return { ok: false, error: 'llm-unavailable' }
    let text = ''
    let failure = ''
    let usage = null
    try {
      const stream = llm.stream({
        provider,
        model,
        maxTokens,
        // A stuck provider must not hold the HTTP request open forever.
        signal: AbortSignal.timeout(90000),
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      })
      for await (const chunk of stream) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
          text += chunk.text
        } else if (chunk?.type === 'usage') {
          usage = normalizeUsage(chunk.usage ?? chunk)
        } else if (chunk?.type === 'finish') {
          usage = normalizeUsage(chunk.usage) ?? usage
          const kind = chunk.reason?.kind
          if (kind === 'error' || kind === 'aborted') failure = String(chunk.reason?.failure?.code ?? kind)
        }
      }
    } catch (error) {
      failure = String(error?.code ?? error?.message ?? 'model-failed')
    }
    if (failure !== '') return { ok: false, error: failure }
    if (text.trim() === '') return { ok: false, error: 'empty-response' }
    return { ok: true, text, usage }
  }

  /**
   * Keys may be English ids, the label the user renamed the field to, or
   * label-prefixed text. `defs` is the live field list from settings.json.
   */
  const fieldOfKey = (key, defs) => {
    const name = String(key ?? '').trim()
    const list = Array.isArray(defs) && defs.length > 0 ? defs : defaultFields()
    const byId = list.find((field) => field.id === name)
    if (byId !== undefined) return byId.id
    const byLabel = list.find((field) => field.label === name)
    if (byLabel !== undefined) return byLabel.id
    // Longest label first, so "中心论点" wins over a "中心" field.
    const byPrefix = [...list]
      .sort((left, right) => right.label.length - left.label.length)
      .find((field) => field.label !== '' && name.startsWith(field.label))
    return byPrefix === undefined ? null : byPrefix.id
  }

  /** Normalize one model reply's `fixes` into {field: {good, bad, fix}}. */
  const normalizeFixes = (raw, defs) => {
    const fixes = {}
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return fixes
    for (const [key, value] of Object.entries(raw)) {
      const field = fieldOfKey(key, defs)
      if (field === null) continue
      const note =
        typeof value === 'string'
          ? { good: '', bad: '', fix: value.trim().slice(0, 300) }
          : value !== null && typeof value === 'object'
            ? {
                good: String(value.good ?? '').trim().slice(0, 200),
                bad: String(value.bad ?? '').trim().slice(0, 200),
                fix: String(value.fix ?? value.how ?? '').trim().slice(0, 300),
              }
            : null
      if (note === null) continue
      if (note.good === '' && note.bad === '' && note.fix === '') continue
      fixes[field] = note
    }
    return fixes
  }

  /** Read one JSON object out of a model reply, tolerating fences and prose. */
  const parseScoreJson = (text, defs) => {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    let parsed
    try {
      parsed = JSON.parse(text.slice(start, end + 1))
    } catch {
      return null
    }
    const score = Number(parsed?.score)
    if (!Number.isFinite(score)) return null
    return {
      score: Math.max(0, Math.min(100, Math.round(score))),
      comment: String(parsed?.comment ?? '').trim().slice(0, 300),
      advice: String(parsed?.advice ?? '').trim().slice(0, 300),
      fixes: normalizeFixes(parsed?.fixes, defs),
    }
  }

  /** A reply that contains only `fixes` (the second, focused request). */
  const parseFixesOnly = (text, defs) => {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) return {}
    try {
      const parsed = JSON.parse(text.slice(start, end + 1))
      return normalizeFixes(parsed?.fixes ?? parsed, defs)
    } catch {
      return {}
    }
  }

  /** The graded fields, one per line, with the field id so keys stay stable. */
  const fieldLines = (material, fields, defs) => {
    const lines = []
    for (const field of fields) {
      const def = Array.isArray(defs) ? defs.find((entry) => entry.id === field) : undefined
      const label = def?.label ?? GRADE_LABELS[field] ?? field
      const value = fieldValue(material, field).trim()
      lines.push(`${field}（${label}）：${value}`)
    }
    return lines
  }

  const gradePrompt = (material, fields, body, defs) => {
    const lines = [
      '你是国考申论素材批改员。下面是一篇文章，以及学习者对它的拆解。',
      '必须完成两部分，缺一不可：',
      'A. 打分：score（0–100 整数）、comment（总评≤50字）、advice（最该改的一条≤50字）。',
      'B. 逐字段批注：对下面给出的**每一个**字段写三段——',
      '   good：哪里写得好，具体到词句（≤40字，没有就写空串）；',
      '   bad：哪里不够或错在哪，指出具体缺失/误读（≤40字，没有就写空串）；',
      '   fix：怎么改，给出可直接替换的写法或补充方向（≤50字，没有就写空串）。',
      '不许写"不错""需要加强"这类空话；不许跳过任何字段。',
      '只输出一个 JSON 对象，不要代码块、不要多余解释，格式如下：',
      '{"score": 66, "comment": "…", "advice": "…", "fixes": {"summary": {"good": "…", "bad": "…", "fix": "…"}, "points": {"good": "…", "bad": "…", "fix": "…"}}}',
      'fixes 的键只能用这些 id：' + fields.join(', ') + '。',
      '',
      `文章标题：${material.title || material.name}`,
      `原文（截取）：${body}`,
    ]
    return lines.concat(fieldLines(material, fields, defs)).join('\n')
  }

  /** Focused retry used when the first reply forgot the per-field notes. */
  const fixesPrompt = (material, fields, body, defs) => {
    const lines = [
      '这次只做一件事：给下面的每个字段写批注，不要打分、不要总评、不要解释。',
      '每个字段都要有 good / bad / fix 三段（各≤40字，确实没有就写空串）。',
      '不许写"不错""需要加强"这类空话，要引用原文或指出具体缺失。',
      '只输出一个 JSON 对象，格式：',
      '{"fixes": {"summary": {"good": "…", "bad": "…", "fix": "…"}, "points": {"good": "…", "bad": "…", "fix": "…"}}}',
      'fixes 的键只能用：' + fields.join(', ') + '。',
      '',
      `文章标题：${material.title || material.name}`,
      `原文（截取）：${body}`,
    ]
    return lines.concat(fieldLines(material, fields, defs)).join('\n')
  }

  /**
   * Prompt for the five 申论 questions. The model must anchor every stem in the
   * article itself; scores and word limits are fixed by EXAM_KINDS and never
   * come from the model.
   */
  const examPrompt = (material, text) =>
    [
      '你是国考申论命题人。下面是一篇评论文章，请只根据这篇正文，按真卷的五种作答要求各出一道题。',
      '硬性要求：',
      '1. 题干必须引用文章里的具体对象、做法、观点或原句，不能写成“某市 / 某材料”这种通用模板；',
      '2. 问法、难度、语气贴近国考申论真题；',
      '3. 每题给 2–4 条作答要求，照真卷写法（如“观点明确，分析全面”“不超过 250 字”）；',
      '4. 只输出一个 JSON 数组，不要代码块、不要解释，格式：',
      '[{"kind":"summary","stem":"…","requirements":["…","…"]}, …]',
      '5. kind 只能是 summary / view / comment / advice / essay，五类各一条，顺序固定。',
      '',
      '五类固定分值/字数（不要在题干里改）：',
      'summary 归纳概括 10 分 ≤250 字；view 谈谈看法 15 分 ≤350 字；comment 写短评 20 分 ≤450 字；advice 对策建议 20 分 ≤400 字；essay 写文章 35 分 1000–1200 字。',
      '',
      `文章标题：${material.title || material.name}`,
      `正文（截取）：${text}`,
    ].join('\n')

  /** Pull exactly one question per kind out of the model reply, or null. */
  const parseExamQuestions = (text) => {
    const start = text.indexOf('[')
    const end = text.lastIndexOf(']')
    if (start < 0 || end <= start) return null
    let parsed
    try {
      parsed = JSON.parse(text.slice(start, end + 1))
    } catch {
      return null
    }
    if (!Array.isArray(parsed)) return null
    const out = []
    for (const spec of EXAM_KINDS) {
      const raw = parsed.find(
        (item) => item !== null && typeof item === 'object' && (item.kind === spec.kind || item.kind === spec.label),
      )
      if (raw === null || raw === undefined) return null
      const stem = String(raw.stem ?? '').trim().slice(0, 800)
      if (stem === '') return null
      const requirements = (Array.isArray(raw.requirements) ? raw.requirements : [])
        .map((item) => String(item).trim().slice(0, 160))
        .filter((item) => item !== '')
        .slice(0, 4)
      out.push({ kind: spec.kind, stem, requirements })
    }
    return out
  }

  /** 「我的理解与结构」核对：只判对错和漏点，不给分数。 */
  const readingPrompt = (material, text, reading, style) =>
    [
      '你是国考申论阅卷人。' + STYLE_HINTS[style],
      '下面是一篇文章，以及学习者写的「我的理解与结构」。只核对理解，不写答案。',
      '要做四件事：',
      '1. verdict：主旨和结构概括是否准确，只能是「准确」「部分准确」「有偏差」；',
      '2. hits：写对的要点，每条≤30字；',
      '3. misses：漏掉或理解偏的要点，每条≤30字；',
      '4. corrected：给一版更准确的结构概括，3–6 行，只讲结构和主旨，不展开成文。',
      '不要空夸。只输出 JSON，不要代码块：',
      '{"verdict":"部分准确","hits":["…"],"misses":["…"],"corrected":"…"}',
      `文章标题：${material.title || material.name}`,
      `文章正文（截取）：${text}`,
      `我的理解与结构：${reading}`,
    ].join('\n')

  const parseReadingReview = (text) => {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    let parsed
    try {
      parsed = JSON.parse(text.slice(start, end + 1))
    } catch {
      return null
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const list = (value) =>
      (Array.isArray(value) ? value : [])
        .map((item) => String(item).trim().slice(0, 120))
        .filter((item) => item !== '')
        .slice(0, 6)
    const hits = list(parsed.hits)
    const misses = list(parsed.misses)
    const corrected = String(parsed.corrected ?? '').trim().slice(0, 2000)
    if (hits.length === 0 && misses.length === 0 && corrected === '') return null
    const verdict = ['准确', '部分准确', '有偏差'].includes(String(parsed.verdict))
      ? String(parsed.verdict)
      : '部分准确'
    return { verdict, hits, misses, corrected }
  }

  /**
   * 五题批改：按题给训练估分 + 采分点 + 改法，不承诺官方分。
   */
  const examGradePrompt = (material, text, exam, answers, style, kinds = EXAM_KINDS) => {
    const lines = [
      '你是国考申论阅卷人（训练估分，不是官方评分）。' + STYLE_HINTS[style],
      `下面是一篇文章、${kinds.length} 道申论题和学习者的作答。逐题批改。`,
      '每题输出：',
      '- score：整数，0 到该题满分；',
      '- hits：写到的采分点，每条≤30字，最多 5 条；',
      '- misses：漏掉或写偏的采分点，每条≤30字，最多 5 条；',
      '- comment：结构、语言、字数、是否结合材料的诊断，≤80字；',
      '- fix：最该改的一条，给可直接照做的改法，≤80字。',
      '不要空夸，不要承诺官方分数。只输出 JSON：',
      JSON.stringify({
        items: Object.fromEntries(
          kinds.map((spec) => [spec.kind, { score: 0, hits: ['…'], misses: ['…'], comment: '…', fix: '…' }]),
        ),
        overall: '总体评价≤100字',
      }),
      '',
      '题目和作答：',
    ]
    for (const spec of kinds) {
      const question = (exam.questions ?? []).find((item) => item.kind === spec.kind)
      lines.push(`【${spec.kind}】${spec.label} ${spec.score} 分，${spec.maxChars} 字左右`)
      lines.push(`题干：${question?.stem ?? '（缺失）'}`)
      if ((question?.requirements ?? []).length > 0) lines.push(`要求：${question.requirements.join('；')}`)
      lines.push(`作答：${answers[spec.kind] === '' ? '（空）' : answers[spec.kind]}`)
      lines.push('')
    }
    lines.push(`文章标题：${material.title || material.name}`)
    lines.push(`文章正文（截取）：${text}`)
    return lines.join('\n')
  }

  const parseExamGrade = (text) => {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    let parsed
    try {
      parsed = JSON.parse(text.slice(start, end + 1))
    } catch {
      return null
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const rawItems = parsed.items !== null && typeof parsed.items === 'object' ? parsed.items : {}
    const items = {}
    for (const spec of EXAM_KINDS) {
      const raw = rawItems[spec.kind] ?? rawItems[spec.label]
      if (raw === null || raw === undefined || typeof raw !== 'object') continue
      const list = (value) =>
        (Array.isArray(value) ? value : [])
          .map((item) => String(item).trim().slice(0, 120))
          .filter((item) => item !== '')
          .slice(0, 5)
      items[spec.kind] = {
        score: Math.max(0, Math.min(spec.score, Math.round(Number(raw.score) || 0))),
        hits: list(raw.hits),
        misses: list(raw.misses),
        comment: String(raw.comment ?? '').trim().slice(0, 240),
        fix: String(raw.fix ?? '').trim().slice(0, 240),
      }
    }
    if (Object.keys(items).length === 0) return null
    return { items, overall: String(parsed.overall ?? '').trim().slice(0, 500) }
  }

  /**
   * 专家讲评：和阅卷人分开。只讲怎么做题、采分点、结构和写法，不重新打分；
   * 可以引用阅卷人的估分作为诊断背景，但输出存到独立的 examExpert。
   */
  const examExpertPrompt = (material, text, exam, answers, kind, gradeItem) => {
    const spec = EXAM_KINDS.find((item) => item.kind === kind)
    const question = (exam.questions ?? []).find((item) => item.kind === kind)
    const lines = [
      '你是一位申论培训专家/教练，不是阅卷人。你的任务是教会学习者怎么做这道题，而不是只给分。',
      '不要重新打分，不要承诺官方分数。先把方法讲清楚，再针对学习者的答案诊断，给出可照做的步骤和示范。',
      `题型：${spec.label} · 满分 ${spec.score} 分 · ${spec.maxChars} 字左右`,
      `题干：${question?.stem ?? '（缺失）'}`,
      `要求：${(question?.requirements ?? []).join('；') || '（无）'}`,
      `学习者作答：${answers[kind] === '' ? '（空）' : answers[kind]}`,
      gradeItem === null || gradeItem === undefined
        ? '阅卷人还没有估分；直接讲方法即可。'
        : `阅卷人已有估分：${gradeItem.score}/${spec.score}；写到：${(gradeItem.hits ?? []).join('；') || '（无）'}；漏掉：${(gradeItem.misses ?? []).join('；') || '（无）'}；评语：${gradeItem.comment || '（无）'}`,
      '请只输出 JSON（不要 markdown 代码块）：',
      JSON.stringify({
        overview: '这道题考什么、设问要怎么理解（≤120字）',
        scorePoints: [{ point: '采分点', score: 0 }],
        approach: '审题和从材料找点的方法（≤200字）',
        steps: ['第一步…', '第二步…', '第三步…'],
        outline: '示范提纲或段落安排（≤400字）',
        diagnosis: '针对学习者这次作答的具体问题（≤150字）',
        practice: '下一次怎么练（≤120字）',
      }),
      'scorePoints 给 3–6 条，score 是该点大致分值；steps 给 3–5 条；outline 用分条文字，不要写成完整范文。',
      '',
      `文章标题：${material.title || material.name}`,
      `文章正文（截取）：${text}`,
    ]
    return lines.join('\n')
  }

  const parseExamExpert = (text, spec) => {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    let parsed
    try {
      parsed = JSON.parse(text.slice(start, end + 1))
    } catch {
      return null
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const asText = (value) =>
      Array.isArray(value)
        ? value
            .map((item) =>
              item !== null && typeof item === 'object'
                ? [item.title, item.detail].filter(Boolean).join('：')
                : String(item ?? ''),
            )
            .join('\n')
        : String(value ?? '')
    const rawPoints = Array.isArray(parsed.scorePoints)
      ? parsed.scorePoints
      : parsed.scorePoints !== null && typeof parsed.scorePoints === 'object'
        ? [parsed.scorePoints]
        : []
    const scorePoints = rawPoints
      .slice(0, 8)
      .map((item) => {
        if (item !== null && typeof item === 'object') {
          const point = String(item.point ?? item.text ?? '').trim().slice(0, 120)
          if (point === '') return null
          const score = Math.max(0, Math.min(spec.score, Math.round(Number(item.score) || 0)))
          return { point, score }
        }
        const point = String(item ?? '').trim().slice(0, 120)
        return point === '' ? null : { point, score: 0 }
      })
      .filter((item) => item !== null)
    const steps = (Array.isArray(parsed.steps) ? parsed.steps : [])
      .map((item) =>
        item !== null && typeof item === 'object'
          ? [item.title, item.detail].filter(Boolean).join('：')
          : String(item ?? ''),
      )
      .map((item) => item.trim().slice(0, 200))
      .filter((item) => item !== '')
      .slice(0, 6)
    const result = {
      overview: asText(parsed.overview).trim().slice(0, 300),
      scorePoints,
      approach: asText(parsed.approach).trim().slice(0, 400),
      steps,
      outline: asText(parsed.outline).trim().slice(0, 1200),
      diagnosis: asText(parsed.diagnosis).trim().slice(0, 400),
      practice: asText(parsed.practice).trim().slice(0, 300),
    }
    if (
      result.overview === '' &&
      result.scorePoints.length === 0 &&
      result.approach === '' &&
      result.steps.length === 0 &&
      result.outline === '' &&
      result.diagnosis === '' &&
      result.practice === ''
    ) {
      return null
    }
    return result
  }

  /**
   * Links on a column page that look like article pages, in page order.
   * people.com.cn writes the column list with single-quoted hrefs
   * (`<a href='/n1/…'>`), so both quote styles must be accepted — otherwise the
   * page only yields its double-quoted sidebars and the wrong articles win.
   */
  const collectArticleLinks = (html, baseUrl) => {
    const out = []
    const seen = new Set()
    // The inner text is tempered at `</a>`: a short nav label must not swallow
    // the next anchor and turn two menus into one fake "article".
    const pattern = /<a\b[^>]*\bhref=["']([^"'#]+)["'][^>]*>((?:(?!<\/a>)[\s\S]){4,160})<\/a>/gi
    for (const match of html.matchAll(pattern)) {
      const title = toText(match[2]).replace(/\s+/g, ' ').trim()
      if (title.length < 6 || title.length > 80) continue
      let url = ''
      try {
        url = new URL(match[1], baseUrl).href
      } catch {
        continue
      }
      if (!/^https?:/i.test(url) || url === baseUrl) continue
      if (!/\/content_\d+|\.s?html?$/i.test(url)) continue
      // `/index.html` is a column page, never an article: following it pulls junk.
      if (/\/index\.s?html?$/i.test(url)) continue
      if (seen.has(url)) continue
      seen.add(url)
      // The date usually sits right after the anchor: `<a …>标题</a> 2026-11-16`.
      const tail = html.slice(match.index + match[0].length, match.index + match[0].length + 40)
      const date = /^\s*(20\d{2}-\d{2}-\d{2})/.exec(tail)
      out.push({ title, url, date: date === null ? '' : date[1] })
    }
    // people.com.cn column lists share one `c<id>` in every article URL; the
    // right-hand "24小时点击排行" mixes in other columns (e.g. 壹时评). When one
    // column clearly dominates the page, keep only it — otherwise an exhausted
    // column falls through to the sidebar and pulls another section's articles.
    const columnOf = (linkUrl) => {
      const hit = /\/c(\d+)-\d+\.s?html/i.exec(new URL(linkUrl).pathname)
      return hit === null ? '' : `c${hit[1]}`
    }
    const counts = new Map()
    for (const item of out) {
      const key = columnOf(item.url)
      if (key !== '') counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const ranked = [...counts.entries()].sort((left, right) => right[1] - left[1])
    const dominant = ranked.length > 0 && ranked[0][1] > (ranked[1]?.[1] ?? 0) ? ranked[0][0] : ''
    const kept = dominant === '' ? out : out.filter((item) => columnOf(item.url) === dominant)
    // Cap the scan itself, not the page: the caller decides how many to follow.
    return kept.slice(0, 200)
  }

  const pullFromUrl = async (source) => {
    let page
    try {
      page = await httpGet(source.url)
    } catch (error) {
      return { ok: false, error: 'network', detail: String(error?.message ?? error).slice(0, 160) }
    }
    if (page.status !== 200) return { ok: false, error: 'unreachable', status: page.status }

    const state = fold(readEvents())
    const known = new Set(state.materials.map((item) => item.sourceUrl).filter(Boolean))

    // A column page is a list of headlines: follow the links instead of saving the list.
    const links = collectArticleLinks(page.text, source.url)
    if (links.length >= 2) {
      // Walk down the list: known URLs are skipped, so a second click continues
      // with the next `limit` articles instead of re-reading the same eight.
      const limit = clampLimit(source.limit, 8)
      const fresh = links.filter((link) => !known.has(link.url)).slice(0, limit)
      if (fresh.length === 0) return { ok: true, added: [], note: 'all-known' }
      const added = []
      const startedAt = Date.now()
      for (const link of fresh) {
        // A 50-article pull must not hold the request for ten minutes: stop at
        // the budget and let the next click continue where this one stopped.
        if (Date.now() - startedAt > PULL_BUDGET_MS) break
        let article
        try {
          article = await httpGet(link.url)
        } catch {
          continue
        }
        if (article.status !== 200) continue
        const parsed = parseArticle(article.text)
        const body = parsed.body.length > 0 ? parsed.body : toText(article.text)
        if (body.length < 200) continue
        const text = [parsed.title || link.title, parsed.byline, `来源：${link.url}`, '', body]
          .filter((line) => line !== '')
          .join('\n')
        const saved = saveMaterial(`${(parsed.title || link.title).slice(0, 80)}.txt`, Buffer.from(text, 'utf8'), {
          sourceKind: 'url',
          sourceUrl: link.url,
          sourceLabel: source.label,
          articleDate: link.date || dateFromUrl(link.url),
          license: '仅个人学习使用，不二次分发',
        })
        if (saved.ok === true) added.push({ id: saved.meta.id, title: parsed.title || link.title, chars: saved.meta.chars })
      }
      if (added.length === 0) return { ok: false, error: 'no-text' }
      return { ok: true, added, fromList: links.length }
    }

    if (known.has(source.url)) return { ok: true, added: [], note: 'all-known' }
    // A page full of headline links is a column page, never an article.
    const headlineLinks = [...page.text.matchAll(/<a\b[^>]*\bhref=["'][^"']+["'][^>]*>([\s\S]{6,80}?)<\/a>/gi)].length
    if (headlineLinks >= 12) return { ok: false, error: 'list-page' }
    const parsed = parseArticle(page.text)
    const body = parsed.body.length > 0 ? parsed.body : extractArticle(page.text, parsed.title).body
    if (body.length < 300) return { ok: false, error: 'no-text' }
    const title = (parsed.title || source.label || '网页素材').slice(0, 100)
    const text = [title, parsed.byline, `来源：${source.url}`, '', body].filter((line) => line !== '').join('\n')
    const saved = saveMaterial(`${title.slice(0, 80)}.txt`, Buffer.from(text, 'utf8'), {
      sourceKind: 'url',
      sourceUrl: source.url,
      license: '仅个人学习使用，不二次分发',
    })
    if (saved.ok !== true) return saved
    return { ok: true, added: [{ id: saved.meta.id, title, chars: saved.meta.chars }] }
  }

  /* ------------------------------------------------------------ exam split */

  const MODULE_HEAD =
    /^(?:第[一二三四五六七八九十]+部分\s*[、.．]?\s*|[一二三四五六七八九十]+[、.．]\s*)(常识判断|言语理解|数量关系|判断推理|资料分析)/

  const OPTION_MARK = /(?:^|\s)([ABCD])[、.．]\s*/g

  /** Text of one question block → { stem, options }. */
  const splitOptions = (lines) => {
    const joined = lines.join('\n')
    const marks = []
    for (const match of joined.matchAll(OPTION_MARK)) {
      marks.push({
        letter: match[1],
        start: match.index,
        contentStart: match.index + match[0].length,
      })
    }
    if (marks.length < 3) return { stem: joined.trim(), options: [] }
    const stem = joined.slice(0, marks[0].start).trim()
    const options = marks.map((mark, position) => {
      // Each option ends where the next letter mark begins, not after it.
      const end = position + 1 < marks.length ? marks[position + 1].start : joined.length
      return { letter: mark.letter, text: joined.slice(mark.contentStart, end).replace(/\s+/g, ' ').trim() }
    })
    return { stem, options: options.filter((option) => option.text !== '') }
  }

  /**
   * Split an 行测 paper into questions. Deliberately conservative: a block only
   * becomes a question when it has a stem and at least three options.
   */
  const splitQuestions = (text) => {
    const clean = text
      .replace(/\[\[p\d+\]\]/g, '\n')
      .replace(/\r/g, '')
      .replace(/[ \t]+/g, ' ')
    const lines = clean.split('\n')
    const questions = []
    let module = ''
    let bucket = null

    const flush = () => {
      if (bucket === null) return
      const parsed = splitOptions(bucket.lines)
      if (module !== '' && parsed.stem.length >= 10 && parsed.options.length >= 3) {
        questions.push({ no: bucket.no, module, stem: parsed.stem, options: parsed.options })
      }
      bucket = null
    }

    for (const raw of lines) {
      const line = raw.trim()
      if (line === '') continue
      const head = MODULE_HEAD.exec(line)
      if (head !== null) {
        flush()
        module = head[1]
        continue
      }
      // 资料分析 numbers questions as "111 题干" (space, no separator), so both forms count.
      const start = /^(\d{1,3})(?:[、.．]|\s)\s*(.*)$/.exec(line)
      if (start !== null && module !== '') {
        flush()
        bucket = { no: Number(start[1]), lines: [start[2]] }
        continue
      }
      if (bucket !== null) bucket.lines.push(line)
    }
    flush()
    return questions
  }

  const ANSWER_HEAD = /(?:^|\n)\s*(\d{1,3})\s*[、.．]\s*/g
  const ANSWER_MARK = /正确答案为\s*([ABCD])|【\s*([ABCD])\s*】|答案[是为：:]\s*([ABCD])/

  /** Answer sheet text → { "1": "D", "2": "C", … }. Only the first hit per number counts. */
  const parseAnswers = (text) => {
    const clean = text.replace(/\[\[p\d+\]\]/g, '\n')
    const marks = []
    for (const match of clean.matchAll(ANSWER_HEAD)) {
      marks.push({ no: Number(match[1]), start: match.index + match[0].length })
    }
    const out = {}
    for (let index = 0; index < marks.length; index += 1) {
      const end = index + 1 < marks.length ? marks[index + 1].start : clean.length
      const block = clean.slice(marks[index].start, end)
      const hit = ANSWER_MARK.exec(block)
      if (hit === null) continue
      const letter = hit[1] ?? hit[2] ?? hit[3]
      if (letter === undefined) continue
      const key = String(marks[index].no)
      if (out[key] === undefined) out[key] = letter
    }
    return out
  }

  /* ----------------------------------------------------------------- fold */

  const fold = (events) => {
    const cards = new Map()
    const questions = new Map()
    const materials = new Map()
    const frameworks = new Map()
    const contrasts = new Map()
    const plans = new Map()
    // date → the weekly rebalance decided that day (the latest one wins).
    const rebalances = new Map()
    // 套题（整卷）场次：答题卡与自评分都挂在这场次上，报告随时可重算。
    const mocks = new Map()
    const completed = new Map()
    const reviewed = new Set()
    const answers = new Map()
    let xp = 0

    const complete = (date, taskId) => {
      const list = completed.get(date) ?? []
      if (!list.includes(taskId)) list.push(taskId)
      completed.set(date, list)
    }

    for (const event of events) {
      const date = typeof event.at === 'string' ? event.at.slice(0, 10) : today()
      const body = event.payload ?? {}
      switch (event.type) {
        case 'card.add': {
          cards.set(body.cardId, {
            id: body.cardId,
            title: String(body.title ?? ''),
            keywords: Array.isArray(body.keywords) ? body.keywords : [],
            points: String(body.points ?? ''),
            stage: 0,
            dueDate: shift(date, STEPS[0]),
            createdAt: event.at,
            passes: 0,
            fails: 0,
          })
          break
        }
        case 'review.attempt': {
          const card = cards.get(body.cardId)
          if (card === undefined || body.mode === 'closed') break
          if (body.result === 'pass') {
            card.stage += 1
            card.passes += 1
            card.dueDate = card.stage >= STEPS.length ? null : shift(date, STEPS[card.stage])
            const key = `${date}|${card.id}`
            if (!reviewed.has(key)) {
              reviewed.add(key)
              xp += 3
            }
          } else {
            card.stage = 0
            card.fails += 1
            card.dueDate = shift(date, STEPS[0])
          }
          break
        }
        case 'material.add': {
          materials.set(body.materialId, {
            id: body.materialId,
            name: String(body.name ?? ''),
            ext: String(body.ext ?? ''),
            kind:
              body.kind === 'exam' || (body.kind === undefined && body.sourceKind === 'github')
                ? 'exam'
                : body.kind === 'essay'
                  ? 'essay'
                  : 'article',
            paper: typeof body.paper === 'string' ? body.paper : '',
            auto: body.auto ?? null,
            essay: null,
            grade: null,
            chars: Number(body.chars) || 0,
            pages: typeof body.pages === 'number' ? body.pages : null,
            warning: typeof body.warning === 'string' ? body.warning : null,
            createdAt: event.at,
            sourceKind: typeof body.sourceKind === 'string' ? body.sourceKind : null,
            sourceUrl: typeof body.sourceUrl === 'string' ? body.sourceUrl : null,
            sourceLabel: typeof body.sourceLabel === 'string' ? body.sourceLabel : null,
            articleDate: typeof body.articleDate === 'string' ? body.articleDate : null,
            edition: typeof body.edition === 'string' ? body.edition : null,
            sha256: typeof body.sha256 === 'string' ? body.sha256 : null,
            license: typeof body.license === 'string' ? body.license : null,
            parsed: false,
            title: '',
            source: '',
            topic: '',
            frameworkId: null,
            keywords: [],
            summary: '',
            why: '',
            quotes: [],
            thesis: '',
            points: '',
            evidence: '',
            methods: '',
            opening: '',
            closing: '',
            recall: '',
            recallPassed: false,
            // Values of user-defined breakdown fields, keyed by `cf_…` id.
            custom: {},
            // AI-generated 申论 questions for this article, one per EXAM_KINDS.
            exam: null,
            // The learner's answers, keyed by kind.
            examAnswers: {},
            // 「我的理解与结构」原文 + AI 核对结果。
            reading: '',
            readingReview: null,
            readingReviewCollapsed: true,
            // AI 对五道题的批改结果。
            examGrade: null,
            // 专家讲评（教方法）与阅卷人估分分开存。
            examExpert: null,
          })
          break
        }
        case 'article.save': {
          const material = materials.get(body.materialId)
          if (material === undefined) break
          material.parsed = true
          material.title = String(body.title ?? material.name)
          material.source = String(body.source ?? '')
          material.topic = readSettings().topics.includes(String(body.topic ?? '')) ? String(body.topic) : ''
          material.frameworkId = typeof body.frameworkId === 'string' ? body.frameworkId : null
          material.keywords = Array.isArray(body.keywords) ? body.keywords : []
          material.summary = String(body.summary ?? '')
          material.why = String(body.why ?? '')
          material.quotes = Array.isArray(body.quotes) ? body.quotes : []
          material.thesis = String(body.thesis ?? '')
          material.points = String(body.points ?? '')
          material.evidence = String(body.evidence ?? '')
          material.methods = String(body.methods ?? '')
          material.opening = String(body.opening ?? '')
          material.closing = String(body.closing ?? '')
          material.recall = String(body.recall ?? '')
          material.recallPassed = body.recallPassed === true
          material.custom =
            body.custom !== null && typeof body.custom === 'object' && !Array.isArray(body.custom)
              ? { ...(material.custom ?? {}), ...body.custom }
              : (material.custom ?? {})
          if (body.examAnswers !== null && typeof body.examAnswers === 'object' && !Array.isArray(body.examAnswers)) {
            const nextAnswers = Object.fromEntries(
              EXAM_KINDS.map((spec) => [spec.kind, String(body.examAnswers[spec.kind] ?? '').slice(0, 6000)]),
            )
            // 只让答案变了的题作废；其他题的批改保留。
            const previous = material.examGrade
            if (previous !== null && previous !== undefined) {
              const previousAnswers = previous.answers ?? {}
              const items = { ...(previous.items ?? {}) }
              let dropped = false
              for (const spec of EXAM_KINDS) {
                if (
                  previousAnswers[spec.kind] === undefined ||
                  previousAnswers[spec.kind] !== nextAnswers[spec.kind]
                ) {
                  if (items[spec.kind] !== undefined) dropped = true
                  delete items[spec.kind]
                }
              }
              material.examGrade =
                Object.keys(items).length === 0
                  ? null
                  : { ...previous, items, answers: nextAnswers, overall: dropped ? '' : previous.overall }
            }
            // 专家讲评同样按题作废：哪道题的作答变了，就只删哪道。
            const previousExpert = material.examExpert
            if (previousExpert !== null && previousExpert !== undefined) {
              const previousAnswers = previousExpert.answers ?? {}
              const items = { ...(previousExpert.items ?? {}) }
              for (const spec of EXAM_KINDS) {
                if (
                  previousAnswers[spec.kind] === undefined ||
                  previousAnswers[spec.kind] !== nextAnswers[spec.kind]
                ) {
                  delete items[spec.kind]
                }
              }
              material.examExpert =
                Object.keys(items).length === 0
                  ? null
                  : { ...previousExpert, items, answers: nextAnswers }
            }
            material.examAnswers = nextAnswers
          }
          if (typeof body.reading === 'string') {
            const nextReading = body.reading.slice(0, 4000)
            // 改了理解，旧的核对结果就过期了。
            if (nextReading !== (material.reading ?? '')) material.readingReview = null
            material.reading = nextReading
          }
          break
        }
        case 'essay.save': {
          const material = materials.get(body.materialId)
          if (material === undefined) break
          material.essay = {
            points: String(body.points ?? ''),
            selfScore: String(body.selfScore ?? ''),
            at: event.at,
          }
          break
        }
        case 'essay.score': {
          const material = materials.get(body.materialId)
          if (material === undefined || material.essay === null) break
          material.essay = {
            ...material.essay,
            model: { score: Number(body.score) || 0, comment: String(body.comment ?? '') },
          }
          break
        }
        case 'material.tag': {
          const material = materials.get(body.materialId)
          if (material !== undefined) material.paper = body.paper === 'shenlun' ? 'shenlun' : body.paper === 'xingce' ? 'xingce' : ''
          break
        }
        case 'article.grade': {
          const material = materials.get(body.materialId)
          if (material === undefined) break
          material.grade = {
            score: Number(body.score) || 0,
            comment: String(body.comment ?? ''),
            advice: String(body.advice ?? ''),
            // Per-field correction notes, keyed by breakdown field id.
            fixes: body.fixes !== null && typeof body.fixes === 'object' && !Array.isArray(body.fixes) ? body.fixes : {},
            // Token usage of the grading call(s), for cost transparency.
            usage:
              body.usage !== null && typeof body.usage === 'object'
                ? { input: Number(body.usage.input) || 0, output: Number(body.usage.output) || 0 }
                : null,
            model: String(body.model ?? ''),
            fields: Array.isArray(body.fields) ? body.fields.map(String) : [],
            at: event.at,
          }
          break
        }
        case 'material.refresh': {
          const material = materials.get(body.materialId)
          if (material !== undefined) material.chars = Number(body.chars) || material.chars
          break
        }
        case 'article.exam': {
          const material = materials.get(body.materialId)
          if (material !== undefined) {
            const questions = Array.isArray(body.questions)
              ? body.questions
                  .map((item) => ({
                    kind: String(item?.kind ?? ''),
                    stem: String(item?.stem ?? '').slice(0, 800),
                    requirements: Array.isArray(item?.requirements) ? item.requirements.map(String).slice(0, 4) : [],
                  }))
                  .filter((item) => EXAM_KINDS.some((spec) => spec.kind === item.kind) && item.stem.trim() !== '')
              : []
            material.exam = {
              questions,
              model: String(body.model ?? ''),
              at: event.at,
            }
            // 题目换了，旧批改和旧讲评就作废。
            material.examGrade = null
            material.examExpert = null
          }
          break
        }
        case 'material.remove': {
          materials.delete(String(body.materialId ?? ''))
          break
        }
        case 'article.reading.review': {
          const material = materials.get(body.materialId)
          if (material !== undefined) {
            // 核对时把理解正文一起落盘，避免「有批注、没原文」。
            if (typeof body.reading === 'string') material.reading = body.reading.slice(0, 4000)
            material.readingReview = {
              verdict: String(body.verdict ?? ''),
              hits: Array.isArray(body.hits) ? body.hits.map(String).slice(0, 8) : [],
              misses: Array.isArray(body.misses) ? body.misses.map(String).slice(0, 8) : [],
              corrected: String(body.corrected ?? ''),
              model: String(body.model ?? ''),
              at: event.at,
            }
            // 新出的核对结果，下次打开文章时默认收起；本次由前端先展开给用户看。
            material.readingReviewCollapsed = true
          }
          break
        }
        case 'article.reading.collapse': {
          const material = materials.get(body.materialId)
          if (material !== undefined) material.readingReviewCollapsed = body.collapsed === true
          break
        }
        case 'article.exam.grade': {
          const material = materials.get(body.materialId)
          if (material !== undefined) {
            const answers =
              body.answers !== null && typeof body.answers === 'object' && !Array.isArray(body.answers)
                ? Object.fromEntries(
                    EXAM_KINDS.map((spec) => [spec.kind, String(body.answers[spec.kind] ?? '').slice(0, 6000)]),
                  )
                : (material.examAnswers ?? {})
            if (body.answers !== null && typeof body.answers === 'object' && !Array.isArray(body.answers)) {
              material.examAnswers = answers
            }
            const items = {}
            for (const spec of EXAM_KINDS) {
              const raw = body.items?.[spec.kind]
              if (raw === null || raw === undefined || typeof raw !== 'object') continue
              items[spec.kind] = {
                score: Math.max(0, Math.min(spec.score, Number(raw.score) || 0)),
                hits: Array.isArray(raw.hits) ? raw.hits.map(String).slice(0, 6) : [],
                misses: Array.isArray(raw.misses) ? raw.misses.map(String).slice(0, 6) : [],
                comment: String(raw.comment ?? ''),
                fix: String(raw.fix ?? ''),
              }
            }
            material.examGrade = {
              items,
              // The answers this grade was based on; a later edit invalidates only that kind.
              answers,
              overall: String(body.overall ?? ''),
              model: String(body.model ?? ''),
              at: event.at,
            }
            // 作答变了的题，旧的专家讲评也作废；没变的题保留。
            const previousExpert = material.examExpert
            if (previousExpert !== null && previousExpert !== undefined) {
              const previousAnswers = previousExpert.answers ?? {}
              const expertItems = { ...(previousExpert.items ?? {}) }
              for (const spec of EXAM_KINDS) {
                if (previousAnswers[spec.kind] === undefined || previousAnswers[spec.kind] !== answers[spec.kind]) {
                  delete expertItems[spec.kind]
                }
              }
              material.examExpert =
                Object.keys(expertItems).length === 0
                  ? null
                  : { ...previousExpert, items: expertItems, answers }
            }
          }
          break
        }
        case 'article.exam.expert': {
          const material = materials.get(body.materialId)
          if (material !== undefined) {
            const answers =
              body.answers !== null && typeof body.answers === 'object' && !Array.isArray(body.answers)
                ? Object.fromEntries(
                    EXAM_KINDS.map((spec) => [spec.kind, String(body.answers[spec.kind] ?? '').slice(0, 6000)]),
                  )
                : (material.examAnswers ?? {})
            if (body.answers !== null && typeof body.answers === 'object' && !Array.isArray(body.answers)) {
              material.examAnswers = answers
            }
            const previous = material.examExpert
            const previousItems = previous?.items ?? {}
            const previousAnswers = previous?.answers ?? {}
            const items = {}
            const raw = body.item
            for (const spec of EXAM_KINDS) {
              if (spec.kind === String(body.kind ?? '') && raw !== null && raw !== undefined && typeof raw === 'object') {
                items[spec.kind] = {
                  overview: String(raw.overview ?? ''),
                  scorePoints: Array.isArray(raw.scorePoints)
                    ? raw.scorePoints.slice(0, 8).map((point) => ({
                        point: String(point?.point ?? '').slice(0, 120),
                        score: Math.max(0, Math.min(spec.score, Number(point?.score) || 0)),
                      }))
                    : [],
                  approach: String(raw.approach ?? ''),
                  steps: Array.isArray(raw.steps) ? raw.steps.map(String).slice(0, 6) : [],
                  outline: String(raw.outline ?? ''),
                  diagnosis: String(raw.diagnosis ?? ''),
                  practice: String(raw.practice ?? ''),
                }
                continue
              }
              if (previousItems[spec.kind] !== undefined) {
                const was = previousAnswers[spec.kind]
                if (was !== undefined && was === answers[spec.kind]) items[spec.kind] = previousItems[spec.kind]
              }
            }
            material.examExpert =
              Object.keys(items).length === 0
                ? null
                : {
                    items,
                    answers,
                    usage:
                      body.usage !== null && typeof body.usage === 'object'
                        ? { input: Number(body.usage.input) || 0, output: Number(body.usage.output) || 0 }
                        : null,
                    model: String(body.model ?? ''),
                    at: event.at,
                  }
          }
          break
        }
        case 'question.add': {
          questions.set(body.questionId, {
            id: body.questionId,
            module: String(body.module ?? ''),
            skill: String(body.skill ?? ''),
            stem: String(body.stem ?? ''),
            options: Array.isArray(body.options) ? body.options : [],
            answer: String(body.answer ?? ''),
            key: String(body.key ?? ''),
            no: Number(body.no) || 0,
            frameworkId: typeof body.frameworkId === 'string' ? body.frameworkId : null,
            materialId: typeof body.materialId === 'string' && body.materialId !== '' ? body.materialId : null,
            sourceType: String(body.sourceType ?? ''),
            sourceYear: String(body.sourceYear ?? ''),
            sourceLabel: String(body.sourceLabel ?? ''),
            sourceDate: String(body.sourceDate ?? ''),
            userAnswer: String(body.userAnswer ?? ''),
            aiScore: Number(body.aiScore) || 0,
            aiTotal: Number(body.aiTotal) || 0,
            aiComment: String(body.aiComment ?? ''),
            aiFix: String(body.aiFix ?? ''),
            aiHits: Array.isArray(body.aiHits) ? body.aiHits.map(String) : [],
            aiMisses: Array.isArray(body.aiMisses) ? body.aiMisses.map(String) : [],
            logged: body.logged === true,
            createdAt: event.at,
            timed: 0,
            wrong: 0,
            untimed: 0,
            untimedWrong: 0,
            lastAt: null,
          })
          break
        }
        case 'question.import': {          const list = Array.isArray(body.questions) ? body.questions : []
          for (const item of list) {
            const questionId = String(item.questionId ?? '')
            if (questionId === '') continue
            questions.set(questionId, {
              id: questionId,
              module: String(item.module ?? ''),
              skill: '',
              no: Number(item.no) || 0,
              stem: String(item.stem ?? '').slice(0, 2000),
              options: Array.isArray(item.options) ? item.options : [],
              answer: '',
              key: '',
              lecture: typeof item.lecture === 'string' ? item.lecture : '',
              frameworkId: null,
              materialId: typeof body.materialId === 'string' ? body.materialId : null,
              sourceType: String(body.sourceType ?? ''),
              sourceYear: String(body.sourceYear ?? ''),
              sourceLabel: String(body.sourceLabel ?? ''),
              sourceDate: String(body.sourceDate ?? ''),
              logged: false,
              createdAt: event.at,
              timed: 0,
              wrong: 0,
              untimed: 0,
              untimedWrong: 0,
              lastAt: null,
            })
          }
          break
        }
        case 'question.update': {
          const question = questions.get(String(body.questionId ?? ''))
          if (question === undefined) break
          question.module = String(body.module ?? question.module)
          question.skill = String(body.skill ?? question.skill)
          question.stem = String(body.stem ?? question.stem)
          question.options = Array.isArray(body.options) ? body.options : question.options
          question.answer = String(body.answer ?? question.answer)
          question.key = String(body.key ?? question.key)
          question.no = Number(body.no) || question.no || 0
          question.frameworkId = typeof body.frameworkId === 'string' ? body.frameworkId : null
          question.materialId = typeof body.materialId === 'string' && body.materialId !== '' ? body.materialId : null
          question.sourceType = String(body.sourceType ?? question.sourceType ?? '')
          question.sourceYear = String(body.sourceYear ?? question.sourceYear ?? '')
          question.sourceLabel = String(body.sourceLabel ?? question.sourceLabel ?? '')
          question.sourceDate = String(body.sourceDate ?? question.sourceDate ?? '')
          break
        }
        case 'question.remove': {
          questions.delete(String(body.questionId ?? ''))
          break
        }
        case 'answer.keys': {
          const map = body.map ?? {}
          for (const [questionId, letter] of Object.entries(map)) {
            const question = questions.get(questionId)
            if (question !== undefined) question.key = String(letter)
          }
          break
        }
        case 'question.tag': {
          const question = questions.get(String(body.questionId ?? ''))
          if (question !== undefined) question.lecture = String(body.lecture ?? '')
          break
        }
        case 'framework.save': {
          frameworks.set(String(body.module ?? ''), {
            id: String(body.frameworkId ?? ''),
            module: String(body.module ?? ''),
            signals: String(body.signals ?? ''),
            firstStep: String(body.firstStep ?? ''),
            traps: String(body.traps ?? ''),
            createdAt: event.at,
          })
          break
        }
        case 'contrast.save': {
          contrasts.set(String(body.contrastId ?? ''), {
            id: String(body.contrastId ?? ''),
            a: String(body.a ?? ''),
            b: String(body.b ?? ''),
            same: String(body.same ?? ''),
            diff: String(body.diff ?? ''),
            mnemonic: String(body.mnemonic ?? ''),
            module: String(body.module ?? ''),
            createdAt: event.at,
          })
          break
        }
        case 'practice.plan': {
          plans.set(date, {
            module: String(body.module ?? ''),
            skill: String(body.skill ?? ''),
            skills: Array.isArray(body.skills) ? body.skills.map(String) : [],
            questionIds: Array.isArray(body.questionIds) ? body.questionIds : [],
            reason: String(body.reason ?? ''),
          })
          break
        }
        case 'plan.rebalance': {
          rebalances.set(date, {
            at: date,
            // Queue positions: skipped slots move to the tail, extra slots repeat.
            directive: {
              skip: Array.isArray(body.directive?.skip) ? body.directive.skip.map(Number) : [],
              extra: Array.isArray(body.directive?.extra) ? body.directive.extra.map(Number) : [],
            },
            decisions: Array.isArray(body.decisions) ? body.decisions : [],
            summary: String(body.summary ?? ''),
          })
          break
        }
        case 'mock.start': {
          mocks.set(String(body.mockId ?? ''), {
            id: String(body.mockId ?? ''),
            title: String(body.title ?? ''),
            materialId: typeof body.materialId === 'string' ? body.materialId : null,
            questionIds: Array.isArray(body.questionIds) ? body.questionIds.map(String) : [],
            startedAt: event.at,
            // 答题卡与自评分都留着，报告可以随时重算（刷新也不丢）。
            answers: {},
            marks: {},
            submittedAt: null,
            seconds: 0,
          })
          break
        }
        case 'mock.answer': {
          const session = mocks.get(String(body.mockId ?? ''))
          if (session === undefined || session.submittedAt !== null) break
          const questionId = String(body.questionId ?? '')
          if (questionId === '') break
          session.answers[questionId] = String(body.chosen ?? '').trim().toUpperCase().slice(0, 4)
          break
        }
        case 'mock.submit': {
          const session = mocks.get(String(body.mockId ?? ''))
          if (session === undefined) break
          session.answers =
            body.answers !== null && typeof body.answers === 'object' && !Array.isArray(body.answers)
              ? { ...body.answers }
              : {}
          session.seconds = Math.max(0, Math.round(Number(body.seconds) || 0))
          session.submittedAt = event.at
          break
        }
        case 'mock.mark': {
          const session = mocks.get(String(body.mockId ?? ''))
          if (session === undefined) break
          const questionId = String(body.questionId ?? '')
          if (questionId === '') break
          session.marks[questionId] = body.correct === true
          break
        }
        case 'practice.item': {
          const question = questions.get(body.questionId)
          const mode = body.mode === 'untimed' ? 'untimed' : body.mode === 'mock' ? 'mock' : 'timed'
          if (question !== undefined) {
            if (mode === 'timed') {
              question.timed += 1
              if (body.correct !== true) question.wrong += 1
            } else if (mode === 'mock') {
              // A whole-paper run has no per-question clock: keep it in its own
              // bucket so the timed / untimed delta stays honest.
              question.mock = (question.mock ?? 0) + 1
              if (body.correct !== true) question.mockWrong = (question.mockWrong ?? 0) + 1
            } else {
              question.untimed += 1
              if (body.correct !== true) question.untimedWrong += 1
            }
            question.lastAt = event.at
          }
          answers.set(`${date}|${body.questionId}|${mode}`, {
            correct: body.correct === true,
            seconds: Number(body.seconds) || 0,
            timedOut: body.timedOut === true,
            mode,
            // Kept so the practice card can say "你选了 B，正确答案 D" after a
            // reload instead of losing the verdict.
            chosen: String(body.chosen ?? ''),
          })
          xp += body.correct === true ? 2 : 0
          break
        }
        case 'task.complete': {
          complete(date, String(body.taskId))
          xp += 10
          break
        }
        case 'output.submit': {
          const passed = body.passed === true
          const key = `${date}|output`
          const prior = answers.get(key)
          // A later bad attempt must not erase an already-passed output.
          if (prior?.passed !== true) {
            answers.set(key, { passed })
            if (passed) xp += 5
          }
          break
        }
        default:
          break
      }
    }

    const cardList = [...cards.values()].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    const questionList = [...questions.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    const materialList = [...materials.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    return {
      cards: cardList,
      questions: questionList,
      materials: materialList,
      frameworks: [...frameworks.values()],
      contrasts: [...contrasts.values()],
      plans,
      rebalances,
      mocks,
      completed,
      answers,
      xp,
      events,
    }
  }

  const dueCards = (state, key) =>
    state.cards.filter((card) => card.dueDate !== null && card.dueDate <= key)

  const newestCard = (state) => state.cards[state.cards.length - 1]

  /* --------------------------------------------------------------- streak */

  const streakOf = (state, key) => {
    const qualifies = (date) => (state.completed.get(date) ?? []).length >= 3
    let cursor = qualifies(key) ? key : shift(key, -1)
    let days = 0
    while (qualifies(cursor)) {
      days += 1
      cursor = shift(cursor, -1)
    }
    const dates = [...state.completed.keys()].sort()
    let best = 0
    let run = 0
    let previous = null
    for (const date of dates) {
      if ((state.completed.get(date) ?? []).length < 2) continue
      run = previous !== null && shift(previous, 1) === date ? run + 1 : 1
      previous = date
      if (run > best) best = run
    }
    return { days, best: Math.max(best, days), qualified: qualifies(key) }
  }

  /* --------------------------------------------------------- skill ranking */

  /** Weakest first: higher error rate wins, skills never attempted rank last. */
  const rankedSkills = (state) => {
    const buckets = new Map()
    for (const question of state.questions) {
      const key = `${question.module}|${question.skill}`
      const bucket = buckets.get(key) ?? {
        module: question.module,
        skill: question.skill,
        timed: 0,
        wrong: 0,
        lastWrong: '',
      }
      bucket.timed += question.timed
      bucket.wrong += question.wrong
      if (question.wrong > 0 && typeof question.lastAt === 'string' && question.lastAt > bucket.lastWrong) {
        bucket.lastWrong = question.lastAt
      }
      buckets.set(key, bucket)
    }
    return [...buckets.values()]
      .map((bucket) => ({ ...bucket, rate: bucket.timed === 0 ? -1 : bucket.wrong / bucket.timed }))
      .sort((left, right) => {
        if (right.rate !== left.rate) return right.rate - left.rate
        return String(right.lastWrong).localeCompare(String(left.lastWrong))
      })
  }

  /** Tag a split question with the lecture whose title keywords it matches. */
  const lectureTag = (question) => {
    let best = null
    for (const lecture of LECTURES) {
      if (lecture.module !== question.module) continue
      const words = lectureKeywords(lecture).filter((word) => word !== lecture.module)
      let score = 0
      for (const word of words) {
        if (word.length >= 2 && question.stem.includes(word)) score += 1
      }
      if (score > 0 && (best === null || score > best.score)) {
        best = { score, key: `${lecture.module}#${lecture.no}` }
      }
    }
    return best === null ? null : best.key
  }

  /**
   * A split question keeps the stem but not the material it refers to. Drawing
   * "根据上述资料…" with no 资料 on screen is unanswerable, so questions that
   * point at a figure, a table or a passage are not drawn at all.
   */
  const CONTEXT_HINT =
    /(上述|上文|文中|如图|如下图|图中|下表|上表|表格|该表|该图|所给资料|给定资料|根据材料|阅读材料|材料[一二三四五六七八九十\d]|下列资料)/
  const needsContext = (question) => String(question?.stem ?? '').trim() === '' || CONTEXT_HINT.test(question.stem)
  const usableQuestions = (list) => list.filter((question) => !needsContext(question))

  /**
   * Draw `count` questions: never-served first, shuffled, then the ones that
   * were served longest ago. Deterministic order was the reason 「重新抽题」 kept
   * handing back the same four questions.
   */
  const pickQuestions = (list, count) => {
    const shuffle = (items) => {
      const copy = [...items]
      for (let index = copy.length - 1; index > 0; index -= 1) {
        const swap = Math.floor(Math.random() * (index + 1))
        const hold = copy[index]
        copy[index] = copy[swap]
        copy[swap] = hold
      }
      return copy
    }
    const fresh = list.filter((question) => question.lastAt === null || question.lastAt === undefined)
    const served = list
      .filter((question) => question.lastAt !== null && question.lastAt !== undefined)
      .sort((left, right) => String(left.lastAt).localeCompare(String(right.lastAt)))
    return [...shuffle(fresh), ...served].slice(0, count)
  }

  const planFor = (state, key, force = false) => {
    const existing = state.plans.get(key)
    if (existing !== undefined && force !== true) return existing
    // Practice follows today's lecture when the bank has tagged questions for it.
    const entry = planOf(state).find((item) => item.date === key)
    const lectureKey =
      entry === undefined || entry.no === undefined ? null : `${entry.module}#${entry.no}`
    const usable = usableQuestions(state.questions)
    const tagged = lectureKey === null ? [] : usable.filter((question) => question.lecture === lectureKey)
    if (tagged.length >= 2) {
      const questionIds = pickQuestions(tagged, BLOCK_SIZE).map((question) => question.id)
      const plan = {
        module: entry.module,
        skill: `第 ${entry.no} 讲`,
        skills: [`第 ${entry.no} 讲`],
        questionIds,
        reason: 'lecture',
      }
      append({ type: 'practice.plan', payload: plan })
      return plan
    }
    // Not enough tagged questions yet: stay on today's module so practice matches the lecture block.
    const sameModule = entry === undefined ? [] : usable.filter((question) => question.module === entry.module)
    if (sameModule.length >= 2) {
      const plan = {
        module: entry.module,
        skill: `第 ${entry.no} 讲`,
        skills: [`第 ${entry.no} 讲`],
        questionIds: pickQuestions(sameModule, BLOCK_SIZE).map((question) => question.id),
        reason: 'module',
      }
      append({ type: 'practice.plan', payload: plan })
      return plan
    }
    const ranked = rankedSkills({ ...state, questions: usable })
    if (ranked.length === 0) return null
    // Interleave the 1–3 weakest skills of one module: identify the type first.
    const family = ranked.filter((item) => item.module === ranked[0].module).slice(0, 3)
    const pools = family.map((item) =>
      usable.filter((question) => question.module === item.module && question.skill === item.skill),
    )
    const questionIds = []
    for (let depth = 0; depth < BLOCK_SIZE; depth += 1) {
      for (const pool of pools) {
        if (questionIds.length >= BLOCK_SIZE) break
        const item = pool[depth]
        if (item !== undefined && !questionIds.includes(item.id)) questionIds.push(item.id)
      }
    }
    if (questionIds.length === 0) return null
    const plan = {
      module: family[0].module,
      skill: family.map((item) => item.skill || '未归因').join(' / '),
      skills: family.map((item) => item.skill || '未归因'),
      questionIds,
      reason: family.length > 1 ? 'mixed' : 'single',
    }
    append({ type: 'practice.plan', payload: plan })
    return plan
  }

  /* ---------------------------------------------------------------- state */

  /** One-line next step for a material row, from the fields still empty. */
  const suggestionOf = (material, fields, splitCount, defs) => {
    const paper = material.paper || paperFromName(material.name) || (material.kind === 'essay' ? 'shenlun' : '')
    // 申论 has no text layer to split: the useful step is the typed answer.
    if (material.kind === 'essay' || paper === 'shenlun') return material.essay === null ? '先写要点' : ''
    // A paper that was never split has nothing to practise yet.
    if (material.kind === 'exam') return splitCount > 0 ? '' : '切成题目'
    if (material.parsed !== true) return '先拆解'
    const missing = fields.filter((field) => fieldValue(material, field).trim() === '')
    if (missing.length === 0) return ''
    const nameOf = (id) =>
      (Array.isArray(defs) ? defs.find((entry) => entry.id === id)?.label : undefined) ?? GRADE_LABELS[id] ?? id
    return `补：${missing.slice(0, 3).map(nameOf).join('、')}`
  }

  /** 套题报告：这场卷子判了没有、错在哪几讲（没有考点标签就按模块归因）。 */
  const mockReportOf = (state, session) => {
    const byId = new Map(state.questions.map((question) => [question.id, question]))
    const submitted = session.submittedAt !== null
    const rows = session.questionIds
      .map((id) => byId.get(id))
      .filter((question) => question !== undefined)
      .map((question) => {
        const chosen = String(session.answers?.[question.id] ?? '').trim().toUpperCase()
        const judged = typeof question.key === 'string' && question.key !== ''
        const marked = session.marks?.[question.id]
        // 有答案键就按答案键判；没有就用你交卷后的「对/错」自评；都没有就是待判。
        const correct =
          judged ? chosen !== '' && chosen === question.key : typeof marked === 'boolean' ? marked : null
        return {
          id: question.id,
          no: Number(question.no) || 0,
          module: question.module,
          lecture: question.lecture ?? '',
          stem: question.stem,
          options: question.options ?? [],
          chosen,
          judged,
          // 未交卷前不下发答案键，否则答题卡上就看得见正确答案了。
          key: judged && submitted ? question.key : '',
          correct,
        }
      })
    const answered = rows.filter((row) => row.correct !== null)
    const right = answered.filter((row) => row.correct === true).length
    const groups = new Map()
    for (const row of rows) {
      const groupKey = row.lecture !== '' ? row.lecture : row.module
      const bucket = groups.get(groupKey) ?? {
        key: groupKey,
        module: row.module,
        lecture: row.lecture,
        total: 0,
        wrong: 0,
      }
      bucket.total += 1
      if (row.correct === false) bucket.wrong += 1
      groups.set(groupKey, bucket)
    }
    const byGroup = [...groups.values()].sort(
      (left, right) => right.wrong - left.wrong || left.key.localeCompare(right.key),
    )
    const focus = byGroup.find((group) => group.wrong > 0) ?? null
    const advice =
      answered.length === 0
        ? '这套还没有答案键，逐题点「对 / 错」把分判完，报告就会按讲归因。'
        : focus === null
          ? `全对（${right}/${answered.length}）。放进二刷清单，隔 15 天再整卷重做一次。`
          : `错 ${answered.length - right} 题，集中在 ${focus.key}${
              focus.lecture === ''
                ? '（题目还没打考点标签，去「错题」页标一下就能按讲归因）'
                : ''
            }；先回炉这一讲的三行框架，再抽 2 道同类题。`
    return {
      mockId: session.id,
      title: session.title,
      materialId: session.materialId,
      startedAt: session.startedAt,
      at: session.submittedAt ?? session.startedAt,
      seconds: session.seconds ?? 0,
      total: rows.length,
      answered: answered.length,
      right,
      wrong: answered.length - right,
      pending: rows.length - answered.length,
      rate: answered.length === 0 ? null : Math.round((right / answered.length) * 100),
      rows,
      byGroup,
      focus,
      advice,
      submitted: session.submittedAt !== null,
    }
  }

  /**
   * One whole paper in one sitting: every question on one screen, no per-question
   * clock; 交卷 then grades what has an answer key and asks for a self-mark on the
   * rest. The report groups misses by lecture (or module when untagged).
   */
  const startMock = (state, body) => {
    const material =
      typeof body.materialId === 'string' && body.materialId !== ''
        ? state.materials.find((item) => item.id === body.materialId)
        : undefined
    if (material === undefined && typeof body.materialId === 'string' && body.materialId !== '') {
      return { ok: false, error: 'material-not-found' }
    }
    const count = Math.max(5, Math.min(60, Math.round(Number(body.count) || 20)))
    const pool =
      material === undefined
        ? usableQuestions(state.questions)
        : state.questions.filter((question) => question.materialId === material.id)
    if (pool.length === 0) return { ok: false, error: material === undefined ? 'bank-empty' : 'paper-empty' }
    const picked =
      material === undefined
        ? pickQuestions(pool, count)
        : [...pool].sort((left, right) => (Number(left.no) || 0) - (Number(right.no) || 0)).slice(0, count)
    const mockId = randomUUID()
    const title =
      material === undefined
        ? `题库套题 · ${picked.length} 题`
        : `${String(material.name ?? '').replace(/\.pdf$/i, '')} · ${picked.length} 题`
    append({
      type: 'mock.start',
      payload: { mockId, title, materialId: material?.id ?? null, questionIds: picked.map((question) => question.id) },
    })
    return { ok: true, mockId, total: picked.length, title }
  }

  const submitMock = (state, body) => {
    const session = state.mocks.get(String(body.mockId ?? ''))
    if (session === undefined) return { ok: false, error: 'mock-not-found' }
    if (session.submittedAt !== null) return { ok: false, error: 'mock-already-submitted' }
    const answers =
      body.answers !== null && typeof body.answers === 'object' && !Array.isArray(body.answers)
        ? body.answers
        : {}
    // 有答案键的题当场判分；没有的留成「待判」，等你点对/错。
    for (const questionId of session.questionIds) {
      const question = state.questions.find((item) => item.id === questionId)
      if (question === undefined) continue
      const judged = typeof question.key === 'string' && question.key !== ''
      if (!judged) continue
      const chosen = String(answers[questionId] ?? session.answers?.[questionId] ?? '')
        .trim()
        .toUpperCase()
      append({
        type: 'practice.item',
        payload: {
          mockId: session.id,
          questionId,
          mode: 'mock',
          chosen,
          correct: chosen !== '' && chosen === question.key,
          seconds: 0,
        },
      })
    }
    append({
      type: 'mock.submit',
      payload: { mockId: session.id, answers, seconds: Math.max(0, Math.round(Number(body.seconds) || 0)) },
    })
    const next = fold(readEvents())
    const saved = next.mocks.get(session.id)
    return { ok: true, report: saved === undefined ? null : mockReportOf(next, saved) }
  }

  const markMock = (state, body) => {
    const session = state.mocks.get(String(body.mockId ?? ''))
    if (session === undefined) return { ok: false, error: 'mock-not-found' }
    const questionId = String(body.questionId ?? '')
    if (!session.questionIds.includes(questionId)) return { ok: false, error: 'question-not-in-mock' }
    const correct = body.correct === true
    // 重复点同一个答案就不要再记一遍（否则 question.mock 会重复计数）。
    if (session.marks?.[questionId] === correct) {
      return { ok: true, report: mockReportOf(state, session) }
    }
    append({ type: 'practice.item', payload: { mockId: session.id, questionId, mode: 'mock', chosen: '', correct, seconds: 0 } })
    append({ type: 'mock.mark', payload: { mockId: session.id, questionId, correct } })
    const next = fold(readEvents())
    const saved = next.mocks.get(session.id)
    return { ok: true, report: saved === undefined ? null : mockReportOf(next, saved) }
  }

  const answerMock = (state, body) => {
    const session = state.mocks.get(String(body.mockId ?? ''))
    if (session === undefined) return { ok: false, error: 'mock-not-found' }
    if (session.submittedAt !== null) return { ok: false, error: 'mock-already-submitted' }
    const questionId = String(body.questionId ?? '')
    if (!session.questionIds.includes(questionId)) return { ok: false, error: 'question-not-in-mock' }
    const chosen = String(body.chosen ?? '').trim().toUpperCase().slice(0, 4)
    append({ type: 'mock.answer', payload: { mockId: session.id, questionId, chosen } })
    return { ok: true }
  }

  const buildState = () => {
    const key = today()
    const events = readEvents()
    let state = fold(events)
    // Every Sunday — and every recap day, which is the plan's own weekly edge —
    // the plan is re-cut from the last two weeks of answers. Nothing is written
    // when the data does not justify a change.
    if ((isSunday(key) || isRecapDay(key)) && !state.rebalances.has(key)) {
      const proposal = rebalanceOf(withoutTodayRebalance(state, key), key)
      if (proposal.decisions.length > 0) {
        append({ type: 'plan.rebalance', payload: proposal })
        state = fold(readEvents())
      }
    }
    const settings = readSettings()
    const materialById = new Map(state.materials.map((material) => [material.id, material]))
    const lastWrongByQuestion = new Map()
    for (const [entry, value] of state.answers.entries()) {
      const parts = entry.split('|')
      if (parts.length !== 3) continue
      const [date, questionId, mode] = parts
      if (value?.correct === true) continue
      const prior = lastWrongByQuestion.get(questionId)
      if (prior === undefined || date >= prior.date) {
        lastWrongByQuestion.set(questionId, {
          date,
          mode,
          chosen: String(value?.chosen ?? ''),
          seconds: Number(value?.seconds) || 0,
          timedOut: value?.timedOut === true,
        })
      }
    }
    const ids = taskIds(key)
    const due = dueCards(state, key)
    const doneToday = state.completed.get(key) ?? []
    const newest = newestCard(state)
    const outputRecord = state.answers.get(`${key}|output`)
    const plan = state.plans.get(key) ?? null
    const framework = plan === null ? undefined : state.frameworks.find((item) => item.module === plan.module)
    // First contact with a module: the three-line framework comes before its questions.
    const gate = plan !== null && framework === undefined
    const limit = plan === null ? 0 : (LIMITS[plan.module] ?? 0)
    const practiceItems =
      plan === null
        ? []
        : plan.questionIds
            .map((id) => state.questions.find((question) => question.id === id))
            .filter((question) => question !== undefined)
            .map((question) => {
              const record = state.answers.get(`${key}|${question.id}|timed`)
              const solved =
                record === undefined
                  ? null
                  : {
                      correct: record.correct === true,
                      timedOut: record.timedOut === true,
                      chosen: record.chosen ?? '',
                    }
              const judged = typeof question.key === 'string' && question.key !== ''
              return {
                id: question.id,
                stem: question.stem,
                answer: question.answer,
                options: question.options ?? [],
                judged,
                done: solved !== null,
                // The verdict has to survive a re-render (it used to be wiped the
                // moment the state refreshed, so the answer looked lost).
                solved,
                // Never ship the key before the question is answered.
                key: solved === null || !judged ? '' : question.key,
              }
            })
    const pending = practiceItems.filter((item) => !item.done).length
    const practiceDone = doneToday.includes(ids.practice)

    const PLAN_DAYS_LIST = planOf(state)
    const todayEntry = PLAN_DAYS_LIST.find((entry) => entry.date === key) ?? null
    const latestRebalance = [...state.rebalances.values()].pop() ?? null
    const rebalanceProposal = rebalanceOf(withoutTodayRebalance(state, key), key)
    const todayLecture =
      todayEntry === null || todayEntry.title === undefined
        ? null
        : (LECTURES.find((item) => item.module === todayEntry.module && item.no === todayEntry.no) ?? null)
    const unitTitle =
      todayLecture !== null
        ? `${todayLecture.module} · 第 ${todayLecture.no} 讲 ${todayLecture.title}（${todayEntry.inLecture}/${todayEntry.days}）${todayEntry.repeat === true ? ' · 加练' : ''}`
        : ''

    const tasks = [
      {
        id: ids.review,
        kind: due.length > 0 ? 'review' : todayLecture !== null ? 'lecture' : 'new',
        title:
          due.length > 0
            ? `到期复习 ${due.length} 张`
            : unitTitle === ''
              ? newest === undefined
                ? '录入今天学的第一个知识点'
                : '新学一个知识点'
              : unitTitle,
        minutes: due.length > 0 ? 12 : 10,
        status: doneToday.includes(ids.review) ? 'done' : 'todo',
        hint:
          due.length > 0
            ? '闭卷先写，写完再对照；看过要点必须关掉重答一次。'
            : todayLecture !== null
              ? todayLecture.goal
              : '标题 + 3 个关键词 + 两三句要点，明天自动进复习队列。',
      },
      {
        id: ids.practice,
        kind:
          state.questions.length === 0
            ? 'practice'
            : plan === null
              ? 'practice-pending'
              : gate
                ? 'framework-gate'
                : 'practice',
        title:
          state.questions.length === 0
            ? '定向练习（题库还空着）'
            : plan === null
              ? `生成今日题组（候选 ${state.questions.length} 题）`
              : gate
                ? `先交「${plan.module}」的三行框架`
                : `${plan.reason === 'lecture' ? `${plan.skill} · 训练` : plan.reason === 'mixed' ? '混排练习' : '定向练习'}：${plan.skill} · ${plan.questionIds.length} 题`,
        minutes: plan === null || gate ? 3 : Math.max(25, Math.ceil((practiceItems.length * Math.max(limit, 30)) / 60)),
        status: practiceDone ? 'done' : 'todo',
        hint:
          state.questions.length === 0
            ? '先去「错题」页录一道错题；系统只从你录的题里出。'
            : plan === null
              ? '点开始，按当前题库抽 2–4 题；生成后今天固定，不会因为你又录了题而变化。'
              : gate
                ? '第一次练这个模块，先写三行：识别信号 / 第一步动作 / 常见陷阱。交完才出题。'
                : plan.reason === 'mixed'
                  ? `跨 ${plan.skills.length} 种相近题型混排：先判断题型再动手；单题红线 ${limit === 0 ? '不限时' : `${limit} 秒`}，超时算错。`
                  : `只练「${plan.module} / ${plan.skill}」这一个微技能；单题红线 ${limit === 0 ? '不限时' : `${limit} 秒`}，超时算错。`,
      },
      {
        id: ids.output,
        kind: 'output',
        title: `费曼输出：${newest?.title ?? '今天学的知识点'}`,
        minutes: 10,
        status: doneToday.includes(ids.output) ? 'done' : 'todo',
        hint: `用自己的话讲一遍，至少 ${MIN_OUTPUT_CHARS} 字并覆盖关键词；不达标不算完成。`,
      },
      {
        id: ids.article,
        kind: 'article',
        title: '素材精读：今天一篇',
        minutes: 10,
        status: doneToday.includes(ids.article) ? 'done' : 'todo',
        hint: '抓一篇人民日报评论，填三件套 + 复述；保存后自动打勾。',
      },
    ]

    const timedItems = [...state.answers.entries()]
      .filter(([key2, value]) => key2.endsWith('|timed') && value.mode === 'timed')
      .map(([, value]) => value)
    const untimedItems = [...state.answers.entries()]
      .filter(([key2, value]) => key2.endsWith('|untimed') && value.mode === 'untimed')
      .map(([, value]) => value)
    const rate = (list) =>
      list.length === 0 ? null : Number(((list.filter((item) => item.correct).length / list.length) * 100).toFixed(0))
    const timedAccuracy = rate(timedItems)
    const untimedAccuracy = rate(untimedItems)
    const delta = timedAccuracy === null || untimedAccuracy === null ? null : untimedAccuracy - timedAccuracy
    const timeoutRate =
      timedItems.length === 0
        ? null
        : Number(((timedItems.filter((item) => item.timedOut).length / timedItems.length) * 100).toFixed(0))
    const avgSeconds =
      timedItems.length === 0
        ? null
        : Math.round(timedItems.reduce((sum, item) => sum + item.seconds, 0) / timedItems.length)

    const xpTotal = state.xp
    const streak = streakOf(state, key)
    const last7 = []
    for (let index = 6; index >= 0; index -= 1) {
      const date = shift(key, -index)
      const done = (state.completed.get(date) ?? []).length
      last7.push({ date, done, rate: done / 4 })
    }

    // Badges are derived, never granted by an animation: one condition, one check.
    // A card that is not due is NOT a review: it is only shown as a preview, and
    // answering it must never move its stage (that used to inflate the ladder).
    const reviewCard = due[0] ?? newest
    const reviewIsDue = due[0] !== undefined
    // Cards already passed today (retry mode), so the page can show 2/5.
    const passedToday = new Set()
    for (const event of state.events ?? []) {
      if (event?.type !== 'review.attempt') continue
      if (String(event.at ?? '').slice(0, 10) !== key) continue
      if (event.payload?.mode !== 'retry' || event.payload?.result !== 'pass') continue
      passedToday.add(String(event.payload?.cardId ?? ''))
    }
    const doneMap = {}
    for (const [date, list] of state.completed.entries()) {
      if (list.length > 0) doneMap[date] = list.length
    }
    const nextDue = state.cards.reduce(
      (min, card) => (card.dueDate !== null && card.dueDate > key && (min === null || card.dueDate < min) ? card.dueDate : min),
      null,
    )
    const overdueCards = state.cards.filter((card) => card.dueDate !== null && card.dueDate < key)
    const trend = []
    for (let index = 6; index >= 0; index -= 1) {
      const date = shift(key, -index)
      const items = [...state.answers.entries()]
        .filter(([entry, value]) => entry.startsWith(`${date}|`) && value.mode === 'timed')
        .map(([, value]) => value)
      trend.push({
        date,
        total: items.length,
        rate: items.length === 0 ? null : Math.round((items.filter((item) => item.correct).length / items.length) * 100),
      })
    }
    const weekStartKey = (() => {
      const [year, month, day] = key.split('-').map(Number)
      const date = new Date(year, month - 1, day)
      return shift(key, -((date.getDay() + 6) % 7))
    })()
    const week = []
    for (let index = 0; index < 7; index += 1) {
      const date = shift(weekStartKey, index)
      const done = (state.completed.get(date) ?? []).length
      week.push({ date, done, isToday: date === key })
    }
    const skillCount = new Set(state.questions.map((question) => `${question.module}|${question.skill}`)).size
    const recallPassed = state.materials.filter((material) => material.recallPassed).length
    const activeDays = last7.filter((row) => row.done > 0).length
    const badges = [
      { id: 'closed_book_first_pass', earned: state.cards.some((card) => card.passes >= 1) },
      { id: 'streak_7', earned: streak.best >= 7 },
      {
        id: 'timed_80',
        earned:
          timedItems.length >= 20 &&
          timedItems.filter((item) => item.correct).length / timedItems.length >= 0.8,
      },
      { id: 'skills_5', earned: skillCount >= 5 },
      { id: 'recall_10', earned: recallPassed >= 10 },
      { id: 'visits_4', earned: activeDays >= 4 },
    ]
    writeSnapshot(state, key)

    return {
      ok: true,
      build: PLUGIN_VERSION,
      today: key,
      dataRoot: root,
      eventsFile: join(eventsDir, `${key.slice(0, 7)}.jsonl`),
      xp: { total: xpTotal, level: Math.floor(xpTotal / 100) + 1, into: xpTotal % 100, need: 100 },
      streak: { days: streak.days, best: streak.best, qualified: streak.qualified },
      completion: { done: doneToday.length, total: 4 },
      tasks,
      review:
        reviewCard === undefined
          ? null
          : {
              cardId: reviewCard.id,
              title: reviewCard.title,
              keywords: reviewCard.keywords,
              points: reviewCard.points,
              stage: reviewCard.stage,
              dueCount: due.length,
              // Whether this particular card is due today: a not-due card is a
              // preview, not a review, and must not require an answer.
              due: reviewIsDue,
              dueDate: reviewCard.dueDate ?? '',
              // The ladder, so the page can show what "第 2 档" means.
              intervals: STEPS,
              stageTotal: STEPS.length,
              passedToday: passedToday.size,
            },
      practice:
        plan === null
          ? state.questions.length === 0
            ? null
            : {
                ready: false,
                candidates: usableQuestions(state.questions).length,
                // Questions that quote a figure/table/passage the bank never
                // stored: they cannot be answered, so they are never drawn.
                contextOnly: state.questions.length - usableQuestions(state.questions).length,
              }
          : {
              ready: true,
              module: plan.module,
              skill: plan.skill,
              skills: plan.skills ?? [],
              limitSeconds: limit,
              pending,
              gate,
              items: practiceItems,
              reason: plan.reason,
            },
      output: {
        title: newest?.title ?? '今天学的知识点',
        keywords: newest?.keywords ?? [],
        minChars: MIN_OUTPUT_CHARS,
        passedToday: outputRecord?.passed === true,
      },
      questionTotal: state.questions.length,
      bank: {
        total: state.questions.length,
        byModule: state.questions.reduce((acc, question) => {
          acc[question.module] = (acc[question.module] ?? 0) + 1
          return acc
        }, {}),
      },
      questions: state.questions.slice(0, 500).map((question) => {
        const material = question.materialId ? materialById.get(question.materialId) : undefined
        const source = material !== undefined ? materialSourceOf(material) : null
        return {
          id: question.id,
          module: question.module,
          skill: question.skill,
          stem: question.stem,
          options: question.options ?? [],
          answer: question.answer ?? '',
          key: question.key ?? '',
          no: question.no ?? 0,
          materialId: question.materialId ?? null,
          source:
            source ?? {
              type: question.sourceType ?? '',
              year: question.sourceYear ?? '',
              label: question.sourceLabel ?? '',
              date: question.sourceDate ?? '',
              materialId: null,
              materialTitle: '',
              materialKind: '',
            },
          lastWrong: lastWrongByQuestion.get(question.id) ?? null,
          logged: question.logged === true,
          userAnswer: question.userAnswer ?? '',
          aiScore: Number(question.aiScore) || 0,
          aiTotal: Number(question.aiTotal) || 0,
          aiComment: question.aiComment ?? '',
          aiFix: question.aiFix ?? '',
          aiHits: question.aiHits ?? [],
          aiMisses: question.aiMisses ?? [],
          frameworkId: question.frameworkId,
          lecture: question.lecture ?? '',
          timed: question.timed,
          wrong: question.wrong,
          untimed: question.untimed,
          createdAt: question.createdAt,
        }
      }),
      // The panel filters, sorts and pages client-side, so it needs the whole
      // library, not a 30-row window: a few hundred pulls would otherwise vanish.
      materials: state.materials.slice(0, 500).map((material) => ({
        id: material.id,
        name: material.name,
        ext: material.ext,
        kind: material.kind,
        // Old rows predate the tag: derive it from the name instead of migrating.
        paper: material.paper || paperFromName(material.name) || (material.kind === 'essay' ? 'shenlun' : ''),
        auto: material.auto,
        essay: material.essay,
        grade: material.grade,
        split: state.questions.filter((question) => question.materialId === material.id).length,
        suggestion:
          material.grade?.advice ||
          suggestionOf(
            material,
            settings.grade.fields,
            state.questions.filter((question) => question.materialId === material.id).length,
            settings.fields,
          ),
        chars: material.chars,
        pages: material.pages,
        warning: material.warning,
        createdAt: material.createdAt,
        sourceKind: material.sourceKind,
        sourceUrl: material.sourceUrl,
        // Row subtitle: which column it came from and when it was published.
        origin:
          material.sourceLabel ||
          (typeof material.edition === 'string' ? String(material.edition).split(' ')[0] : '') ||
          sourceHost(material.sourceUrl),
        date:
          material.articleDate ||
          dateFromUrl(material.sourceUrl) ||
          // An uploaded file has no publication date; its import date is the
          // honest fallback. A paper's download date would be misleading.
          (material.kind === 'article' ? String(material.createdAt ?? '').slice(0, 10) : ''),
        sourceLabel: material.sourceLabel,
        articleDate: material.articleDate,
        edition: material.edition,
        license: material.license,
        parsed: material.parsed,
        title: material.title,
        source: material.source,
        topic: material.topic,
        frameworkId: material.frameworkId,
        keywords: material.keywords,
        summary: material.summary,
        why: material.why,
        quotes: material.quotes,
        thesis: material.thesis,
        points: material.points,
        evidence: material.evidence,
        methods: material.methods,
        opening: material.opening,
        closing: material.closing,
        // The recall text is what the reader wrote; it must survive closing the
        // article, otherwise a short retry looks like the save erased it.
        recall: material.recall,
        recallPassed: material.recallPassed,
        // User-defined breakdown fields, keyed by `cf_…` id.
        custom: material.custom !== null && typeof material.custom === 'object' ? material.custom : {},
        // AI-generated 申论 questions and the learner's answers, per kind.
        exam: material.exam ?? null,
        examAnswers: material.examAnswers ?? {},
        reading: material.reading ?? '',
        readingReview: material.readingReview ?? null,
        readingReviewCollapsed: material.readingReviewCollapsed !== false,
        examGrade: material.examGrade ?? null,
        examExpert: material.examExpert ?? null,
      })),
      levels: Object.keys(LEVELS).map((level) => ({
        level,
        chars: LEVELS[level].chars,
        markers: LEVELS[level].markers,
      })),
      frameworks: state.frameworks.map((item) => ({
        id: item.id,
        module: item.module,
        signals: item.signals,
        firstStep: item.firstStep,
        traps: item.traps,
        createdAt: item.createdAt,
        questions: state.questions.filter((question) => question.frameworkId === item.id).length,
        materials: state.materials.filter((material) => material.frameworkId === item.id).length,
      })),
      contrasts: state.contrasts.map((item) => ({
        id: item.id,
        a: item.a,
        b: item.b,
        same: item.same,
        diff: item.diff,
        mnemonic: item.mnemonic,
        module: item.module,
        createdAt: item.createdAt,
      })),
      badges,
      lectures: LECTURES.map((lecture) => ({
        key: `${lecture.module}#${lecture.no}`,
        module: lecture.module,
        no: lecture.no,
        title: lecture.title,
        tally: state.questions.filter((question) => question.lecture === `${lecture.module}#${lecture.no}`).length,
      })),
      untagged: state.questions.filter((question) => (question.lecture ?? '') === '').length,
      plan: {
        start: PLAN_START,
        total: PLAN_DAYS,
        days: PLAN_DAYS_LIST,
        done: doneMap,
        today: todayEntry,
        // 计划已改成素材 + 真题，旧的「每周重排教案」不再适用。
        adjust: null,
        proposal: { summary: '', decisions: [] },
      },
      // 学习计划页：总量 → 按月 → 按日。总量是有限的（10 年真题 + 每天 1 篇素材），
      // 所以这里先把账算平，再把 12 个月和每天的量拆出来。
      study: (() => {
        const horizonStart = PLAN_START
        const horizonEnd = PLAN_END
        const totalDays = PLAN_DAYS
        const exams = state.materials.filter((material) => material.kind === 'exam')
        const articles = state.materials.filter((material) => material.kind === 'article')
        // 10 年国考，每年行测 + 申论各一套；真题页没全部导入时，仍按这个数排。
        const examYears = PLAN_PAPER_YEARS
        const plan = planOf(state)
        const byDate = new Map(plan.map((entry) => [entry.date, entry]))
        const phaseOf = (date) =>
          date <= shift(PLAN_START, 55)
            ? 'p1'
            : date <= shift(PLAN_START, 139)
              ? 'p2'
              : date <= shift(PLAN_START, 239)
                ? 'p3'
                : 'p4'
        const buckets = new Map()
        for (let index = 0; index < totalDays; index += 1) {
          const date = shift(horizonStart, index)
          const month = date.slice(0, 7)
          const bucket = buckets.get(month) ?? {
            month,
            days: 0,
            papers: 0,
            paperYears: [],
            recapDays: 0,
            mockDays: 0,
            restDays: 0,
            fullDays: 0,
            partDays: 0,
          }
          bucket.days += 1
          const entry = byDate.get(date)
          if (entry === undefined) bucket.restDays += 1
          else if (entry.kind === 'paper') {
            bucket.papers += 1
            if (typeof entry.year === 'string' && entry.year !== '' && !bucket.paperYears.includes(entry.year)) {
              bucket.paperYears.push(entry.year)
            }
          } else if (entry.kind === 'recap') bucket.recapDays += 1
          else if (entry.kind === 'mock') bucket.mockDays += 1
          const done = (state.completed.get(date) ?? []).length
          if (done >= 4) bucket.fullDays += 1
          else if (done > 0) bucket.partDays += 1
          buckets.set(month, bucket)
        }
        const months = [...buckets.values()].map((bucket) => ({
          ...bucket,
          phase: phaseOf(`${bucket.month}-01`),
          examYear: bucket.paperYears[0] ?? '',
          articles: bucket.days,
          active: key.slice(0, 7) === bucket.month,
        }))
        const totals = {
          days: totalDays,
          papers: examYears.length * 2,
          papersHave: exams.length,
          // 国考行测 130 题左右一套，申论 5 题一套：够用来做"每天几题"的除法。
          examQuestions: examYears.length * 130,
          essayQuestions: examYears.length * 5,
          articles: totalDays,
          articlesHave: articles.length,
          questions: state.questions.length,
          questionsFromPaper: state.questions.filter(
            (question) => typeof question.materialId === 'string' && question.materialId !== '',
          ).length,
          recallPassed: state.materials.filter((material) => material.recallPassed).length,
          fullDays: [...state.completed.values()].filter((list) => list.length >= 4).length,
        }
        return {
          horizonStart,
          horizonEnd,
          totalDays,
          years: examYears,
          totals,
          months,
          currentPhase: phaseOf(key),
          // 每天要学多少，是从总量除出来的，不是拍脑袋。
          perDay: {
            questions: Math.max(1, Math.round(totals.examQuestions / totalDays)),
            articles: 1,
            papersPerMonth: Number((totals.papers / Math.max(1, months.length)).toFixed(1)),
          },
        }
      })(),
      // 套题：进行中的那一场（答题卡随刷新恢复）+ 上一场的报告。
      mock: (() => {
        const sessions = [...state.mocks.values()]
        const active = sessions.filter((session) => session.submittedAt === null).pop() ?? null
        const last = sessions.filter((session) => session.submittedAt !== null).pop() ?? null
        return {
          active: active === null ? null : mockReportOf(state, active),
          last: last === null ? null : mockReportOf(state, last),
        }
      })(),
      unitTitle,
      lecture:
        todayLecture === null
          ? null
          : {
              module: todayLecture.module,
              no: todayLecture.no,
              title: todayLecture.title,
              goal: todayLecture.goal,
              keys: todayLecture.keys ?? [],
              signals: todayLecture.signals ?? '',
              steps: Array.isArray(todayLecture.steps) ? todayLecture.steps : [],
              traps: todayLecture.traps ?? '',
              train: todayLecture.train ?? '',
              inLecture: todayEntry.inLecture,
              days: todayEntry.days,
              // A drill day added by the weekly rebalance.
              repeat: todayEntry.repeat === true,
            },
      queue: {
        total: state.cards.length,
        dueToday: due.length,
        nextDue,
        overdue: overdueCards.length,
        oldestOverdue: overdueCards.reduce((min, card) => (min === null || card.dueDate < min ? card.dueDate : min), null),
      },
      trend,
      week,
      python: { path: pythonPath, available: existsSync(pythonPath) },
      sources: readSources(),
      grade: {
        fields: settings.grade.fields,
        options: settings.fields.map((field) => field.id),
        provider: settings.grade.provider,
        model: settings.grade.model,
        pricing: settings.grade.pricing,
        configured: settings.grade.provider !== '' && settings.grade.model !== '',
        llm: llmService() !== null,
      },
      display: settings.display,
      // The breakdown form renders in this order; `defaultLabel` lets the page
      // tell a renamed built-in from one still using its shipped label.
      fields: settings.fields.map((field) => ({
        id: field.id,
        label: field.label,
        kind: field.kind,
        defaultLabel: field.kind === 'builtin' ? (GRADE_LABELS[field.id] ?? '') : '',
      })),
      topics: settings.topics,
      modules: Object.entries(SKILLS).map(([module, skills]) => ({
        module,
        skills,
        limitSeconds: LIMITS[module] ?? 0,
      })),
      stats: {
        last7,
        onTimeRate:
          state.cards.length === 0
            ? null
            : Number(((state.cards.filter((card) => card.fails === 0).length / state.cards.length) * 100).toFixed(0)),
        timedAccuracy,
        untimedAccuracy,
        delta,
        timeoutRate,
        avgSeconds,
        completedToday: doneToday.length,
      },
    }
  }

  const taskIds = (key) => ({
    review: `t_${key}_review`,
    practice: `t_${key}_practice`,
    output: `t_${key}_output`,
    article: `t_${key}_article`,
  })

  /* -------------------------------------------------------------- actions */

  const keywordList = (value) => {
    if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean)
    if (typeof value !== 'string') return []
    return value
      .split(/[,，、\s;；]+/)
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 12)
  }

  const check = (keywords, text) => {
    const body = typeof text === 'string' ? text.trim() : ''
    const hits = keywords.filter((word) => body.includes(word))
    const misses = keywords.filter((word) => !body.includes(word))
    const needed = Math.ceil(keywords.length * 0.6)
    return {
      hits: hits.length,
      total: keywords.length,
      misses,
      needed,
      chars: body.length,
      passed: hits.length >= needed,
    }
  }

  const act = async (body) => {
    const key = today()
    const state = fold(readEvents())
    const action = typeof body?.type === 'string' ? body.type : ''
    const ids = taskIds(key)

    switch (action) {
      case 'card.add': {
        const title = String(body.title ?? '').trim().slice(0, 120)
        if (title === '') return { ok: false, error: 'title-required' }
        const keywords = keywordList(body.keywords)
        if (keywords.length === 0) return { ok: false, error: 'keywords-required' }
        append({
          type: 'card.add',
          payload: {
            cardId: randomUUID(),
            title,
            keywords,
            points: String(body.points ?? '').slice(0, 4000),
          },
        })
        append({ type: 'task.complete', payload: { taskId: ids.review, kind: 'new', minutes: 5 } })
        return { ok: true }
      }

      case 'question.add': {
        const module = String(body.module ?? '')
        if (!Array.isArray(SKILLS[module])) return { ok: false, error: 'module-required' }
        const skill = String(body.skill ?? '')
        if (!SKILLS[module].includes(skill)) return { ok: false, error: 'skill-required' }
        const material = typeof body.materialId === 'string' ? state.materials.find((item) => item.id === body.materialId) : undefined
        const source = questionSourceFields(material, body)
        // 同一篇文章同一道题（连同我的作答）只记一次错题。
        if (material !== undefined) {
          const existing = state.questions.find(
            (item) =>
              item.materialId === material.id &&
              item.stem === String(body.stem ?? '') &&
              (item.userAnswer ?? '') === String(body.userAnswer ?? ''),
          )
          if (existing !== undefined) return { ok: true, existing: true }
        }
        append({
          type: 'question.add',
          payload: {
            questionId: randomUUID(),
            module,
            skill,
            stem: String(body.stem ?? '').slice(0, 2000),
            answer: String(body.answer ?? '').slice(0, 2000),
            key: questionKeyOf(body.key),
            options: questionOptions(body.options),
            no: Number(body.no) || 0,
            materialId: material?.id ?? null,
            sourceType: source.type,
            sourceYear: source.year,
            sourceLabel: source.label,
            sourceDate: source.date,
            frameworkId: typeof body.frameworkId === 'string' ? body.frameworkId : null,
            // Article AI question: what the learner wrote and what the model said.
            userAnswer: String(body.userAnswer ?? '').slice(0, 4000),
            aiScore: Number(body.aiScore) || 0,
            aiTotal: Number(body.aiTotal) || 0,
            aiComment: String(body.aiComment ?? '').slice(0, 400),
            aiFix: String(body.aiFix ?? '').slice(0, 400),
            aiHits: Array.isArray(body.aiHits) ? body.aiHits.map(String).slice(0, 8) : [],
            aiMisses: Array.isArray(body.aiMisses) ? body.aiMisses.map(String).slice(0, 8) : [],
            logged: true,
          },
        })
        return { ok: true }
      }

      case 'question.update': {
        const question = state.questions.find((item) => item.id === body.questionId)
        if (question === undefined) return { ok: false, error: 'question-not-found' }
        const module = String(body.module ?? question.module)
        if (!Array.isArray(SKILLS[module])) return { ok: false, error: 'module-required' }
        const skill = String(body.skill ?? question.skill)
        if (!SKILLS[module].includes(skill)) return { ok: false, error: 'skill-required' }
        const material = typeof body.materialId === 'string' ? state.materials.find((item) => item.id === body.materialId) : undefined
        const source = questionSourceFields(material, body)
        append({
          type: 'question.update',
          payload: {
            questionId: question.id,
            module,
            skill,
            stem: String(body.stem ?? question.stem ?? '').slice(0, 2000),
            answer: String(body.answer ?? question.answer ?? '').slice(0, 2000),
            key: body.key === undefined ? (question.key ?? '') : questionKeyOf(body.key),
            options: body.options === undefined ? (question.options ?? []) : questionOptions(body.options),
            no: body.no === undefined ? (question.no ?? 0) : Number(body.no) || 0,
            materialId: material?.id ?? null,
            sourceType: source.type,
            sourceYear: source.year,
            sourceLabel: source.label,
            sourceDate: source.date,
            frameworkId: typeof body.frameworkId === 'string' ? body.frameworkId : null,
          },
        })
        return { ok: true }
      }

      case 'question.remove': {
        const question = state.questions.find((item) => item.id === body.questionId)
        if (question === undefined) return { ok: false, error: 'question-not-found' }
        append({ type: 'question.remove', payload: { questionId: question.id } })
        return { ok: true }
      }

      case 'framework.save': {
        const module = String(body.module ?? '')
        if (!Array.isArray(SKILLS[module])) return { ok: false, error: 'module-required' }
        const signals = String(body.signals ?? '').trim().slice(0, 200)
        const firstStep = String(body.firstStep ?? '').trim().slice(0, 200)
        const traps = String(body.traps ?? '').trim().slice(0, 200)
        if (signals === '' || firstStep === '' || traps === '') {
          return { ok: false, error: 'framework-incomplete' }
        }
        // One framework per module: editing keeps its id, otherwise every
        // article and question that linked to it would silently lose the link.
        const existing = state.frameworks.find((item) => item.module === module)
        const frameworkId = existing?.id ?? randomUUID()
        append({
          type: 'framework.save',
          payload: { frameworkId, module, signals, firstStep, traps },
        })
        return { ok: true, frameworkId }
      }

      case 'contrast.save': {
        const a = String(body.a ?? '').trim().slice(0, 40)
        const b = String(body.b ?? '').trim().slice(0, 40)
        if (a === '' || b === '') return { ok: false, error: 'pair-required' }
        const same = String(body.same ?? '').trim().slice(0, 600)
        const diff = String(body.diff ?? '').trim().slice(0, 1200)
        const mnemonic = String(body.mnemonic ?? '').trim().slice(0, 200)
        if (diff === '' && mnemonic === '') return { ok: false, error: 'diff-required' }
        append({
          type: 'contrast.save',
          payload: { contrastId: randomUUID(), a, b, same, diff, mnemonic, module: String(body.module ?? '') },
        })
        // The contrast card joins the spaced queue: recall must mention both sides.
        append({
          type: 'card.add',
          payload: {
            cardId: randomUUID(),
            title: `对比：${a} vs ${b}`,
            keywords: [a, b],
            points: [
              same === '' ? '' : `相同点：${same}`,
              diff === '' ? '' : `差异：\n${diff}`,
              mnemonic === '' ? '' : `口诀：${mnemonic}`,
            ]
              .filter((line) => line !== '')
              .join('\n'),
          },
        })
        return { ok: true }
      }

      case 'article.grade': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        const settings = readSettings()
        const grade = settings.grade
        const defs = settings.fields
        // Paid grading stays off until a model is chosen; the click is the switch.
        if (grade.provider === '' || grade.model === '') return { ok: false, error: 'model-not-configured' }
        // Only the fields ticked in the config panel leave this machine.
        const fields = grade.fields.filter((field) => fieldValue(material, field).trim() !== '')
        if (fields.length === 0) return { ok: false, error: 'nothing-to-grade' }
        const found = readMaterial(material.id)
        const articleText = found === null ? '' : found.text.slice(0, 4000).replace(/\s+/g, ' ').trim()
        const result = await completeText({
          provider: grade.provider,
          model: grade.model,
          maxTokens: 2000,
          prompt: gradePrompt(material, fields, articleText, defs),
        })
        if (result.ok !== true) return { ok: false, error: result.error }
        const parsed = parseScoreJson(result.text, defs)
        if (parsed === null) return { ok: false, error: 'model-bad-response' }
        // Models often skip a whole section of a long JSON answer. When the
        // per-field notes are missing, ask once more with a prompt that has
        // nothing else to do; the score from the first call still stands.
        let fixes = parsed.fixes
        const usage = {
          input: result.usage?.input ?? 0,
          output: result.usage?.output ?? 0,
        }
        if (Object.keys(fixes).length === 0) {
          const retry = await completeText({
            provider: grade.provider,
            model: grade.model,
            maxTokens: 1500,
            prompt: fixesPrompt(material, fields, articleText, defs),
          })
          if (retry.ok === true) {
            fixes = parseFixesOnly(retry.text, defs)
            usage.input += retry.usage?.input ?? 0
            usage.output += retry.usage?.output ?? 0
          }
        }
        const tokens = usage.input + usage.output > 0 ? usage : null
        const model = `${grade.provider}/${grade.model}`
        append({
          type: 'article.grade',
          payload: { materialId: material.id, ...parsed, fixes, usage: tokens, model, fields },
        })
        return { ok: true, ...parsed, fixes, usage: tokens, model, fields }
      }

      case 'exam.generate': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        const settings = readSettings()
        const grade = settings.grade
        if (grade.provider === '' || grade.model === '') return { ok: false, error: 'model-not-configured' }
        const found = readMaterial(material.id)
        const articleText = found === null ? '' : found.text.replace(/\s+/g, ' ').trim()
        if (articleText.length < 200) return { ok: false, error: 'no-text' }
        const result = await completeText({
          provider: grade.provider,
          model: grade.model,
          maxTokens: 2600,
          prompt: examPrompt(material, articleText.slice(0, 6000)),
        })
        if (result.ok !== true) return { ok: false, error: result.error }
        const questions = parseExamQuestions(result.text)
        if (questions === null) return { ok: false, error: 'model-bad-response' }
        const model = `${grade.provider}/${grade.model}`
        append({
          type: 'article.exam',
          payload: {
            materialId: material.id,
            questions,
            model,
            usage:
              result.usage === null
                ? null
                : { input: Number(result.usage.input) || 0, output: Number(result.usage.output) || 0 },
          },
        })
        return { ok: true, questions, model }
      }

      case 'reading.review': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        const reading = String(body.reading ?? material.reading ?? '').trim()
        if (reading.length < 20) return { ok: false, error: 'reading-required' }
        const settings = readSettings()
        const grade = settings.grade
        if (grade.provider === '' || grade.model === '') return { ok: false, error: 'model-not-configured' }
        const found = readMaterial(material.id)
        const articleText = found === null ? '' : found.text.replace(/\s+/g, ' ').trim()
        if (articleText.length < 200) return { ok: false, error: 'no-text' }
        const result = await completeText({
          provider: grade.provider,
          model: grade.model,
          maxTokens: 1600,
          prompt: readingPrompt(material, articleText.slice(0, 6000), reading.slice(0, 4000), grade.style),
        })
        if (result.ok !== true) return { ok: false, error: result.error }
        const review = parseReadingReview(result.text)
        if (review === null) return { ok: false, error: 'model-bad-response' }
        const model = `${grade.provider}/${grade.model}`
        append({
          type: 'article.reading.review',
          payload: { materialId: material.id, reading, ...review, model },
        })
        return { ok: true, review, model }
      }

      case 'reading.collapse': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        append({
          type: 'article.reading.collapse',
          payload: { materialId: material.id, collapsed: body.collapsed === true },
        })
        return { ok: true }
      }

      case 'exam.grade': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        if (material.exam === null || (material.exam?.questions ?? []).length === 0) {
          return { ok: false, error: 'exam-required' }
        }
        const settings = readSettings()
        const grade = settings.grade
        if (grade.provider === '' || grade.model === '') return { ok: false, error: 'model-not-configured' }
        // `kind` 为空 = 五题一起批；给了某一类 = 只批这一道，其余结果保留。
        const kind = String(body.kind ?? '')
        if (kind !== '' && !EXAM_KINDS.some((spec) => spec.kind === kind)) return { ok: false, error: 'bad-kind' }
        const kinds = kind === '' ? EXAM_KINDS : EXAM_KINDS.filter((spec) => spec.kind === kind)
        const source =
          body.answers !== null && typeof body.answers === 'object' && !Array.isArray(body.answers)
            ? body.answers
            : (material.examAnswers ?? {})
        const answers = Object.fromEntries(
          EXAM_KINDS.map((spec) => [spec.kind, String(source[spec.kind] ?? '').trim().slice(0, 6000)]),
        )
        if (kinds.every((spec) => answers[spec.kind] === '')) return { ok: false, error: 'answers-required' }
        const found = readMaterial(material.id)
        const articleText = found === null ? '' : found.text.replace(/\s+/g, ' ').trim()
        if (articleText.length < 200) return { ok: false, error: 'no-text' }
        const result = await completeText({
          provider: grade.provider,
          model: grade.model,
          maxTokens: kind === '' ? 2800 : 1200,
          prompt: examGradePrompt(material, articleText.slice(0, 6000), material.exam, answers, grade.style, kinds),
        })
        if (result.ok !== true) return { ok: false, error: result.error }
        const parsed = parseExamGrade(result.text)
        if (parsed === null) return { ok: false, error: 'model-bad-response' }
        const model = `${grade.provider}/${grade.model}`
        // 单题批改：只取这一题的新结果；其余题保留旧结果，但答案变过的旧结果作废。
        const parsedItems = {}
        for (const spec of kinds) {
          if (parsed.items[spec.kind] !== undefined) parsedItems[spec.kind] = parsed.items[spec.kind]
        }
        const previous = material.examGrade
        const previousItems = previous?.items ?? {}
        const previousAnswers = previous?.answers ?? {}
        const items = {}
        for (const spec of EXAM_KINDS) {
          if (parsedItems[spec.kind] !== undefined) {
            items[spec.kind] = parsedItems[spec.kind]
            continue
          }
          if (kind !== '' && previousItems[spec.kind] !== undefined) {
            const was = previousAnswers[spec.kind]
            if (was !== undefined && was === answers[spec.kind]) items[spec.kind] = previousItems[spec.kind]
          }
        }
        const overall = kind === '' ? parsed.overall : ''
        append({
          type: 'article.exam.grade',
          payload: {
            materialId: material.id,
            answers,
            items,
            overall,
            model,
            usage:
              result.usage === null
                ? null
                : { input: Number(result.usage.input) || 0, output: Number(result.usage.output) || 0 },
          },
        })
        return { ok: true, grade: { items, overall }, model }
      }

      case 'exam.expert': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        if (material.exam === null || (material.exam?.questions ?? []).length === 0) {
          return { ok: false, error: 'exam-required' }
        }
        const settings = readSettings()
        const grade = settings.grade
        if (grade.provider === '' || grade.model === '') return { ok: false, error: 'model-not-configured' }
        const kind = String(body.kind ?? '')
        const spec = EXAM_KINDS.find((item) => item.kind === kind)
        if (spec === undefined) return { ok: false, error: 'bad-kind' }
        const source =
          body.answers !== null && typeof body.answers === 'object' && !Array.isArray(body.answers)
            ? body.answers
            : (material.examAnswers ?? {})
        const answers = Object.fromEntries(
          EXAM_KINDS.map((item) => [item.kind, String(source[item.kind] ?? '').trim().slice(0, 6000)]),
        )
        const found = readMaterial(material.id)
        const articleText = found === null ? '' : found.text.replace(/\s+/g, ' ').trim()
        if (articleText.length < 200) return { ok: false, error: 'no-text' }
        const result = await completeText({
          provider: grade.provider,
          model: grade.model,
          maxTokens: 2400,
          prompt: examExpertPrompt(
            material,
            articleText.slice(0, 6000),
            material.exam,
            answers,
            kind,
            material.examGrade?.items?.[kind] ?? null,
          ),
        })
        if (result.ok !== true) return { ok: false, error: result.error }
        const parsed = parseExamExpert(result.text, spec)
        if (parsed === null) return { ok: false, error: 'model-bad-response' }
        const model = `${grade.provider}/${grade.model}`
        append({
          type: 'article.exam.expert',
          payload: {
            materialId: material.id,
            kind,
            item: parsed,
            answers,
            model,
            usage:
              result.usage === null
                ? null
                : { input: Number(result.usage.input) || 0, output: Number(result.usage.output) || 0 },
          },
        })
        return { ok: true, expert: parsed, model }
      }

      case 'display.save': {
        const settings = readSettings()
        const font = DISPLAY_FONTS.includes(body.font) ? body.font : settings.display.font
        const size = DISPLAY_SIZES.includes(body.size) ? body.size : settings.display.size
        const feedbackSize = FEEDBACK_SIZES.includes(body.feedbackSize)
          ? body.feedbackSize
          : settings.display.feedbackSize
        settings.display = { font, size, feedbackSize }
        writeSettings(settings)
        return { ok: true, display: settings.display }
      }

      case 'grade.config.save': {
        const settings = readSettings()
        const known = settings.fields.map((field) => field.id)
        const fields = (Array.isArray(body.fields) ? body.fields : [])
          .map((field) => String(field))
          .filter((field) => known.includes(field))
        // 拆解已改成真题五类，字段勾选不再是必填；没传就保留旧配置。
        settings.grade = normalizeGrade(
          {
            ...settings.grade,
            ...(fields.length > 0 ? { fields } : {}),
            provider: body.provider,
            model: body.model,
            style: body.style,
          },
          known,
        )
        writeSettings(settings)
        return { ok: true, grade: settings.grade }
      }

      case 'fields.save': {
        const raw = Array.isArray(body.fields) ? body.fields : []
        if (raw.length === 0) return { ok: false, error: 'fields-required' }
        const list = []
        const ids = new Set()
        const labels = new Set()
        for (const entry of raw) {
          const id = String(entry?.id ?? '').trim()
          const builtin = GRADE_FIELDS.includes(id)
          if (!builtin && !CUSTOM_FIELD_ID.test(id)) return { ok: false, error: 'field-bad-id' }
          if (ids.has(id)) continue
          const label = String(entry?.label ?? '').trim().slice(0, MAX_FIELD_LABEL)
          if (label === '') return { ok: false, error: 'field-label-required' }
          if (labels.has(label)) return { ok: false, error: 'field-label-exists' }
          ids.add(id)
          labels.add(label)
          list.push({ id, label, kind: builtin ? 'builtin' : 'custom' })
          if (list.length > MAX_FIELDS) return { ok: false, error: 'field-limit' }
        }
        // Built-ins may be removed too: the save path only requires what the
        // form still shows, so there is no dead end either way.
        const settings = readSettings()
        settings.fields = list
        // A ticked field that no longer exists must not stay in the grade config.
        settings.grade = normalizeGrade(settings.grade, list.map((field) => field.id))
        writeSettings(settings)
        return { ok: true, fields: settings.fields, grade: settings.grade }
      }

      case 'grade.pricing.save': {
        const settings = readSettings()
        settings.grade = normalizeGrade(
          {
            ...settings.grade,
            pricing: { inputPerM: body.inputPerM, outputPerM: body.outputPerM },
          },
          settings.fields.map((field) => field.id),
        )
        writeSettings(settings)
        return { ok: true, pricing: settings.grade.pricing }
      }

      case 'topic.add': {
        const name = String(body.name ?? '').trim().slice(0, 20)
        if (name.length === 0) return { ok: false, error: 'topic-required' }
        const settings = readSettings()
        if (settings.topics.includes(name)) return { ok: false, error: 'topic-exists' }
        if (settings.topics.length >= 24) return { ok: false, error: 'topic-limit' }
        settings.topics = [...settings.topics, name]
        writeSettings(settings)
        return { ok: true, topics: settings.topics }
      }

      case 'topic.remove': {
        const name = String(body.name ?? '').trim()
        const settings = readSettings()
        const next = settings.topics.filter((topic) => topic !== name)
        if (next.length === 0) return { ok: false, error: 'topic-last' }
        settings.topics = next
        writeSettings(settings)
        return { ok: true, topics: next }
      }

      case 'material.tag': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        const paper = body.paper === 'shenlun' ? 'shenlun' : body.paper === 'xingce' ? 'xingce' : ''
        append({ type: 'material.tag', payload: { materialId: material.id, paper } })
        return { ok: true, paper }
      }

      case 'essay.save': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        const points = String(body.points ?? '').trim()
        if (points.length < 20) return { ok: false, error: 'points-required' }
        append({
          type: 'essay.save',
          payload: { materialId: material.id, points: points.slice(0, 4000), selfScore: String(body.selfScore ?? '').slice(0, 8) },
        })
        return { ok: true }
      }

      case 'essay.score': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        const grade = readSettings().grade
        // Paid scoring stays OFF until a model is chosen AND the user clicks it.
        if (grade.provider === '' || grade.model === '') return { ok: false, error: 'model-not-configured' }
        const essay = material.essay
        if (essay === null || String(essay.points ?? '').trim().length < 20) {
          return { ok: false, error: 'points-required' }
        }
        const prompt = [
          '你是国考申论阅卷员。给下面这段作答要点打分（0–100），指出一个最该补的要点。',
          '只输出一个 JSON 对象，不要代码块：{"score": 0到100的整数, "comment": "一句话评语（≤60字）", "advice": "一条具体建议（≤60字）"}',
          '',
          `题目/材料：${material.title || material.name}`,
          `作答要点：${essay.points}`,
        ].join('\n')
        const result = await completeText({ provider: grade.provider, model: grade.model, prompt })
        if (result.ok !== true) return { ok: false, error: result.error }
        const parsed = parseScoreJson(result.text)
        if (parsed === null) return { ok: false, error: 'model-bad-response' }
        append({
          type: 'essay.score',
          payload: {
            materialId: material.id,
            score: parsed.score,
            comment: [parsed.comment, parsed.advice].filter((line) => line !== '').join(' ').slice(0, 2000),
          },
        })
        return { ok: true, score: parsed.score, comment: parsed.comment, advice: parsed.advice }
      }

      case 'source.pull': {
        const source = readSources().find((item) => item.id === body.sourceId)
        if (source === undefined) return { ok: false, error: 'source-missing' }
        if (source.kind === 'rmrb') return pullRrmb({ limit: source.limit ?? 1 })
        if (!/^https?:\/\//i.test(source.url ?? '')) return { ok: false, error: 'bad-url' }
        return pullFromUrl(source)
      }

      case 'source.add': {
        const url = String(body.url ?? '').trim()
        if (!/^https?:\/\/[^\s]+$/i.test(url)) return { ok: false, error: 'bad-url' }
        const label = String(body.label ?? '').trim().slice(0, 40) || url.replace(/^https?:\/\//i, '').slice(0, 40)
        const list = readSources()
        if (list.some((item) => item.url === url)) return { ok: false, error: 'source-exists' }
        const created = {
          id: `src_${randomUUID().slice(0, 6)}`,
          label,
          kind: 'url',
          url,
          limit: clampLimit(body.limit, 8),
          limitSet: true,
        }
        list.push(created)
        writeSources(list)
        return { ok: true, source: created }
      }

      case 'source.update': {
        const list = readSources()
        const item = list.find((entry) => entry.id === body.sourceId)
        if (item === undefined) return { ok: false, error: 'source-missing' }
        const label = String(body.label ?? '').trim().slice(0, 40)
        const url = String(body.url ?? '').trim()
        if (url !== '' && !/^https?:\/\/[^\s]+$/i.test(url)) return { ok: false, error: 'bad-url' }
        if (label !== '') item.label = label
        if (url !== '') item.url = url
        if (body.limit !== undefined && body.limit !== null) {
          item.limit = clampLimit(body.limit, sourceLimit(item))
          item.limitSet = true
        }
        writeSources(list)
        return { ok: true }
      }

      case 'source.remove': {
        writeSources(readSources().filter((item) => item.id !== body.sourceId))
        return { ok: true }
      }

      case 'question.tag': {
        const question = state.questions.find((item) => item.id === body.questionId)
        if (question === undefined) return { ok: false, error: 'question-not-found' }
        append({ type: 'question.tag', payload: { questionId: question.id, lecture: String(body.lecture ?? '') } })
        return { ok: true }
      }

      case 'lecture.open': {
        const entry = planOf(state).find((item) => item.date === key)
        const lecture =
          entry === undefined || entry.title === undefined
            ? null
            : LECTURES.find((item) => item.module === entry.module && item.no === entry.no)
        if (lecture === null) return { ok: false, error: 'no-lecture' }
        const title = `${lecture.module} · 第 ${lecture.no} 讲 ${lecture.title}`
        if (!state.cards.some((card) => card.title === title)) {
          append({
            type: 'card.add',
            payload: {
              cardId: randomUUID(),
              title,
              keywords: lectureKeywords(lecture),
              points: [lecture.goal, ...(lecture.keys ?? []).map((key, index) => `${index + 1}. ${key}`)].join('\n'),
            },
          })
        }
        if (!(state.completed.get(key) ?? []).includes(ids.review)) {
          append({ type: 'task.complete', payload: { taskId: ids.review, kind: 'lecture', minutes: 5 } })
        }
        return { ok: true }
      }

      case 'material.refresh': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        if (typeof material.sourceUrl !== 'string' || material.sourceUrl === '') {
          return { ok: false, error: 'no-source' }
        }
        let page
        try {
          page = await httpGet(material.sourceUrl)
        } catch {
          return { ok: false, error: 'network' }
        }
        if (page.status !== 200) return { ok: false, error: 'unreachable', status: page.status }
        const parsed = parseArticle(page.text)
        if (parsed.body.length < 200) return { ok: false, error: 'no-text' }
        const text = [parsed.title || material.title || material.name, parsed.byline, `来源：${material.sourceUrl}`, '', parsed.body]
          .filter((line) => line !== '')
          .join('\n')
        const dir = join(materialsDir, material.id)
        writeFileSync(join(dir, 'text.md'), text, 'utf8')
        try {
          const metaPath = join(dir, 'meta.json')
          const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
          meta.chars = text.length
          writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
        } catch {
          /* meta is a cache; the event below is the truth */
        }
        append({ type: 'material.refresh', payload: { materialId: material.id, chars: text.length } })
        return { ok: true, chars: text.length }
      }

      case 'material.remove': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        if (body.purge === true) {
          try {
            rmSync(join(materialsDir, material.id), { recursive: true, force: true })
          } catch {
            /* the event below still removes it from the library */
          }
        }
        append({ type: 'material.remove', payload: { materialId: material.id, purge: body.purge === true } })
        return { ok: true }
      }

      case 'exam.split': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        const found = readMaterial(material.id)
        if (found === null) return { ok: false, error: 'material-missing' }
        if (found.text.trim().length < 200) return { ok: false, error: 'no-text-layer' }
        const parsed = splitQuestions(found.text)
        if (parsed.length === 0) return { ok: false, error: 'no-questions' }
        const seen = new Set(state.questions.map((question) => question.stem.slice(0, 40)))
        const fresh = parsed.filter((question) => !seen.has(question.stem.slice(0, 40)))
        if (fresh.length === 0) return { ok: false, error: 'already-split', total: parsed.length }
        const source = questionSourceFields(material, {})
        append({
          type: 'question.import',
          payload: {
            materialId: material.id,
            sourceType: source.type,
            sourceYear: source.year,
            sourceLabel: source.label,
            sourceDate: source.date,
            questions: fresh.slice(0, 200).map((question) => ({
              questionId: randomUUID(),
              module: question.module,
              no: question.no,
              stem: question.stem,
              options: question.options,
              lecture: lectureTag(question),
            })),
          },
        })
        const splitYear = (/(19|20)\d{2}/.exec(material.name) ?? [])[0] ?? ''
        const answerSheet = state.materials.find(
          (item) =>
            item.id !== material.id &&
            splitYear !== '' &&
            item.name.includes(splitYear) &&
            item.name.includes('答案'),
        )
        const answers = answerSheet === undefined ? null : await act({ type: 'answer.attach', materialId: answerSheet.id })
        return { ok: true, added: fresh.length, total: parsed.length, answers }
      }

      case 'answer.attach': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        const found = readMaterial(material.id)
        if (found === null || found.text.trim().length < 100) return { ok: false, error: 'no-text-layer' }
        const year = (/(19|20)\d{2}/.exec(material.name) ?? [])[0] ?? ''
        if (year === '') return { ok: false, error: 'no-year' }
        const parsed = parseAnswers(found.text)
        const numbers = Object.keys(parsed)
        if (numbers.length === 0) return { ok: false, error: 'no-answers' }
        const map = {}
        let matched = 0
        for (const question of state.questions) {
          if (question.no === 0) continue
          const paper = state.materials.find((item) => item.id === question.materialId)
          if (paper === undefined || !paper.name.includes(year)) continue
          const letter = parsed[String(question.no)]
          if (letter === undefined) continue
          map[question.id] = letter
          matched += 1
        }
        if (matched === 0) return { ok: false, error: 'no-match', year, answers: numbers.length }
        append({ type: 'answer.keys', payload: { materialId: material.id, year, map } })
        return { ok: true, matched, answers: numbers.length, year }
      }

      case 'mock.start':
        return startMock(state, body)

      case 'mock.answer':
        return answerMock(state, body)

      case 'mock.submit':
        return submitMock(state, body)

      case 'mock.mark':
        return markMock(state, body)

      case 'plan.rebalance': {
        // Re-cutting today replaces today's decision instead of stacking on it.
        const proposal = rebalanceOf(withoutTodayRebalance(state, key), key)
        if (proposal.decisions.length === 0) {
          return { ok: true, changed: false, decisions: [], summary: '' }
        }
        append({ type: 'plan.rebalance', payload: proposal })
        return { ok: true, changed: true, ...proposal }
      }

      case 'practice.plan': {
        if (state.plans.get(key) !== undefined) return { ok: true }
        const plan = planFor(state, key)
        if (plan === null) return { ok: false, error: 'bank-empty' }
        return { ok: true }
      }

      case 'practice.reset': {
        const plan = planFor(state, key, true)
        if (plan === null) return { ok: false, error: 'bank-empty' }
        return { ok: true }
      }

      case 'practice.answer': {
        const question = state.questions.find((item) => item.id === body.questionId)
        if (question === undefined) return { ok: false, error: 'question-not-found' }
        const mode = body.mode === 'untimed' ? 'untimed' : 'timed'
        const chosen = typeof body.chosen === 'string' ? body.chosen.trim().toUpperCase() : ''
        // With an answer key the server decides; without one, self-report stands.
        const judged = typeof question.key === 'string' && question.key !== ''
        const correct = judged && chosen !== '' ? chosen === question.key : body.correct === true
        const timedOut = body.timedOut === true
        const seconds = Math.max(0, Math.min(3600, Math.round(Number(body.seconds) || 0)))
        append({
          type: 'practice.item',
          payload: {
            questionId: question.id,
            chosen,
            correct: correct && !timedOut,
            seconds,
            timedOut,
            mode,
          },
        })

        if (mode === 'timed') {
          const plan = planFor(state, key)
          if (plan !== null) {
            const answered = new Set(
              [...fold(readEvents()).answers.keys()]
                .filter((entry) => entry.startsWith(`${key}|`) && entry.endsWith('|timed'))
                .map((entry) => entry.split('|')[1]),
            )
            const remaining = plan.questionIds.filter((id) => !answered.has(id))
            if (remaining.length === 0 && !(state.completed.get(key) ?? []).includes(ids.practice)) {
              append({ type: 'task.complete', payload: { taskId: ids.practice, kind: 'practice', minutes: 6 } })
            }
          }
        }
        return { ok: true, judged, correct: correct && !timedOut, key: judged ? question.key : undefined }
      }

      case 'task.complete': {
        const taskId = String(body.taskId ?? '')
        if (taskId !== ids.output) return { ok: false, error: 'task-not-completable' }
        const record = state.answers.get(`${key}|output`)
        if (record?.passed !== true) return { ok: false, error: 'output-not-passed' }
        append({ type: 'task.complete', payload: { taskId, kind: 'output', minutes: 5 } })
        return { ok: true }
      }

      case 'review.submit': {
        const card = state.cards.find((item) => item.id === body.cardId)
        if (card === undefined) return { ok: false, error: 'card-not-found' }
        const dueToday = card.dueDate !== null && card.dueDate <= key
        // 未到期的卡只能"看看"，作答不能推进档位——否则每天点一遍就把间隔刷上去了。
        if (!dueToday && body.mode !== 'closed') return { ok: false, error: 'not-due' }
        const result = check(card.keywords, body.text)
        const mode = body.mode === 'retry' ? 'retry' : 'closed'
        append({
          type: 'review.attempt',
          payload: {
            cardId: card.id,
            stage: card.stage,
            mode,
            result: result.passed ? 'pass' : 'fail',
            hits: result.hits,
            total: result.total,
          },
        })
        // Where the card goes next, so the result screen can say it out loud.
        const next =
          mode !== 'retry' || !dueToday
            ? null
            : result.passed
              ? card.stage + 1 >= STEPS.length
                ? { stage: card.stage + 1, dueDate: '', done: true }
                : { stage: card.stage + 1, dueDate: shift(key, STEPS[card.stage + 1]), done: false }
              : { stage: 0, dueDate: shift(key, STEPS[0]), done: false }
        if (mode === 'retry' && result.passed) {
          const remaining = dueCards(fold(readEvents()), key).filter((item) => item.id !== card.id)
          if (remaining.length === 0) {
            append({ type: 'task.complete', payload: { taskId: ids.review, kind: 'review', minutes: 8 } })
          }
        }
        return { ok: true, check: result, next }
      }

      case 'output.submit': {
        const newest = newestCard(state)
        // Without a card there is no subject to explain: say so instead of
        // passing an empty check.
        if (newest === undefined) return { ok: false, error: 'no-unit' }
        // 关键词 can be removed in 拆解设置: the check then rests on length and
        // structure markers alone instead of blocking the whole card.
        const keywords = newest.keywords ?? []
        const level = typeof body.level === 'string' && LEVELS[body.level] !== undefined ? body.level : 'L1'
        const spec = LEVELS[level]
        const text = typeof body.text === 'string' ? body.text.trim() : ''
        const result = check(keywords, text)
        const presentMarkers = spec.markers.filter((marker) => text.includes(marker))
        const need = level === 'L3' ? 2 : level === 'L2' ? 1 : 0
        const markerOk = presentMarkers.length >= need
        const passed = result.passed && result.chars >= spec.chars && markerOk
        append({
          type: 'output.submit',
          payload: {
            title: newest?.title ?? '',
            text: text.slice(0, 8000),
            hits: result.hits,
            total: result.total,
            passed,
            level,
          },
        })
        if (passed) {
          append({ type: 'task.complete', payload: { taskId: ids.output, kind: 'output', minutes: 5 } })
        }
        return {
          ok: true,
          check: {
            ...result,
            passed,
            level,
            minChars: spec.chars,
            missingMarkers: spec.markers.filter((marker) => !text.includes(marker)),
            markerOk,
          },
        }
      }

      case 'article.save': {
        const material = state.materials.find((item) => item.id === body.materialId)
        if (material === undefined) return { ok: false, error: 'material-not-found' }
        // 拆解已改成真题五类：旧的摘要/关键词/复述不再是必填，有值就照常保存。
        const keywords = keywordList(body.keywords)
        const summary = String(body.summary ?? '').trim()
        const why = String(body.why ?? '').trim()
        const quotes = (Array.isArray(body.quotes) ? body.quotes : [])
          .map((quote) => String(quote).trim())
          .filter((quote) => quote !== '')
          .slice(0, 5)
        const title = String(body.title ?? '').trim().slice(0, 120) || material.name
        const recall = String(body.recall ?? '')
        const result = check(keywords, recall)
        const recallPassed = result.passed && recall.trim().length >= MIN_OUTPUT_CHARS
        // Custom field values come back as { cf_xxx: text }; unknown ids are
        // kept too, so removing a field from the form never deletes its history.
        const custom = {}
        const rawCustom =
          body.custom !== null && typeof body.custom === 'object' && !Array.isArray(body.custom) ? body.custom : {}
        for (const [id, value] of Object.entries(rawCustom)) {
          if (!CUSTOM_FIELD_ID.test(id)) continue
          const text = String(value ?? '').trim()
          if (text !== '') custom[id] = text.slice(0, 2000)
        }
        const rawExam =
          body.examAnswers !== null && typeof body.examAnswers === 'object' && !Array.isArray(body.examAnswers)
            ? body.examAnswers
            : {}
        const examAnswers = Object.fromEntries(
          EXAM_KINDS.map((spec) => [spec.kind, String(rawExam[spec.kind] ?? '').trim().slice(0, 6000)]),
        )
        append({
          type: 'article.save',
          payload: {
            materialId: material.id,
            title,
            source: String(body.source ?? '').slice(0, 200),
            topic: readSettings().topics.includes(String(body.topic ?? '')) ? String(body.topic) : '',
            frameworkId: typeof body.frameworkId === 'string' ? body.frameworkId : null,
            keywords,
            summary: summary.slice(0, 600),
            why: why.slice(0, 600),
            quotes,
            thesis: String(body.thesis ?? '').slice(0, 600),
            points: String(body.points ?? '').slice(0, 1200),
            evidence: String(body.evidence ?? '').slice(0, 300),
            methods: String(body.methods ?? '').slice(0, 300),
            opening: String(body.opening ?? '').slice(0, 600),
            closing: String(body.closing ?? '').slice(0, 600),
            recall: recall.slice(0, 4000),
            recallPassed,
            custom,
            examAnswers,
            reading: String(body.reading ?? '').slice(0, 4000),
          },
        })
        // Saving always queues the article; a weak recall only costs the daily
        // tick, never the save. The title check keeps repeated saves from
        // stacking identical cards in the review queue.
        const cardTitle = `素材：${title}`
        const queued = !state.cards.some((card) => card.title === cardTitle)
        if (queued) {
          // 摘要/为什么 may have been removed from the form; the review card still
          // needs a body, so fall back to the first filled custom field, then title.
          const points =
            [summary, why].filter((line) => line !== '').join('\n') ||
            Object.values(custom).find((value) => value !== '') ||
            title
          append({
            type: 'card.add',
            payload: {
              cardId: randomUUID(),
              title: cardTitle,
              keywords,
              points: points.slice(0, 2000),
            },
          })
        }
        if (recallPassed && !(state.completed.get(key) ?? []).includes(ids.article)) {
          append({ type: 'task.complete', payload: { taskId: ids.article, kind: 'article', minutes: 10 } })
        }
        return {
          ok: true,
          check: {
            ...result,
            passed: recallPassed,
            minChars: MIN_OUTPUT_CHARS,
            missingKeywords: result.misses,
            queued,
          },
        }
      }

      case 'pull.rmrb':
        return pullRrmb(body)

      case 'pull.exam':
        return pullExam(body)

      case 'export.run': {
        const events = readEvents()
        const state = fold(events)
        const materials = state.materials.map((material) => {
          const read = readMaterial(material.id)
          return { meta: material, text: read === null ? '' : read.text }
        })
        const payload = { v: 1, at: nowLocal(), dataRoot: root, events, materials }
        const dir = join(root, 'exports')
        mkdirSync(dir, { recursive: true })
        const name = `focus-loop-${nowLocal().slice(0, 16).replace(/[-:T]/g, '')}.json`
        const path = join(dir, name)
        const body = JSON.stringify(payload, null, 2)
        writeFileSync(path, body, 'utf8')
        return { ok: true, path, events: events.length, materials: materials.length, bytes: Buffer.byteLength(body) }
      }

      case 'verify.run': {
        const events = readEvents()
        const state = fold(events)
        const actual = {
          eventCount: events.length,
          cards: state.cards.length,
          questions: state.questions.length,
          materials: state.materials.length,
          xp: state.xp,
        }
        let snapshot = null
        try {
          snapshot = JSON.parse(readFileSync(join(stateDir, 'snapshot.json'), 'utf8'))
        } catch {
          snapshot = null
        }
        const diffs = []
        if (snapshot !== null) {
          for (const field of ['eventCount', 'cards', 'questions', 'xp']) {
            if (snapshot[field] !== undefined && snapshot[field] !== actual[field]) {
              diffs.push({ field, snapshot: snapshot[field], actual: actual[field] })
            }
          }
        }
        return { ok: diffs.length === 0, actual, snapshot, diffs }
      }

      default:
        return { ok: false, error: 'unknown-action' }
    }
  }

  /* ---------------------------------------------------------------- route */

  const handler = async (req, res, peer) => {
    try {
      if (!sameOrigin(req)) {
        send(res, 403, { ok: false, error: 'forbidden' })
        return
      }
      /* 0.2.x：connection.requestRejection 做访问检查；
         0.3：该函数已移除，由 webServer 的 auth: 'required' 准入，handler 收到已准入的 peer。 */
      if (typeof ctx.connection?.requestRejection === 'function') {
        const rejection = ctx.connection.requestRejection(req)
        if (rejection !== undefined) {
          send(res, rejection, { ok: false, error: rejection === 401 ? 'unauthorized' : 'forbidden' })
          return
        }
      } else if (!peer) {
        send(res, 401, { ok: false, error: 'unauthorized' })
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://focus-loop.local').pathname
      if (!pathname.startsWith(ROUTE)) {
        send(res, 404, { ok: false, error: 'not-found' })
        return
      }

      if (pathname === `${ROUTE}/state` || pathname === `${ROUTE}/state/`) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          send(res, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        send(res, 200, buildState())
        return
      }

      if (pathname === `${ROUTE}/action` || pathname === `${ROUTE}/action/`) {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        if (!isJson(req)) {
          send(res, 415, { ok: false, error: 'unsupported-media-type' })
          return
        }
        const body = await readJson(req)
        const result = await act(body)
        if (result.ok !== true) {
          send(res, 400, result)
          return
        }
        send(res, 200, { ...result, state: buildState() })
        return
      }

      if (pathname === `${ROUTE}/models` || pathname === `${ROUTE}/models/`) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          send(res, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        // The catalog is async and changes without a restart, so it has a route
        // of its own instead of riding on the synchronous state payload.
        const catalog = await modelCatalog()
        send(res, 200, { ...catalog, grade: readSettings().grade })
        return
      }

      if (pathname === `${ROUTE}/exams` || pathname === `${ROUTE}/exams/`) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          send(res, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        const url0 = new URL(req.url ?? '/', 'http://focus-loop.local')
        const dir = url0.searchParams.get('dir') === 'answers' ? ANSWERS_DIR : EXAM_DIR
        const listing = await examListing(dir)
        send(res, listing.ok === true ? 200 : 502, listing)
        return
      }

      if (pathname === `${ROUTE}/upload` || pathname === `${ROUTE}/upload/`) {
        if (req.method !== 'POST') {
          send(res, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        const rawName = req.headers['x-file-name']
        let name = typeof rawName === 'string' ? rawName : ''
        try {
          name = decodeURIComponent(name)
        } catch {
          /* keep the raw header when it is not percent-encoded */
        }
        if (name.trim() === '') {
          send(res, 400, { ok: false, error: 'name-required' })
          return
        }
        const buffer = await readRaw(req)
        const result = saveMaterial(name, buffer, {
          kind: req.headers['x-file-kind'] === 'exam' ? 'exam' : 'article',
        })
        if (result.ok !== true) {
          send(res, 400, { ok: false, error: result.error, kind: result.kind ?? null })
          return
        }
        send(res, 200, { ok: true, meta: result.meta, state: buildState() })
        return
      }

      if (pathname === `${ROUTE}/material` || pathname === `${ROUTE}/material/`) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          send(res, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        const id = new URL(req.url ?? '/', 'http://focus-loop.local').searchParams.get('id') ?? ''
        const found = readMaterial(id)
        if (found === null) {
          send(res, 404, { ok: false, error: 'material-not-found' })
          return
        }
        // The auto explain is derived on read, so materials saved before the
        // rule existed get it without a migration event.
        const explain = found.text.trim() === '' ? null : analyzeText(found.text).explain
        send(res, 200, { ok: true, ...found, explain })
        return
      }

      send(res, 404, { ok: false, error: 'not-found' })
    } catch (error) {
      const status = typeof error?.status === 'number' ? error.status : 500
      const code =
        typeof error?.code === 'string'
          ? error.code
          : status === 413
            ? 'body-too-large'
            : status === 400
              ? 'invalid-json'
              : 'internal'
      if (status >= 500) {
        ctx.logger?.warn?.(`focus-loop: ${error instanceof Error ? error.message : String(error)}`)
      }
      send(res, status, { ok: false, error: code })
    }
  }

  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: ROUTE, handler, auth: 'required' }))
}

/* ------------------------------------------------------------------ utils */

function sameOrigin(req) {
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

function isJson(req) {
  const type = req.headers['content-type']
  return typeof type === 'string' && type.split(';', 1)[0].trim().toLowerCase() === 'application/json'
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        req.destroy()
        reject(Object.assign(new Error('body-too-large'), { status: 413, code: 'body-too-large' }))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.trim() === '') {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(Object.assign(new Error('invalid-json'), { status: 400, code: 'invalid-json' }))
      }
    })
    req.on('error', reject)
  })
}

function readRaw(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_UPLOAD_BYTES) {
        req.destroy()
        reject(Object.assign(new Error('body-too-large'), { status: 413, code: 'body-too-large' }))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function send(res, status, payload) {
  if (res.writableEnded) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}
