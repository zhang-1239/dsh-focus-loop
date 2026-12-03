#!/usr/bin/env node
/**
 * focus-loop 演示数据 —— 只给本地开发和截图用。
 *
 *   node seed.js                        写入 <插件目录>/data（仅源码目录）
 *   node seed.js --dir D:\tmp\focus-loop 写入指定目录
 *   node seed.js --force                先清掉目标目录的 events/ 再写
 *   DSH_FOCUS_LOOP_DATA=... node seed.js
 *
 * 默认永远不会写用户目录 ~/.focus-loop：真实记录在那里，演示数据不该覆盖它。
 * 事件格式与插件运行时完全一致（events/YYYY-MM.jsonl，一行一个事件），所以
 * 写完重启 DSH 就能直接看到，不需要迁移。
 */
import { existsSync, mkdirSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const insideNodeModules = (path) => path.split(/[\\/]+/).includes('node_modules')
const USER_DATA = join(homedir(), '.focus-loop')

const argv = process.argv.slice(2)
const force = argv.includes('--force')
const dirIndex = argv.indexOf('--dir')
let explicit = ''
if (dirIndex >= 0) {
  const value = argv[dirIndex + 1]
  if (value === undefined || value.startsWith('--')) {
    console.error('--dir 后面要跟一个目录')
    process.exit(1)
  }
  explicit = value
}

const fromEnv = typeof process.env.DSH_FOCUS_LOOP_DATA === 'string' ? process.env.DSH_FOCUS_LOOP_DATA.trim() : ''
const target =
  explicit !== ''
    ? resolve(explicit)
    : fromEnv !== ''
      ? resolve(fromEnv)
      : insideNodeModules(HERE)
        ? ''
        : join(HERE, 'data')

if (target === '') {
  console.error('这个脚本只用于插件源码目录；安装后的包请用 --dir 指定一个临时目录。')
  process.exit(1)
}
if (force && resolve(target) === resolve(USER_DATA)) {
  console.error('拒绝清空用户数据目录 ~/.focus-loop；--force 只能用在演示目录上。')
  process.exit(1)
}

const pad = (value) => String(value).padStart(2, '0')
const localIso = (date) => {
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  const local =
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  return `${local}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

/** `at(-3, 19, 40)` = 三天前的 19:40，本地时区。 */
const at = (dayOffset, hour, minute = 0) => {
  const date = new Date()
  date.setDate(date.getDate() + dayOffset)
  date.setHours(hour, minute, 0, 0)
  return localIso(date)
}
const dayKeyOf = (iso) => iso.slice(0, 10)

const cardIds = { basis: randomUUID(), weaken: randomUUID(), mainIdea: randomUUID() }
const questionIds = { locate: randomUUID(), argument: randomUUID(), gist: randomUUID() }

const d = {
  m7: at(-7, 20, 10),
  m6: at(-6, 20, 5),
  m4: at(-4, 21, 30),
  m3: at(-3, 19, 40),
  m2: at(-2, 20, 15),
  m1: at(-1, 21, 0),
  today: at(0, 9, 20),
}

const events = []

/* ---- 复习卡 -------------------------------------------------------------- */
events.push({
  at: d.m7,
  type: 'card.add',
  payload: {
    cardId: cardIds.basis,
    title: '基期量 = 现期量 ÷ (1 + 增长率)',
    keywords: ['基期量', '现期量', '增长率', '除以'],
    points:
      '资料分析里「基期」是参照年，「现期」是现在。求基期量用除法，不是减法；增长率带负号时也要照除。\n' +
      '常见陷阱：题目给的是「增长量」而不是增长率，要先求出增长率再除。',
  },
})
events.push({
  at: d.m6,
  type: 'review.attempt',
  payload: { cardId: cardIds.basis, mode: 'open', result: 'pass', text: '基期量 = 现期量除以一加增长率，负增长也照除。' },
})
events.push({
  at: d.m4,
  type: 'review.attempt',
  payload: { cardId: cardIds.basis, mode: 'open', result: 'pass', text: '已知现期和增长率求基期，用除法。增长量先换算成增长率。' },
})
events.push({
  at: d.m3,
  type: 'card.add',
  payload: {
    cardId: cardIds.weaken,
    title: '削弱论证：先找论点，再断桥',
    keywords: ['论点', '论据', '断桥', '另有他因'],
    points:
      '削弱题的题干一定有论点和论据。三种常用刀法：① 切断论据到论点的桥；② 给出另一个原因（另有他因）；③ 指出样本/数据不成立。\n' +
      '加强题反过来用；「无关项」既不加也不削，是最常见的干扰项。',
  },
})
events.push({
  at: d.m2,
  type: 'card.add',
  payload: {
    cardId: cardIds.mainIdea,
    title: '主旨题：看转折之后，不看开头',
    keywords: ['转折', '但是', '主旨', '对策'],
    points:
      '文段开头常是引子或背景，真正的观点一般在「但是 / 然而 / 其实」之后。\n' +
      '如果尾句是对策句（应该、需要、必须），主旨往往就是它；不要被例子和数字带走。',
  },
})

/* ---- 错题 ---------------------------------------------------------------- */
events.push({
  at: d.m2,
  type: 'question.add',
  payload: {
    questionId: questionIds.locate,
    module: '资料分析',
    skill: '找数定位',
    stem: '2023 年某市规上工业增加值 1200 亿元，同比增长 8.5%。求 2022 年该市规上工业增加值（保留一位小数）。',
    answer: '1200 ÷ 1.085 ≈ 1106.0 亿元',
    frameworkId: null,
  },
})
events.push({
  at: d.m2,
  type: 'question.add',
  payload: {
    questionId: questionIds.argument,
    module: '判断推理',
    skill: '论证方向反',
    stem: '某研究称每天喝咖啡的人平均寿命更长，因此咖啡能延寿。以下哪项最能削弱？',
    answer: '喝咖啡的人整体收入更高、就医条件更好（另有他因）',
    frameworkId: null,
  },
})
events.push({
  at: d.m1,
  type: 'question.add',
  payload: {
    questionId: questionIds.gist,
    module: '言语理解',
    skill: '主旨抓偏',
    stem: '文段先讲短视频让信息传播更快，随后用「但是」指出碎片化阅读削弱了系统思考，最后说需要主动安排整块时间。主旨是？',
    answer: '碎片化阅读有代价，需要主动安排系统阅读的时间',
    frameworkId: null,
  },
})

/* ---- 练习与打卡 ---------------------------------------------------------- */
events.push({
  at: d.m1,
  type: 'practice.item',
  payload: { questionId: questionIds.locate, mode: 'timed', chosen: 'A', correct: false, seconds: 95 },
})
events.push({
  at: d.m1,
  type: 'practice.item',
  payload: { questionId: questionIds.argument, mode: 'timed', chosen: 'C', correct: true, seconds: 48 },
})
events.push({
  at: d.today,
  type: 'practice.item',
  payload: { questionId: questionIds.locate, mode: 'timed', chosen: 'B', correct: true, seconds: 71 },
})
events.push({
  at: d.today,
  type: 'practice.item',
  payload: { questionId: questionIds.gist, mode: 'timed', chosen: 'D', correct: true, seconds: 39 },
})
events.push({
  at: d.today,
  type: 'practice.item',
  payload: { questionId: questionIds.argument, mode: 'untimed', chosen: 'C', correct: true, seconds: 0 },
})

for (const key of [d.m3, d.m2, d.m1, d.today]) {
  events.push({
    at: key,
    type: 'task.complete',
    payload: { taskId: `t_${dayKeyOf(key)}_review`, kind: 'review', minutes: 8 },
  })
}
events.push({
  at: d.today,
  type: 'task.complete',
  payload: { taskId: `t_${dayKeyOf(d.today)}_practice`, kind: 'practice', minutes: 6 },
})

/* ---- 写盘 ---------------------------------------------------------------- */
const eventsDir = join(target, 'events')
if (force && existsSync(eventsDir)) rmSync(eventsDir, { recursive: true, force: true })
mkdirSync(eventsDir, { recursive: true })

const byMonth = new Map()
for (const event of events) {
  const month = event.at.slice(0, 7)
  if (!byMonth.has(month)) byMonth.set(month, [])
  byMonth.get(month).push(event)
}
for (const [month, list] of byMonth) {
  const file = join(eventsDir, `${month}.jsonl`)
  if (!force && existsSync(file)) {
    appendFileSync(file, list.map((event) => `${JSON.stringify(event)}\n`).join(''), 'utf8')
  } else {
    writeFileSync(file, list.map((event) => `${JSON.stringify(event)}\n`).join(''), 'utf8')
  }
}

console.log(`focus-loop 演示数据：${events.length} 条事件 → ${eventsDir}`)
console.log('重启 DSH 后打开侧边栏 focus-loop 即可看到；不要把它指向真实数据目录。')
