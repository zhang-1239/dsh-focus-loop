/**
 * Browser half of the focus-loop bundle.
 *
 * Registers the sidebar entry (`sidebar.panellist`) and the page it opens
 * (`main`), then renders 今日 / 错题 / 数据 from the Host route
 * `/focus-loop/state`. Every number on screen comes from `events/*.jsonl`
 * through the Host, never from a browser-side counter.
 */
window.__ModuleLoader__.load({
  id: '@zhangxij/dsh-focus-loop',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'focus-loop'
    const PANEL_ID = 'focus-loop'
    const API = '/focus-loop'
    const BUILD = 'v0.40.2'
    // How many material rows render before 「加载更多」.
    const PAGE_SIZE = 60
    // 申论真题的五种作答要求；题干由 AI 按文章生成，分值和字数固定。
    const EXAM_KINDS = [
      { kind: 'summary', label: 'exam.kindSummary', score: 10, chars: '250' },
      { kind: 'view', label: 'exam.kindView', score: 15, chars: '350' },
      { kind: 'comment', label: 'exam.kindComment', score: 20, chars: '450' },
      { kind: 'advice', label: 'exam.kindAdvice', score: 20, chars: '400' },
      { kind: 'essay', label: 'exam.kindEssay', score: 35, chars: '1000–1200' },
    ]

    /** Sum of the five estimated scores (max 100). */
    const examTotalOf = (material) =>
      EXAM_KINDS.reduce((sum, spec) => sum + (material?.examGrade?.items?.[spec.kind]?.score ?? 0), 0)

    /** Next action for an article row, from the exam workflow instead of old fields. */
    const examSuggestionOf = (material, t) => {
      if (material.exam === null || material.exam === undefined) return t('mat.examPending')
      const answered = EXAM_KINDS.some((spec) => String(material.examAnswers?.[spec.kind] ?? '').trim() !== '')
      if (!answered) return t('mat.examAnswer')
      if (material.examGrade === null || material.examGrade === undefined) return t('mat.examGrade')
      return t('mat.examGraded', { n: examTotalOf(material) })
    }

    /**
     * Article text → paragraphs. Body paragraphs get the 2-character first-line
     * indent Chinese typesetting expects; the title, byline and source line do not.
     */
    const articleLinesOf = (text) => {
      if (text === '') return null
      return text.split('\n').map((line, index) => {
        const trimmed = line.trim()
        if (trimmed === '') return null
        const noIndent = index === 0 || /^来源[:：]/.test(trimmed) || /^#/.test(trimmed) || /^>/.test(trimmed)
        const plain = trimmed.replace(/^#\s*/, '').replace(/^>\s*/, '')
        return h(
          'p',
          {
            key: `line-${index}`,
            style: { margin: '0 0 0.35em', textIndent: noIndent ? 0 : '2em', whiteSpace: 'pre-wrap' },
          },
          plain,
        )
      })
    }
    // Fallback for the grade panel when an older host sends no field list.
    const GRADE_FIELD_IDS = ['summary', 'why', 'keywords', 'quotes', 'thesis', 'points', 'evidence', 'methods', 'opening', 'closing', 'recall']
    // The reading pane offers 宋体 (申论), 仿宋 (行测) and 黑体.
    const FONT_STACKS = {
      serif: "'Songti SC', 'SimSun', 'Noto Serif CJK SC', 'Source Han Serif SC', Georgia, serif",
      fangsong: "'FangSong', 'FangSong_GB2312', 'STFangsong', '仿宋', 'Songti SC', serif",
      sans: "'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', -apple-system, 'Segoe UI', sans-serif",
    }
    // 申论试卷正文是宋体五号（10.5pt）；行测试卷正文一般是仿宋小四（12pt）。
    const FONT_SIZES = {
      wu: '10.5pt',
      xiaosi: '12pt',
      si: '14pt',
      xiaosan: '15pt',
      san: '16pt',
    }
    // 阅卷人/专家讲评/我的理解核对的正文大小。
    const FEEDBACK_SIZES = {
      small: '11px',
      medium: '13px',
      large: '15px',
      xlarge: '17px',
    }
    // Survives tab switches inside one page session; the host stores the preference.
    let lastTab = 'today'
    let lastFont = 'serif'
    let lastSize = 'wu'
    let lastFeedbackSize = 'medium'
    // The 闭卷 draft for the card currently open, so collapsing the section does
    // not throw away what was typed.
    let reviewDraft = { cardId: '', text: '' }
    // The last row the user picked stays highlighted; `lastEditing` only says
    // whether its editor was open, so collapsing keeps the highlight.
    let lastOpenId = null
    let lastEditing = false

    const DICTIONARIES = {
      zh: {
        panel: 'focus-loop',
        'page.title': 'focus-loop',
        'page.subtitle': '今天做完 {n} 件就算打卡；碎片时间做一件也算。',
        tabToday: '今日',
        tabPlan: '计划',
        'plan.subPlan': '总任务',
        'plan.intro2': '总任务是有限的：10 年国考真题（行测 + 申论 20 套）、每天 1 篇素材；从 {start} 到 {end} 共 {days} 天。先把账算平，再按月拆，最后拆到每天。',
        'plan.method': '四、怎么记（方法）',
        'plan.curve.title': '① 遗忘曲线：忘了再背，等于从头背',
        'plan.curve.data': '艾宾浩斯的经典数据（大致量级）：学完 20 分钟记得 58%，1 小时 44%，1 天剩 33%，2 天 28%，6 天 25%，31 天 21%。也就是说，隔一天再背，你已经丢掉三分之二。',
        'plan.curve.why': '所以只做两件事：在忘掉之前（第 1 / 2 / 4 / 7 / 15 天）把它拽回来；每次拽回来都要「默写/复述」，不是重读——重读只会让你误以为记得。本插件的复习卡就是按这五个节点排的。',
        'plan.recite.title': '② 背诵四步：读 → 背 → 默 → 改（王江涛那套路子）',
        'plan.recite.how': '新东方王江涛老师讲作文和词汇时的做法，本质就是「输出倒逼输入」：早上读三遍、划出结构；晚上合上书默写一遍；第二天先默写再对答案，只改错的；第 4 天、第 7 天各回滚一次，每次都先默写再看原文。',
        'plan.recite.map': '在插件里怎么落地：素材页的「复述」= 默写（系统按关键词覆盖率判你漏了什么）；复习卡 = 回滚节点（闭卷 → 对照 → 关掉重答）；费曼输出 = 讲给别人听，讲不圆的地方就是漏洞。',
        'plan.times.title': '③ 时间不够时：节点不动，只减每天新学的量',
        'plan.times.rows': '长期（本页这版）：每天 1 篇素材 + 每天那几道题；复习 1/2/4/7/15 天；真题按计划里的真题日做。\n加速（90 天）：每天 2 篇素材；15 天档并入复盘日，其余节点不动。\n冲刺（30 天）：每天 1 套真题 + 1 篇素材；只保留 1/2/4/7 天四个节点。\n10 天抢救：每天 1 套真题 + 1 篇素材，当天背、当晚默写、次日回滚、第 4 天再回滚一次。\n节点永远不动：时间紧就少学新的，别把复习往后拖——拖过去的那一天，等于白学。',
        'plan.taskTitle': '一、总任务：先算账',
        'plan.t.days': '天（{start} → {end} 这一整段）',
        'plan.t.lectures': '讲教案（每讲 1 张复习卡）',
        'plan.t.papers': '套真题（10 年 × 行测/申论）· 已入库在分子',
        'plan.t.articles': '篇素材（每天 1 篇）· 已入库在分子',
        'plan.t.questions': '题（行测 {exam} + 申论 {essay}）',
        'plan.t.writes': '篇默写（每周 1 篇）',
        'plan.perDayTitle': '二、拆到每天：一天的模板',
        'plan.perDayMath': '除一下就是每天的量：行测 {exam} 题 ÷ {days} 天 ≈ 每天 {per} 题；素材每天 1 篇；{papers} 套真题按每月 2 套排在前 10 个月。做不完就砍今天新学的量，不要砍复习。',
        'plan.w.weekday': '周一–周五：练习 {questions} 题 + 素材 1 篇 + 到期复习卡（约 30–45 分钟）',
        'plan.w.sat': '周六：整卷 / 错题归因（按计划里的真题日做行测或申论）',
        'plan.w.sun': '周日：复盘日——清逾期复习、错题回炉',
        'plan.todayTitle': '今天（{date}）的 4 件（就是「今日」页那 4 张卡）',
        'plan.monthsTitle': '三、按月拆到 2027-10',
        'plan.current': '当前',
        'plan.m.lectures': '讲义 {n} 天（{modules}）',
        'plan.m.noLecture': '无新讲义（整卷/复盘）',
        'plan.m.exam': '{year} 真题 2 套（行测 + 申论）',
        'plan.m.rest': '真题二刷 / 错题回炉',
        'plan.m.articles': '素材 {n} 篇',
        'plan.m.writes': '默写 {n} 篇',
        'plan.m.done': '已完成 {done}/{n} 天',
        'plan.monthsNote': '月份里的真题按 10 年 × 行测/申论排在前 10 个月，每月 2 套；素材按每天 1 篇计。最后一个月不再进新卷，只二刷错题。',
        'plan.noStudy': '这一页需要宿主 0.39 的数据（`/focus-loop/state` 里的 `study`）；现在拿到的状态里没有这个字段，说明 DSH 还是旧进程（页头是页面版本，宿主没重启）。重启 DSH 后这里会显示总任务、按月、按日三块。',
        'plan.phase.p1.name': '阶段一 · 打底',
        'plan.phase.p2.name': '阶段二 · 强化',
        'plan.phase.p3.name': '阶段三 · 套题',
        'plan.phase.p4.name': '阶段四 · 冲刺收尾',
        'plan.methodNoteLabel': '老师的一句提醒',
        'plan.methodNote': '这张页里最容易被跳过的是「默写」——因为重读舒服、默写难受。但考场上要的是默写，不是重读。每天至少留 10 分钟做一次闭卷输出，比多做 20 道题管用。',
        tabExams: '真题',
        'mat.all': '全部',
        'mat.asExamFixed': '这是真题卷',
        'mat.hintExam': '支持 pdf / docx / txt；导入后先「切成题目」，再用「整卷」做套题。',
        'mat.emptyExams': '还没有真题卷：用上面的「导入真题」或「上传文件」。',
        'mock.start': '整卷',
        'mock.startHint': '一次做完这张卷子，不倒计时切换',
        'mock.needSplit': '先切成题目，才能整卷做',
        'mock.noQuestions': '这套题抽不出可做的题',
        'mock.answered': '已答 {done}/{n}',
        'mock.elapsed': '用时 {time}',
        'mock.hint': '一次做完，不倒计时切换；每选一个答案都会存下来，刷新不丢。交卷后按讲归因。',
        'mock.submit': '交卷',
        'mock.submitting': '交卷中…',
        'mock.reportTitle': '交卷报告',
        'mock.answeredCount': '已判 {n} 题',
        'mock.pending': '{n} 题没有答案键，需你判对错',
        'mock.score': '对 / 已判',
        'mock.wrongCount': '错题',
        'mock.rate': '正确率',
        'mock.byGroup': '按讲归因（没有考点标签的按模块）',
        'mock.groupLine': '错 {wrong} / 共 {total}',
        'mock.rowsTitle': '逐题',
        'mock.no': '题号 {n}',
        'mock.rowYour': '你选 {x}',
        'mock.rowKey': '答案 {x}',
        'mock.rowPending': '待判',
        'mock.noAnswer': '未作答',
        'mock.markRight': '算对',
        'mock.markWrong': '算错',
        'mock.last': '上次模考',
        'mock.showReport': '看报告',
        tabCalendar: '日历',
        'cal.hint': '每天一篇素材；带「真」的格子做一套真题（行测/申论）；点格子看当天安排。',
        'cal.legendFull': '全部完成',
        'cal.legendPart': '部分完成',
        'cal.legendMiss': '已错过',
        'cal.today': '今天',
        'cal.recap': '复盘日 · 清逾期与错题',
        'cal.mock': '套题日 · 整卷限时',
        'cal.paper': '真题日',
        'cal.article': '素材日',
        'cal.unit': '第 {i}/{n} 讲',
        'lec.goal': '今天的目标',
        'lec.keys': '关键点（复述时要覆盖）',
        'lec.signals': '识别信号（题干出现什么）',
        'lec.steps': '动作步骤',
        'lec.traps': '易错点',
        'lec.train': '训练',
        'lec.finish': '学完这一讲，记入复习队列',
        'lec.done': '已记入复习',
        'lec.fail': '记入失败：{why}',
        'art.hint': '抓一篇人民日报评论，填三件套 + 复述；保存后这一件自动打勾。',
        'art.go': '去素材页',
        tabErrors: '错题',
        tabData: '数据',
        loading: '正在读取本机学习记录…',
        retry: '重试',
        minutes: '约 {n} 分钟',
        lv: 'Lv.{n}',
        streak: '连续 {n} 天',
        streakBest: '最长 {n} 天',
        done: '已完成',
        doneCount: '今日 {done}/{total}',
        start: '开始',
        collapse: '收起',
        saving: '保存中…',
        'review.closedLabel': '闭卷：先写下你记得的内容',
        'review.prompt': '要你复述的是上面这一讲。写下 3 个关键点即可（至少覆盖 {n} 个关键词），写不全没关系，先写。',
        'review.closedPlaceholder': '不许看资料，凭记忆写核心内容…',
        'review.submit': '提交闭卷答案',
        'review.revealNote': '下面是这张卡的关键词和要点。看完必须关掉重答一次，第一次只作参考。',
        'review.misses': '没写到的关键词：',
        'review.hits': '命中 {hits}/{total} 个关键词',
        'review.retry': '关掉要点，重答一次',
        'review.retryLabel': '重答（这一次计入准时率）',
        'review.pass': '通过，下一张。',
        'review.fail': '这次没过，卡片回到第 1 档，明天再来。',
        'review.points': '要点',
        'review.stage': '第 {n} 档',
        'review.stageOf': '第 {n}/{total} 档',
        'review.position': '第 {i}/{n} 张',
        'review.ladder': '间隔 {steps} 天',
        'review.notDue': '今天没到期。这张 {date} 再来，现在只看看要点，不用作答。',
        'review.notDueError': '这张今天还没到期：看要点可以，作答不算数。',
        'review.passNext': '✓ 过了。下次 {date} 再来（第 {stage} 档）。',
        'review.passFinal': '✓ 这张 5 档走完，不再排期。',
        'review.failNext': '✗ 这次没过：回到第 1 档，{date} 再来。',
        'new.title': '标题',
        'new.keywords': '关键词（逗号分隔，3–5 个）',
        'new.points': '要点（两三句，明天对照用）',
        'new.save': '存进复习队列',
        'output.label': '费曼输出：用自己的话讲一遍',
        'output.placeholder': '这是什么 / 为什么重要 / 怎么用…',
        'output.submit': '提交检查',
        'output.chars': '{n}/{min} 字',
        'output.pass': '达标，今天这件完成了。',
        'output.fail': '还不达标：{why}',
        'output.whyChars': '字数不够',
        'output.whyKeywords': '关键词没覆盖',
        'output.whyMarkers': '缺结构槽位（如反例 / 边界）',
        'output.needUnit': '先在第 1 件里录一张知识点卡，输出才有对象。',
        'practice.empty': '题库还空着。先去「错题」页录一道，系统只从你录的题里出。',
        'practice.go': '去录错题',
        'practice.generate': '生成今日题组',
        'practice.generating': '生成中…',
        'practice.candidates': '题库现有 {n} 题；生成时按最弱的 1–3 个微技能抽 2–4 题混排。',
        'practice.contextOnly': '另有 {n} 题要连原题图表一起看（切题时没带资料），抽题时不会选它们。',
        'practice.target': '只练这一个微技能',
        'practice.limit': '单题红线 {n} 秒',
        'practice.noLimit': '这个模块不限时',
        'practice.progress': '第 {i}/{n} 题',
        'practice.right': '做对了',
        'practice.wrong': '做错了',
        'practice.submit': '确认答案',
        'practice.confirm': '确认答案',
        'practice.doneCount': '已完成 {done}/{n}',
        'practice.solvedOk': '✓ 答对了',
        'practice.solvedBad': '✗ 答错了',
        'practice.yourPick': '你选了 {x}',
        'practice.correctIs': '正确答案 {x}',
        'practice.explain': '解析',
        'practice.next': '下一题',
        'practice.finish': '看本组结果',
        'practice.blockDoneShort': '本组完成：{n} 题对 {right} 题',
        'practice.reviewBlock': '回看本组',
        'practice.answersOn': '答案册',
        'practice.remain': '剩 {n} 秒',
        'practice.overtime': '超时，按错记',
        'practice.answer': '答案 / 要点',
        'practice.blockDone': '本组完成：{right}/{n} 正确，平均 {avg} 秒。',
        'practice.timedOutNote': '超时跳过也计入错误率，不给自己留"其实我会"的余地。',
        'errors.title': '录一道错题',
        'errors.module': '模块',
        'errors.skill': '归因到哪个微技能',
        'errors.stem': '题干（可留空，用题册编号代替）',
        'errors.answer': '答案 / 正确思路',
        'errors.save': '入库',
        'errors.list': '最近的错题',
        'errors.tabWrong': '错题记录（{n}）',
        'errors.tabAll': '全部题库（{n}）',
        'errors.recorded': '已记入',
        'errors.wrongEmpty': '还没有做错的题；做错的题，以及你手动「录一道错题」的，会出现在这里。',
        'errors.empty': '还没有错题。',
        'errors.counts': '限时 {timed} 次 · 错 {wrong} 次',
        'errors.reviewNow': '现在复盘（不计时）',
        'errors.reviewRight': '这道我会了',
        'errors.reviewWrong': '还是不会',
        'errors.needSkill': '必须选一个微技能，不能笼统写"粗心"。',
        'errors.options': '选项（每行一个，A. 内容；没有就留空）',
        'errors.key': '正确答案（字母，如 A；申论/素材题可留空）',
        'errors.material': '关联素材 / 真题（选了来源自动带出）',
        'errors.noMaterial': '不关联材料',
        'errors.sourceType': '来源类型（不关联材料时填）',
        'errors.sourceYear': '年份（真题）',
        'errors.sourceLabel': '来源（素材，如 本报评论员）',
        'errors.sourceDate': '日期（素材，如 2026-11-16）',
        'errors.sourceAuto': '来源按关联材料自动带出；要手改就先选「不关联材料」。',
        'errors.source': '来源：{text}',
        'errors.noSource': '未标注',
        'errors.sourceArticle': '素材 · {label} · {date}',
        'errors.sourcePaper': '真题 · {type} · {year} 年',
        'errors.sourceUnknown': '来源未知',
        'errors.dateUnknown': '日期未知',
        'errors.yearUnknown': '年份未知',
        'errors.answerKey': '正确答案：{key}',
        'errors.answerText': '答案 / 思路：{text}',
        'errors.noAnswer': '答案还没填，点「编辑」补上。',
        'errors.userAnswer': '我的答案：{text}',
        'errors.aiGrade': '阅卷人批改：{score} / {total} 分',
        'errors.lastWrong': '上次错选：{chosen} · {date} · {mode}',
        'errors.lastWrongNoChoice': '上次做错：{date} · {mode}',
        'errors.modeTimed': '限时',
        'errors.modeUntimed': '不限时',
        'errors.modeMock': '整卷',
        'errors.edit': '编辑',
        'errors.remove': '删除',
        'errors.confirmRemove': '确认删除',
        'errors.openArticle': '打开这篇文章',
        'errors.saveEdit': '保存修改',
        'stats.week': '最近 7 天完成率',
        'stats.ontime': '首次即过（复习质量）',
        'stats.best': '最长连续天数',
        'stats.timed': '限时正确率',
        'stats.untimed': '不限时正确率',
        'stats.delta': '差值（不限时 − 限时）',
        'stats.timeout': '超时率',
        'stats.avg': '平均单题用时',
        'stats.xp': '经验值',
        'stats.path': '数据文件',
        'stats.pathHint': '复制整个 data 文件夹就是完整备份；删掉 state/snapshot.json 会自动重建。',
        'stats.extract': '文档提取（docx / pdf 用的 Python）',
        'stats.extractMissing': '不可用：找不到 Python，docx / pdf 无法提取，txt / md 仍可用',
        'stats.advicePace': '差 ≥ 8 个百分点：明天主攻节奏，别再补知识。',
        'stats.adviceKnowledge': '差 < 8 个百分点：主要不是速度问题，回到错题微技能。',
        'stats.adviceUnknown': '数据还不够，等两组都做过再判断。',
        refresh: '刷新',
        errorLoad: '读取失败',
        errorSave: '这次操作没有成功',
        'error.network': '连不上 Harness 主机',
        'error.module': '先选模块',
        'error.skill': '先选微技能',
        'error.question': '这道题找不到了',
        'error.stem': '题干太长或为空',
        tabMaterials: '素材',
        'mat.upload': '上传文件',
        'mat.hint': '支持 txt / md / docx / pdf；扫描件和图片不支持 OCR，会明确告诉你。',
        'mat.empty': '还没有素材。上传一篇，或直接从人民日报版面页复制正文存成 txt。',
        'mat.chars': '{n} 字',
        'mat.pages': '{n} 页',
        'mat.parsed': '已拆解',
        'mat.unparsed': '未拆解',
        'mat.open': '打开',
        'mat.loading': '正在读取原文…',
        'mat.text': '原文',
        'mat.outline': '拆解',
        'mat.saveOutline': '保存拆解',
        'mat.aiGrade': 'AI 批改',
        'mat.grading': '批改中…',
        'mat.gradeDone': '已提交批改（未配置模型，仅记录）',
        'mat.gradeScore': '批改得分：{n}',
        'mat.truncated': '（原文较长，这里只显示前 6 万字）',
        'mat.title': '标题',
        'mat.source': '来源（媒体 / 日期 / 版次）',
        'mat.keywords': '关键词（逗号分隔，≥2 个；复述检查用）',
        'mat.summary': '一句话摘要（≥10 字）',
        'mat.why': '为什么值得读（≥10 字，落到题型或用法）',
        'mat.quotes': '可套用句式（每行一句，最多 5 句）',
        'mat.structure': '结构拆解',
        'mat.thesis': '中心论点',
        'mat.points': '分论点（每行一个，2–4 条）',
        'mat.evidence': '论据类型（事例 / 数据 / 政策 / 名言…）',
        'mat.methods': '论证方法（举例 / 对比 / 引用 / 因果…）',
        'mat.opening': '可借鉴的开头',
        'mat.closing': '可借鉴的结尾',
        'mat.recall': '合上原文，复述这篇讲了什么（≥60 字，覆盖关键词才算过关）',
        'mat.save': '保存并进复习队列',
        'mat.saved': '已保存，素材卡已排进明天的复习。',
        'mat.needRecall': '复述不到 60 字或关键词没覆盖：这次不算精读完成。',
        'mat.savedQueued': '已保存，已排进明天的复习队列。',
        'mat.savedAlready': '已保存（这篇已在复习队列里）。',
        'mat.recallShort': '复述还差 {n} 字。',
        'mat.recallKeywords': '复述里没出现：{list}。',
        'mat.warnNoText': '这份文件没有提取到文字（可能是扫描件），需要 OCR，当前不支持。',
        'mat.warnNoPython': '找不到 Python，docx/pdf 无法提取文字。txt/md 仍然可用。',
        'mat.warnFailed': '提取失败了：{detail}',
        'mat.unsupported': '不支持这种文件类型（只收 txt / md / docx / pdf）。',
        'mat.duplicate': '这份已经在库里了：{name}',
        'mat.refresh': '重新解析',
        'mat.refreshed': '已重新解析，正文 {n} 字',
        'mat.noSource': '这份没有来源网址，没法重新解析。',
        'mat.picked': '已选 {n} 份',
        'mat.selectedRemove': '移除所选',
        'mat.selectedPurge': '彻底删除（连文件）',        'mat.remove': '移除',
        'mat.removeConfirm': '确认移除',
        'src.manage': '管理来源',
        'src.saveEdit': '保存修改',
        'src.label': '名称（可留空）',
        'src.url': '网址（https://…）',
        'src.save': '保存并抓取',
        'src.saveOnly': '仅保存',
        'src.addNew': '新增来源',
        'src.remove': '删除这个来源',
        'src.badUrl': '网址格式不对，要以 http:// 或 https:// 开头。',
        'src.exists': '这个网址已经在来源里了。',
        'src.limit': '每次抓取几篇（1–50；栏目页会往下接着抓）',
        'src.limitShort': '每次 {n} 篇',
        'mat.pullMore': '再点一次继续往后抓',
        cancel: '取消',
        'mat.needFile': '先选一个文件。',
        'mat.pull': '抓取今日评论',
        'mat.pulling': '抓取中…',
        'mat.pullOk': '已抓取：{title}',
        'mat.pullMany': '已抓取 {n} 篇（同一版，日期都是这一期）',
        'mat.pullAll': '抓取本版全部',
        'mat.pullNone': '今天这一版没有新文章（可能已经抓过）。',
        'mat.pullFail': '抓取失败：{why}',
        'mat.pullFailNetwork': '网络不通或被拦',
        'mat.pullListPage': '这是栏目页，但没找到可跟进的文章链接（页面结构可能改了）。',
        'mat.exam': '导入真题',
        'mat.examLoading': '正在读清单…',
        'mat.examImport': '导入选中的 PDF',
        'mat.examOk': '已导入：{name}',
        'mat.examNote': '真题目录来自 GitHub 上的第三方整理（含网友回忆版），非官方发布；只覆盖行测，申论要自己上传。',
        'mat.from': '来源',
        'mat.topic': '主题',
        'mat.articleStructure': '文章结构（选填）',
        'mat.articleStructurePlaceholder': '总分总 / 三段式 / 并列式…',
        'mat.articleStructureHint': '写这篇的结构：总分总、三段式、并列式……直接输入新的，保存后会进入下次的候选。',
        'mat.examPending': '建议：先生成 5 题',
        'mat.examAnswer': '建议：开始作答',
        'mat.examGrade': '建议：阅卷人批改',
        'mat.examGraded': '阅卷人已批改 · 总分 {n}/100',
        'mat.examGradedShort': '阅卷人 {n}/100',
        'mat.examReady': '已出题',
        'mat.examNotReady': '未出题',
        'mat.closeEditor': '关闭',
        'exam.gradeOne': '阅卷人批改',
        'exam.expertOne': '专家讲评',
        'exam.expertizing': '专家讲评中…',
        'exam.graderTitle': '阅卷人批改',
        'exam.expertTitle': '专家讲评',
        'exam.graderTab': '阅卷人',
        'exam.expertTab': '专家讲评',
        'exam.graderEmpty': '还没有阅卷人估分，点上面的「阅卷人批改」。',
        'exam.expertEmpty': '还没有专家讲评，点上面的「专家讲评」。',
        'exam.collapse': '收起',
        'exam.expand': '展开',
        'exam.expertOverview': '考什么',
        'exam.expertPoints': '采分点',
        'exam.expertApproach': '怎么做',
        'exam.expertSteps': '步骤',
        'exam.expertOutline': '示范提纲',
        'exam.expertDiagnosis': '你的答案问题',
        'exam.expertPractice': '下一步怎么练',
        'exam.generate': '生成 5 题',
        'exam.regenerate': '重新生成 5 题',
        'exam.generating': 'AI 出题中…',
        'exam.hint': 'AI 读这篇文章，按真卷的 5 种作答要求出题；分值与字数固定，题干会引用文章里的具体内容。',
        'exam.notGenerated': '还没生成这道题。',
        'exam.answerPlaceholder': '在这里写你的答案…',
        'exam.modelMissing': '还没配置模型：点上面的「设置」，在批改设置里选一个模型。',
        'exam.noText': '这篇文章没有正文，先重新解析或重新上传。',
        'exam.badResponse': '模型这次没按格式返回，再点一次生成。',
        'exam.failed': '出题失败：{why}',
        'exam.kindSummary': '归纳概括',
        'exam.kindView': '谈谈看法',
        'exam.kindComment': '写短评',
        'exam.kindAdvice': '对策建议',
        'exam.kindEssay': '写文章',
        'reading.title': '我的理解与结构',
        'reading.placeholder': '先写：这篇文章的主旨是什么？结构是总分总、并列还是递进？每一段在做什么？',
        'reading.review': 'AI 看我的理解',
        'reading.reviewing': 'AI 处理中…',
        'reading.processing': 'AI 处理中…',
        'reading.processingHint': '正在看你的理解与结构，通常需要十几秒；请稍等。',
        'reading.required': '先写一点你的理解（至少 20 字），再让 AI 看。',
        'reading.verdict': '结论：{verdict}',
        'reading.hits': '写对的',
        'reading.misses': '漏掉 / 偏差',
        'reading.corrected': '更准确的结构概括',
        'reading.failed': '核对失败：{why}',
        'reading.record': 'AI 批改记录',
        'reading.collapse': '收起',
        'reading.expand': '展开查看',
        'exam.grade': '阅卷人批改 5 题',
        'exam.grading': '阅卷人批改中…',
        'exam.required': '先生成 5 道题，再批改。',
        'exam.answersRequired': '先写至少一道题的答案。',
        'exam.gradeScore': '{score} / {total} 分',
        'exam.gradeHits': '写到',
        'exam.gradeMisses': '漏掉',
        'exam.gradeComment': '评语',
        'exam.gradeFix': '改法：{text}',
        'exam.gradeFixLabel': '改法',
        'exam.gradeOverall': '总评：{text}',
        'exam.gradeOverallLabel': '总评',
        'exam.expertRead': '朗读',
        'exam.expertStop': '停止',
        'exam.readUnsupported': '当前环境不支持朗读。',
        'exam.gradeTotal': '总分 {score} / 100',
        'exam.gradeFailed': '阅卷人批改失败：{why}',
        'exam.expertFailed': '专家讲评失败：{why}',
        'exam.logToErrors': '记到错题',
        'exam.logged': '已记到错题',
        'exam.logHint': '先点「阅卷人批改」，再记到错题',
        'exam.logFailed': '没有匹配到申论微技能，无法记到错题。',
        'grade.style': '阅卷人批改风格',
        'grade.styleStrict': '严格',
        'grade.styleStandard': '标准',
        'grade.styleEncouraging': '鼓励',
        'grade.styleHint': '这里只调「阅卷人批改」的语气和给分宽严；专家讲评走教学角色，不重新打分。',
        'mat.topicAll': '全部',
        'mat.exams': '真题',
        'mat.articles': '素材',
        'mat.essays': '申论',
        'mat.split': '切成题目',
        'mat.splitting': '切题中…',
        'mat.splitOk': '已入库 {n} 题（识别 {total} 题）',
        'mat.splitNoText': '这份没提取到文字（可能是扫描件），切不了。',
        'mat.splitNone': '没识别出题目结构（题号 / A-D 选项）。',
        'mat.splitDone': '这份已经切过了。',
        'mat.splitFail': '切题失败：{why}',
        'mat.asExam': '这是真题试卷',
        'mat.asArticle': '这是素材',
        'mat.selectAll': '全选当前页',
        'mat.showing': '显示 {shown}/{total} 条',
        'mat.loadMore': '加载更多（还有 {n} 条）',
        'mat.topics': '管理主题',
        'mat.topicsHint': '这些是素材可选的「主题」；删除只影响选择列表，已保存的素材主题不变。',
        'mat.topicNew': '新主题名称',
        'mat.topicAdd': '添加',
        'mat.topicRemove': '删除这个主题',
        'mat.topicExists': '这个主题已经有了。',
        'mat.topicLast': '至少要保留一个主题。',
        'mat.answerBook': '导入答案册',
        'mat.matchAnswers': '匹配答案',
        'mat.matched': '已匹配 {n} 题（答案册共 {total} 题）',
        'mat.matchFail': '匹配失败：{why}',
        'mat.matchNone': '没解析出答案（这份可能不是答案册）。',
        'mat.matchNoPaper': '库里有这份答案，但没有同年的试卷。',
        'auto.draft': '自动草稿',
        'essay.points': '你的答案要点（≥20 字，用来复盘）',
        'essay.selfScore': '自评（A/B/C 或分数）',
        'essay.save': '保存要点',
        'essay.saved': '已保存',
        'essay.model': '模型评分（付费）',
        'essay.modelOff': '未启用：先点「批改设置」选一个模型，点击才计费。',
        'essay.scored': '模型给分：{score}',
        'essay.needPoints': '先写要点（≥20 字）再评分。',
        'essay.imageOnly': '这是扫描件，系统不识别图片文字——请把要点手打进来。',
        'mat.bank': '题库 {n} 题',
        'grade.open': '批改设置',
        'grade.title': '模型与批改',
        'grade.fields': '参与批改的字段（只发勾选的）',
        'grade.model': '用哪个模型（阅卷人 / 专家共用）',
        'grade.modelEmpty': '当前 DSH 没有可用的模型（没有挂 provider）。',
        'grade.modelLoading': '正在读取模型清单…',
        'grade.pick': '选择模型…',
        'grade.modelSaved': '已保存（目录里暂时没有）',
        'grade.save': '保存设置',
        'grade.saved': '已保存，下次批改按这个设置走。',
        'grade.cost': '批改会把勾选的字段 + 原文前 4000 字发给你选的模型，按账号用量计费；不点「AI 批改」不会花钱。',
        'grade.notConfigured': '先点「批改设置」选一个模型。',
        'grade.fieldRequired': '至少勾一个字段。',
        'grade.noFields': '勾选的字段都还空着，先写点东西再批改。',
        'grade.score': 'AI {n}',
        'grade.scoreFull': 'AI 批改 {n} 分',
        'grade.fixCount': '{n} 处批注',
        'grade.fixPrefix': 'AI 建议：',
        'grade.good': '好在：',
        'grade.bad': '问题：',
        'grade.fix': '怎么改：',
        'grade.noFixes': '这次模型没给逐字段批注，再点一次「AI 批改」试试',
        'grade.usage': '用量 {input} 入 / {output} 出 tokens',
        'grade.cost': '≈¥{cost}',
        'grade.pricing': '计费单价（元 / 百万 tokens，填 0 只显示 token 数）',
        'grade.priceIn': '输入单价',
        'grade.priceOut': '输出单价',
        'grade.priceSave': '保存单价',
        'grade.priceSaved': '单价已保存',
        'grade.suggestion': '建议：{text}',
        'grade.advice': '建议：{text}',
        'grade.failed': '批改失败：{why}',
        'grade.done': '批改完成：{n} 分',
        'mat.splitCount': '已切 {n} 题',
        'mat.notSplit': '未切题',
        'mat.paper': '题型',
        'mat.search': '搜索标题…',
        'mat.searchNone': '没有标题包含「{q}」的素材。',
        'mat.filterNone': '没有符合当前筛选的素材。',
        'mat.sort': '排序',
        'mat.sortNew': '时间：新→旧',
        'mat.sortOld': '时间：旧→新',
        'mat.font': '字体',
        'mat.textHidden': '原文已隐藏 · 再点「原文」显示',
        'mat.textHintHide': '隐藏左边原文（两列布局不变）',
        'mat.textHintShow': '显示左边原文',
        'mat.displayTitle': '阅读显示',
        'mat.fontSize': '字号',
        'mat.fontSerif': '宋体（申论试卷）',
        'mat.fontFangsong': '仿宋（行测试卷）',
        'mat.fontSans': '黑体（标题 / 强调）',
        'mat.fontSizeWu': '五号 · 10.5pt（申论试卷）',
        'mat.fontSizeXiaosi': '小四 · 12pt（行测试卷）',
        'mat.fontSizeSi': '四号 · 14pt',
        'mat.fontSizeXiaosan': '小三 · 15pt',
        'mat.fontSizeSan': '三号 · 16pt',
        'mat.displayHint': '申论试卷正文：宋体五号（10.5pt）；行测试卷正文：仿宋小四（12pt）。素材页默认按申论设置。',
        'mat.feedbackSize': '拆解字号',
        'mat.feedbackSmall': '小 · 11px',
        'mat.feedbackMedium': '标准 · 13px',
        'mat.feedbackLarge': '大 · 15px',
        'mat.feedbackXlarge': '特大 · 17px',
        'mat.feedbackHint': '阅卷人批改、专家讲评和「我的理解」核对的正文大小。',
        'mat.paperNone': '未标注',
        'mat.xingce': '行测',
        'mat.shenlun': '申论',
        'gf.summary': '摘要',
        'gf.why': '为什么读',
        'gf.keywords': '关键词',
        'gf.quotes': '句式',
        'gf.thesis': '中心论点',
        'gf.points': '分论点',
        'gf.evidence': '论据',
        'gf.methods': '论证方法',
        'gf.opening': '开头',
        'gf.closing': '结尾',
        'gf.recall': '复述',
        'bd.open': '拆解设置',
        'cfg.open': '设置',
        'bd.title': '拆解小类设置',
        'bd.hint': '名称随你改，顺序随你排，内置的也能删。删掉的字段，以前写过内容仍留在记录里（不再显示，加回来也不会读旧值）。',
        'bd.add': '＋ 添加字段（最多 24 个）',
        'bd.newLabel': '新字段名',
        'bd.up': '上移',
        'bd.down': '下移',
        'bd.remove': '删除',
        'bd.builtin': '内置',
        'bd.custom': '自定义',
        'bd.save': '保存拆解设置',
        'bd.saved': '已保存，表单按新顺序显示。',
        'bd.labelRequired': '名称不能为空。',
        'bd.labelExists': '有两个同名字段，改掉一个。',
        'bd.builtinMissing': '内置项不能删，只能改名。',
        'bd.limit': '最多 24 个字段。',
        'bd.fail': '保存失败：{why}',
        'auto.title': '自动讲解（规则版，不花钱）',
        'auto.useFor': '能用在',
        'auto.recite': '值得背',
        'auto.head': '开头',
        'auto.mid': '中段',
        'auto.tail': '结尾',
        'auto.empty': '这篇没抽到明显的对策句，抓论点和句式就好。',
        'plan.title': '计划跟着错题走',
        'plan.hint': '每周日（和每个复盘日）按最近 14 天的做题结果重排：某模块正确率 <70% 多排一天，≥85% 少排一天。只动今天之后的安排，已经过去的日历不改。',
        'plan.none': '还没调整过。数据够一周后，周日会自动重排。',
        'plan.proposal': '现在可以这样调',
        'plan.proposalHint': '点按钮立刻生效；同一天再点是重算，不会叠加。',
        'plan.noProposal': '这两周的数据还看不出哪个模块明显弱或明显强（每个模块至少 6 题才算）。',
        'plan.run': '按这个重排',
        'plan.done': '已重排：',
        'plan.repeat': '加练',
        'plan.repeatMark': '加',
        'tag.you': '你写',
        'tag.draft': '系统草稿',
        'tag.candidate': '系统候选',
        'skill.unknown': '未归因',
        'q.untagged': '考点：未标注（点此改正）',
        'stats.coverage': '考点覆盖（题库按讲统计）',
        'stats.untagged': '未标注 {n} 题',
        'stats.bank': '题库规模',
        tabCards: '卡片',
        'fw.title': '三行框架',
        'fw.hint': '第一次接触一个模块，先写三行；写完这个模块才出题。',
        'fw.module': '模块',
        'fw.manage': '新建 / 编辑框架',
        'fw.signals': '识别信号（出现什么 → 是哪类题）',
        'fw.firstStep': '第一步动作（先算 / 先看什么）',
        'fw.traps': '常见陷阱',
        'fw.save': '保存框架',
        'fw.saved': '已保存，这个模块的练习可以出题了。',
        'fw.incomplete': '三行都要写，不能留空。',
        'fw.list': '已有框架',
        'fw.attached': '关联：错题 {q} · 素材 {m}',
        'fw.empty': '还没有框架。',
        'ct.title': '对比辨析',
        'ct.hint': '总混的两个概念做成差异卡；保存后自动进复习队列，明天要闭卷说清区别。',
        'ct.a': '概念 A',
        'ct.b': '概念 B',
        'ct.same': '相同点（一句话）',
        'ct.diff': '差异（每行一个维度，如：适用条件 | A 用… | B 用…）',
        'ct.mnemonic': '区分口诀（一句话）',
        'ct.save': '生成对比卡',
        'ct.saved': '已生成，已排进明天的复习。',
        'ct.needPair': 'A B 都要填。',
        'ct.needDiff': '至少写差异或口诀。',
        'ct.list': '已有对比卡',
        'ct.empty': '还没有对比卡。',
        'link.framework': '关联框架（可选）',
        'link.none': '不关联',
        'stats.badges': '成就徽章',
        'queue.label': '复习队列',
        'queue.today': '今天到期 {n} 张',
        'queue.next': '下一批 {date}',
        'queue.none': '队列还空着：录一张知识点卡就会排进来。',
        'queue.overdue': '{n} 张逾期未复习（最早 {date}）。今天先清逾期，别先学新的。',
        'practice.reset': '重新抽题',
        'practice.resetting': '重抽中…',
        'practice.resetBlocked': '这组已经做了一半，做完再重抽。',
        'practice.resetHint': '还没开始答题，可以按现在的题库重抽。',
        'stats.trend': '7 天限时正确率',
        'stats.trendEmpty': '还没有限时作答记录',
        'gk.open': '查看',
        'week.title': '本周（周一起）',
        'week.done': '{n}/{total}',
        'week.checkin': '打卡',
        'week.miss': '未打卡',
        'export.run': '导出快照',
        'verify.run': '校验数据',
        'export.done': '已导出 {n} 条事件、{m} 份素材：{path}',
        'export.fail': '导出失败：{why}',
        'verify.ok': '校验通过：{n} 条事件与缓存一致。',
        'verify.bad': '校验不一致：{detail}',
        'verify.noSnap': '没有缓存可对比，已从事件重建。',
        'badge.closed_book_first_pass': '首次闭卷达标',
        'badge.streak_7': '连续 7 天',
        'badge.timed_80': '限时正确率 ≥ 80%',
        'badge.skills_5': '归因覆盖 5 个微技能',
        'badge.recall_10': '素材复述合格 10 条',
        'badge.visits_4': '一周回访 4 次',
        'badge.locked': '未达成',
        'lvl.label': '难度',
        'lvl.hint': 'L1 三句话；L2 六句话且含反例；L3 完整讲解且含边界。检查只看形式。',
      },
      en: {
        panel: 'focus-loop',
        'page.title': 'focus-loop',
        'page.subtitle': 'Finish {n} items to check in; one item still counts.',
        tabToday: 'Today',
        tabPlan: 'Plan',
        'plan.subPlan': 'Plan',
        'plan.intro2': 'The plan is finite: 10 years of national papers (20 aptitude + essay sets) and one article a day, from {start} to {end} ({days} days). Total first, then by month, then by day.',
        'plan.method': '4. How to remember (method)',
        'plan.curve.title': '① Forgetting curve: re-reading after it fades is starting over',
        'plan.curve.data': 'Ebbinghaus, roughly: you keep 58% after 20 minutes, 44% after an hour, 33% after a day, 28% after two, 25% after six, 21% after a month. Wait a day and two thirds are gone.',
        'plan.curve.why': 'So only two moves matter: pull it back before it fades (day 1 / 2 / 4 / 7 / 15), and pull it back by writing or retelling — not by re-reading, which only feels like knowing it. The review cards in this plugin run exactly on those five points.',
        'plan.recite.title': '② Four steps: read → recite → write from memory → fix (Wang Jiangtao style)',
        'plan.recite.how': 'The method Wang Jiangtao teaches at New Oriental for essays and vocabulary is output before input: read three times in the morning and mark the structure; close the book and write it out at night; next morning write first, then check and fix only the misses; roll back again on day 4 and day 7, always writing before reading.',
        'plan.recite.map': 'In the plugin: the article 「复述」 field is the write-from-memory step (keyword coverage shows what you missed); a due review card is a roll-back point (closed book → compare → write again); Feynman output is telling it to someone.',
        'plan.times.title': '③ When time is short: the review points hold, only the new volume shrinks',
        'plan.times.rows': 'Long (this page): 1 article + the day\u2019s questions; reviews on day 1/2/4/7/15; papers on the paper days shown in the plan.\nAccelerated (90 days): 2 articles a day; fold the 15-day point into the catch-up day.\nSprint (30 days): 1 full paper + 1 article a day; keep only 1/2/4/7.\n10-day rescue: 1 paper + 1 article a day, recite it, write it out that night, roll back tomorrow and again on day 4.\nThe points never move: when time is short, learn less new material — do not postpone the review.',
        'plan.taskTitle': '1. The whole job, as arithmetic',
        'plan.t.days': 'days ({start} → {end})',
        'plan.t.lectures': 'lectures (one review card each)',
        'plan.t.papers': 'papers (10 years × aptitude/essay) · in the library',
        'plan.t.articles': 'articles (one a day) · in the library',
        'plan.t.questions': 'questions ({exam} aptitude + {essay} essay)',
        'plan.t.writes': 'written recalls (one a week)',
        'plan.perDayTitle': '2. Down to one day',
        'plan.perDayMath': 'The division: {exam} aptitude questions ÷ {days} days ≈ {per} a day; 1 article a day; {papers} papers, two a month over the first ten months. When a day runs long, cut the new volume — never the review.',
        'plan.w.weekday': 'Mon–Fri: {questions} questions + 1 article + due review cards (≈30–45 min)',
        'plan.w.sat': 'Saturday: full paper / miss attribution (aptitude or essay on the paper days in the plan)',
        'plan.w.sun': 'Sunday: catch-up day — clear overdue reviews and redo misses',
        'plan.todayTitle': 'Today ({date}), the four cards on the 今日 page',
        'plan.monthsTitle': '3. Month by month to October 2027',
        'plan.current': 'now',
        'plan.m.lectures': '{n} lecture days ({modules})',
        'plan.m.noLecture': 'no new lectures (papers / catch-up)',
        'plan.m.exam': '2 papers ({year}: aptitude + essay)',
        'plan.m.rest': 'second pass over papers / misses',
        'plan.m.articles': '{n} articles',
        'plan.m.writes': '{n} written recalls',
        'plan.m.done': '{done}/{n} days done',
        'plan.monthsNote': 'Papers are the 10 years × aptitude/essay, two sets a month over the first ten months; articles are one a day. The last month takes no new papers, only second passes.',
        'plan.noStudy': 'This page needs host 0.39 data (the `study` field in `/focus-loop/state`). The state has no such field, which means DSH is still the old process (the header shows the page version, not the host). Restart DSH and this page will show the totals, the months, and the daily template.',
        'plan.phase.p1.name': 'Phase 1 · Foundations',
        'plan.phase.p2.name': 'Phase 2 · Strengthen',
        'plan.phase.p3.name': 'Phase 3 · Full papers',
        'plan.phase.p4.name': 'Phase 4 · Sprint / wrap-up',
        'plan.methodNoteLabel': 'A note from your teacher',
        'plan.methodNote': 'The step people skip is writing from memory — re-reading is comfortable, recall is not. The exam asks you to recall. Ten closed-book minutes a day beats twenty more questions.',
        tabExams: 'Papers',
        'mat.all': 'All',
        'mat.asExamFixed': 'Real paper',
        'mat.hintExam': 'pdf / docx / txt; split it first, then run it as a timed paper.',
        'mat.emptyExams': 'No papers yet: use 「导入真题」 or upload a file.',
        'mock.start': 'Whole paper',
        'mock.startHint': 'Sit the whole paper once, no per-question clock',
        'mock.needSplit': 'Split it into questions first',
        'mock.noQuestions': 'No answerable questions in this paper',
        'mock.answered': '{done}/{n} answered',
        'mock.elapsed': 'elapsed {time}',
        'mock.hint': 'One sitting, no per-question clock; every pick is saved, so a refresh does not lose it. The report groups misses by lecture.',
        'mock.submit': 'Hand in',
        'mock.submitting': 'Handing in…',
        'mock.reportTitle': 'Hand-in report',
        'mock.answeredCount': '{n} graded',
        'mock.pending': '{n} without an answer key need your call',
        'mock.score': 'right / graded',
        'mock.wrongCount': 'wrong',
        'mock.rate': 'accuracy',
        'mock.byGroup': 'Misses by lecture (module when untagged)',
        'mock.groupLine': '{wrong} wrong of {total}',
        'mock.rowsTitle': 'Question by question',
        'mock.no': 'question {n}',
        'mock.rowYour': 'you picked {x}',
        'mock.rowKey': 'answer {x}',
        'mock.rowPending': 'pending',
        'mock.noAnswer': 'no answer',
        'mock.markRight': 'Mark right',
        'mock.markWrong': 'Mark wrong',
        'mock.last': 'Last paper',
        'mock.showReport': 'See report',
        tabCalendar: 'Calendar',
        'cal.hint': 'One article a day; cells marked 真 are paper days (aptitude or essay). Click a cell for that day.',
        'cal.legendFull': 'all three done',
        'cal.legendPart': 'partly done',
        'cal.legendMiss': 'missed',
        'cal.today': 'today',
        'cal.recap': 'Recap day · clear overdue and errors',
        'cal.mock': 'Mock day · full paper under time',
        'cal.paper': 'Paper day',
        'cal.article': 'Article day',
        'cal.unit': 'unit {i}/{n}',
        'lec.goal': "Today's goal",
        'lec.keys': 'Key points (your recall must cover them)',
        'lec.signals': 'Recognition signal (what the stem shows)',
        'lec.steps': 'Steps',
        'lec.traps': 'Common trap',
        'lec.train': 'Practice',
        'lec.finish': 'Done with this lecture queue it for review',
        'lec.done': 'Queued for review',
        'lec.fail': 'Could not queue it: {why}',
        'art.hint': 'Pull one editorial, fill the three-piece set plus a recall; saving ticks this item off.',
        'art.go': 'Open articles',
        tabErrors: 'Errors',
        tabData: 'Data',
        loading: 'Reading local study records',
        retry: 'Try again',
        minutes: '~{n} min',
        lv: 'Lv.{n}',
        streak: '{n}-day streak',
        streakBest: 'best {n}',
        done: 'Done',
        doneCount: '{done}/{total} today',
        start: 'Start',
        collapse: 'Collapse',
        saving: 'Saving',
        'review.closedLabel': 'Closed book: write what you remember',
        'review.prompt': 'This is the lecture above. Write its three key points (cover at least {n} keywords). Incomplete is fine write first.',
        'review.closedPlaceholder': 'No notes. Write the core points from memory',
        'review.submit': 'Submit closed-book answer',
        'review.revealNote': 'Keywords and points below. You must close them and answer again; the first try is only a reference.',
        'review.misses': 'Missing keywords: ',
        'review.hits': '{hits}/{total} keywords hit',
        'review.retry': 'Close the points, answer again',
        'review.retryLabel': 'Retry (this one counts)',
        'review.pass': 'Passed. Next card.',
        'review.fail': 'Not this time back to stage 1, tomorrow.',
        'review.points': 'Points',
        'review.stage': 'stage {n}',
        'review.stageOf': 'stage {n}/{total}',
        'review.position': 'card {i}/{n}',
        'review.ladder': 'intervals {steps} days',
        'review.notDue': 'Not due today. It comes back on {date}; read the points now, no answer needed.',
        'review.notDueError': 'Not due yet: reading is fine, answering does not count.',
        'review.passNext': '✓ Passed. Back on {date} (stage {stage}).',
        'review.passFinal': '✓ All five stages done, retired.',
        'review.failNext': '✗ Missed: back to stage 1, see you on {date}.',
        'new.title': 'Title',
        'new.keywords': 'Keywords (comma separated, 3)',
        'new.points': 'Points (2 sentences, used tomorrow)',
        'new.save': 'Add to review queue',
        'output.label': 'Feynman: explain it in your own words',
        'output.placeholder': 'What it is / why it matters / how to use it',
        'output.submit': 'Check',
        'output.chars': '{n}/{min} chars',
        'output.pass': 'Passed. That item is done for today.',
        'output.fail': 'Not yet: {why}',
        'output.whyChars': 'not enough characters',
        'output.whyKeywords': 'keywords not covered',
        'output.whyMarkers': 'a required section is missing (counter-example / limits)',
        'output.needUnit': 'Add a knowledge card first output needs a subject.',
        'practice.empty': 'The bank is empty. Log one wrong answer in Errors first questions only come from what you log.',
        'practice.go': 'Log an error',
        'practice.generate': 'Build today’s block',
        'practice.generating': 'Building',
        'practice.candidates': '{n} questions in the bank; the block draws 2 across the 1 weakest micro-skills.',
        'practice.contextOnly': '{n} more need the original figure/table (the split kept no material), so they are never drawn.',
        'practice.target': 'One micro-skill only',
        'practice.limit': 'Per-question limit {n}s',
        'practice.noLimit': 'Untimed module',
        'practice.progress': 'Question {i}/{n}',
        'practice.right': 'Got it right',
        'practice.wrong': 'Got it wrong',
        'practice.submit': 'Submit answer',
        'practice.confirm': 'Submit answer',
        'practice.doneCount': '{done}/{n} done',
        'practice.solvedOk': '✓ Correct',
        'practice.solvedBad': '✗ Wrong',
        'practice.yourPick': 'you picked {x}',
        'practice.correctIs': 'answer {x}',
        'practice.explain': 'Explanation',
        'practice.next': 'Next question',
        'practice.finish': 'See block result',
        'practice.blockDoneShort': 'Block done: {right} of {n} correct',
        'practice.reviewBlock': 'Walk through again',
        'practice.answersOn': 'answer sheet',
        'practice.remain': '{n}s left',
        'practice.overtime': 'Over time counted wrong',
        'practice.answer': 'Answer / key idea',
        'practice.blockDone': 'Block done: {right}/{n} correct, {avg}s average.',
        'practice.timedOutNote': 'Timeouts count as wrong; no "I actually knew it" credit.',
        'errors.title': 'Log a wrong answer',
        'errors.module': 'Module',
        'errors.skill': 'Which micro-skill',
        'errors.stem': 'Stem (optional; a question number works)',
        'errors.answer': 'Answer / correct reasoning',
        'errors.save': 'Save',
        'errors.list': 'Recent errors',
        'errors.tabWrong': 'Wrong answers ({n})',
        'errors.tabAll': 'All questions ({n})',
        'errors.recorded': 'recorded',
        'errors.wrongEmpty': 'No wrong answers yet. Questions you get wrong, and questions you log with 「录一道错题」, appear here.',
        'errors.empty': 'No errors logged yet.',
        'errors.counts': 'timed {timed} · wrong {wrong}',
        'errors.reviewNow': 'Review now (untimed)',
        'errors.reviewRight': 'I know it now',
        'errors.reviewWrong': 'Still unsure',
        'errors.needSkill': 'Pick one micro-skill; "careless" is not a category.',
        'errors.options': 'Options (one per line, A. text; leave empty if none)',
        'errors.key': 'Correct answer (letter, e.g. A; optional for essay/material questions)',
        'errors.material': 'Link a source material / paper (source is filled from it)',
        'errors.noMaterial': 'No linked material',
        'errors.sourceType': 'Source type (used when no material is linked)',
        'errors.sourceYear': 'Year (for papers)',
        'errors.sourceLabel': 'Source (for articles, e.g. 本报评论员)',
        'errors.sourceDate': 'Date (for articles, e.g. 2026-11-16)',
        'errors.sourceAuto': 'The source comes from the linked material; choose "No linked material" to edit it by hand.',
        'errors.source': 'Source: {text}',
        'errors.noSource': 'not set',
        'errors.sourceArticle': 'Article · {label} · {date}',
        'errors.sourcePaper': 'Paper · {type} · {year}',
        'errors.sourceUnknown': 'unknown source',
        'errors.dateUnknown': 'unknown date',
        'errors.yearUnknown': 'unknown year',
        'errors.answerKey': 'Answer: {key}',
        'errors.answerText': 'Answer / reasoning: {text}',
        'errors.noAnswer': 'No answer yet — click Edit to add it.',
        'errors.userAnswer': 'My answer: {text}',
        'errors.aiGrade': 'Grader: {score} / {total}',
        'errors.lastWrong': 'Last wrong pick: {chosen} · {date} · {mode}',
        'errors.lastWrongNoChoice': 'Last marked wrong: {date} · {mode}',
        'errors.modeTimed': 'timed',
        'errors.modeUntimed': 'untimed',
        'errors.modeMock': 'mock',
        'errors.edit': 'Edit',
        'errors.remove': 'Delete',
        'errors.confirmRemove': 'Confirm delete',
        'errors.openArticle': 'Open the article',
        'errors.saveEdit': 'Save changes',
        'stats.week': 'Completion, last 7 days',
        'stats.ontime': 'First-try pass rate',
        'stats.best': 'Longest streak',
        'stats.timed': 'Timed accuracy',
        'stats.untimed': 'Untimed accuracy',
        'stats.delta': 'Gap (untimed timed)',
        'stats.timeout': 'Timeout rate',
        'stats.avg': 'Avg seconds per question',
        'stats.xp': 'XP',
        'stats.path': 'Data files',
        'stats.pathHint': 'Copying the whole data folder is a full backup; deleting state/snapshot.json just rebuilds it.',
        'stats.extract': 'Document extraction (Python for docx / pdf)',
        'stats.extractMissing': 'Unavailable: Python not found, so docx / pdf cannot be extracted. txt / md still work.',
        'stats.advicePace': 'Gap 8 points: tomorrow trains pace, not knowledge.',
        'stats.adviceKnowledge': 'Gap < 8 points: not a speed problem go back to the micro-skill.',
        'stats.adviceUnknown': 'Not enough data yet; do both kinds of attempts first.',
        refresh: 'Refresh',
        errorLoad: 'Could not load.',
        errorSave: 'That action did not go through.',
        'error.network': 'Harness host unreachable.',
        'error.module': 'Pick a module first.',
        'error.skill': 'Pick a micro-skill first.',
        'error.question': 'That question is gone.',
        'error.stem': 'The stem is too long or empty.',
        tabMaterials: 'Articles',
        'mat.upload': 'Upload',
        'mat.hint': 'txt / md / docx / pdf. Scans and images need OCR, which this build does not do it says so instead of guessing.',
        'mat.empty': 'No articles yet. Upload one, or paste an editorial into a txt file.',
        'mat.chars': '{n} chars',
        'mat.pages': '{n} pages',
        'mat.parsed': 'Analysed',
        'mat.unparsed': 'Not analysed',
        'mat.open': 'Open',
        'mat.loading': 'Reading the original',
        'mat.text': 'Text',
        'mat.outline': 'Outline',
        'mat.saveOutline': 'Save outline',
        'mat.aiGrade': 'AI grade',
        'mat.grading': 'Grading',
        'mat.gradeDone': 'Submitted (no model configured, nothing spent)',
        'mat.gradeScore': 'Score: {n}',
        'mat.truncated': '(long file showing the first 60k characters)',
        'mat.title': 'Title',
        'mat.source': 'Source (outlet / date / page)',
        'mat.keywords': 'Keywords (comma separated, ; used for the recall check)',
        'mat.summary': 'One-sentence summary (0 chars)',
        'mat.why': 'Why it is worth reading (0 chars; tie it to a question type)',
        'mat.quotes': 'Reusable phrasing (one per line, max 5)',
        'mat.structure': 'Structure breakdown',
        'mat.thesis': 'Central claim',
        'mat.points': 'Sub-claims (one per line, 2)',
        'mat.evidence': 'Evidence types (cases / data / policy / quotes…)',
        'mat.methods': 'Argument methods (example / contrast / citation / cause…)',
        'mat.opening': 'Borrowable opening',
        'mat.closing': 'Borrowable closing',
        'mat.recall': 'Close the article and retell it (0 chars, keywords must be covered)',
        'mat.save': 'Save and queue for review',
        'mat.saved': 'Saved the article card is queued for tomorrow.',
        'mat.needRecall': 'Under 60 characters or keywords missing: this does not count as read.',
        'mat.savedQueued': 'Saved queued for tomorrow’s review.',
        'mat.savedAlready': 'Saved already in the review queue.',
        'mat.recallShort': '{n} more characters needed for the recall.',
        'mat.recallKeywords': 'Not mentioned: {list}.',
        'mat.warnNoText': 'No text came out of this file (likely a scan). OCR is not supported here.',
        'mat.warnNoPython': 'Python not found, so docx/pdf cannot be extracted. txt/md still work.',
        'mat.warnFailed': 'Extraction failed: {detail}',
        'mat.unsupported': 'Unsupported file type (txt / md / docx / pdf only).',
        'mat.duplicate': 'Already in the library: {name}',
        'mat.refresh': 'Re-parse',
        'mat.refreshed': 'Re-parsed, {n} characters',
        'mat.noSource': 'No source URL on this one, so it cannot be re-parsed.',
        'mat.picked': '{n} selected',
        'mat.selectedRemove': 'Remove selected',
        'mat.selectedPurge': 'Delete permanently (files too)',        'mat.remove': 'Remove',
        'mat.removeConfirm': 'Confirm',
        'src.manage': 'Manage sources',
        'src.saveEdit': 'Save',
        'src.label': 'Name (optional)',
        'src.url': 'URL (https://…)',
        'src.save': 'Save and pull',
        'src.saveOnly': 'Save only',
        'src.addNew': 'Add source',
        'src.remove': 'Remove this source',
        'src.badUrl': 'That URL needs to start with http:// or https://.',
        'src.exists': 'That URL is already in your sources.',
        'src.limit': 'Articles per pull (10; column pages continue downwards)',
        'src.limitShort': '{n} per pull',
        'mat.pullMore': 'click again for the next batch',
        cancel: 'Cancel',
        'mat.needFile': 'Pick a file first.',
        'mat.pull': 'Pull today’s editorial',
        'mat.pulling': 'Pulling',
        'mat.pullOk': 'Pulled: {title}',
        'mat.pullMany': 'Pulled {n} articles (same edition, same date)',
        'mat.pullAll': 'Pull the whole page',
        'mat.pullNone': 'Nothing new in this edition (already pulled).',
        'mat.pullFail': 'Pull failed: {why}',
        'mat.pullFailNetwork': 'network unreachable or blocked',
        'mat.pullListPage': 'This looks like a column page, but no article links were found (the page layout may have changed).',
        'mat.exam': 'Import past papers',
        'mat.examLoading': 'Reading the listing',
        'mat.examImport': 'Import the selected PDF',
        'mat.examOk': 'Imported: {name}',
        'mat.examNote': 'The paper list comes from a third-party GitHub archive (some are recalled versions), not an official release; it covers the aptitude test only.',
        'mat.from': 'Source',
        'mat.topic': 'Topic',
        'mat.articleStructure': 'Article structure (optional)',
        'mat.articleStructurePlaceholder': 'Overall-to-parts, three-part, parallel…',
        'mat.articleStructureHint': 'Describe this article\'s structure: overall-to-parts, three-part, parallel… Type a new one and it becomes a suggestion next time.',
        'mat.examPending': 'Next: generate the 5 questions',
        'mat.examAnswer': 'Next: write your answers',
        'mat.examGrade': 'Next: grader',
        'mat.examGraded': 'Grader result · total {n}/100',
        'mat.examGradedShort': 'Grader {n}/100',
        'mat.examReady': 'Questions ready',
        'mat.examNotReady': 'No questions yet',
        'mat.closeEditor': 'Close',
        'exam.gradeOne': 'Grader: grade',
        'exam.expertOne': 'Expert review',
        'exam.expertizing': 'Preparing review…',
        'exam.graderTitle': 'Grader',
        'exam.expertTitle': 'Expert review',
        'exam.graderTab': 'Grader',
        'exam.expertTab': 'Expert review',
        'exam.graderEmpty': 'No grader result yet — use 「阅卷人批改」 above.',
        'exam.expertEmpty': 'No expert review yet — use 「专家讲评」 above.',
        'exam.collapse': 'Collapse',
        'exam.expand': 'Expand',
        'exam.expertOverview': 'What it tests',
        'exam.expertPoints': 'Scoring points',
        'exam.expertApproach': 'How to approach',
        'exam.expertSteps': 'Steps',
        'exam.expertOutline': 'Model outline',
        'exam.expertDiagnosis': 'What went wrong',
        'exam.expertPractice': 'Next practice',
        'exam.generate': 'Generate 5 questions',
        'exam.regenerate': 'Regenerate 5 questions',
        'exam.generating': 'Generating…',
        'exam.hint': 'The model reads this article and writes one question per 申论 answer type; scores and word limits are fixed.',
        'exam.notGenerated': 'Not generated yet.',
        'exam.answerPlaceholder': 'Write your answer here…',
        'exam.modelMissing': 'No model configured: open Settings and pick one under grading.',
        'exam.noText': 'This article has no body; re-parse it or upload it again.',
        'exam.badResponse': 'The model did not return the expected format; try generating again.',
        'exam.failed': 'Generation failed: {why}',
        'exam.kindSummary': 'Summarise',
        'exam.kindView': 'Discuss a view',
        'exam.kindComment': 'Short commentary',
        'exam.kindAdvice': 'Recommendations',
        'exam.kindEssay': 'Essay',
        'reading.title': 'My reading and structure',
        'reading.placeholder': 'First: what is the main point? Is the structure overall-to-parts, parallel, or progressive? What does each part do?',
        'reading.review': 'Have the model check my reading',
        'reading.reviewing': 'Working…',
        'reading.processing': 'AI is processing…',
        'reading.processingHint': 'Reading your summary and structure; this usually takes a few seconds.',
        'reading.required': 'Write at least 20 characters of your reading first.',
        'reading.verdict': 'Verdict: {verdict}',
        'reading.hits': 'Got right',
        'reading.misses': 'Missing or off',
        'reading.corrected': 'A more accurate outline',
        'reading.failed': 'Review failed: {why}',
        'reading.record': 'AI review',
        'reading.collapse': 'Collapse',
        'reading.expand': 'Show review',
        'exam.grade': 'Grader: grade all 5',
        'exam.grading': 'Grading…',
        'exam.required': 'Generate the 5 questions first.',
        'exam.answersRequired': 'Write at least one answer first.',
        'exam.gradeScore': '{score} / {total}',
        'exam.gradeHits': 'Hit',
        'exam.gradeMisses': 'Missed',
        'exam.gradeComment': 'Comment',
        'exam.gradeFix': 'Fix: {text}',
        'exam.gradeFixLabel': 'Fix',
        'exam.gradeOverall': 'Overall: {text}',
        'exam.gradeOverallLabel': 'Overall',
        'exam.expertRead': 'Read aloud',
        'exam.expertStop': 'Stop',
        'exam.readUnsupported': 'Speech is not supported in this environment.',
        'exam.gradeTotal': 'Total {score} / 100',
        'exam.gradeFailed': 'Grader failed: {why}',
        'exam.expertFailed': 'Expert review failed: {why}',
        'exam.logToErrors': 'Log to wrong answers',
        'exam.logged': 'Logged',
        'exam.logHint': 'Run the grader first, then log it',
        'exam.logFailed': 'No matching 申论 micro-skill; cannot log this question.',
        'grade.style': 'Grader style',
        'grade.styleStrict': 'Strict',
        'grade.styleStandard': 'Standard',
        'grade.styleEncouraging': 'Encouraging',
        'grade.styleHint': 'This only changes the tone and scoring width of 阅卷人批改; 专家讲评 uses the teaching role and never re-scores.',
        'mat.topicAll': 'All',
        'mat.exams': 'Papers',
        'mat.articles': 'Articles',
        'mat.essays': 'Essays',
        'mat.split': 'Split into questions',
        'mat.splitting': 'Splitting',
        'mat.splitOk': '{n} questions added ({total} recognised)',
        'mat.splitNoText': 'No text came out of this file (likely a scan), so it cannot be split.',
        'mat.splitNone': 'No question structure recognised (numbers / A-D options).',
        'mat.splitDone': 'This paper was already split.',
        'mat.splitFail': 'Split failed: {why}',
        'mat.asExam': 'This is an exam paper',
        'mat.asArticle': 'This is an article',
        'mat.selectAll': 'Select all shown',
        'mat.showing': 'showing {shown}/{total}',
        'mat.loadMore': 'Load more ({n} left)',
        'mat.topics': 'Topics',
        'mat.topicsHint': 'Topics offered when tagging an article; deleting one does not change saved articles.',
        'mat.topicNew': 'New topic',
        'mat.topicAdd': 'Add',
        'mat.topicRemove': 'Remove this topic',
        'mat.topicExists': 'That topic already exists.',
        'mat.topicLast': 'Keep at least one topic.',
        'mat.answerBook': 'Import answer sheet',
        'mat.matchAnswers': 'Match answers',
        'mat.matched': 'Matched {n} questions ({total} in the sheet)',
        'mat.matchFail': 'Match failed: {why}',
        'mat.matchNone': 'No answers parsed (this may not be an answer sheet).',
        'mat.matchNoPaper': 'Answer sheet imported, but no paper from the same year.',
        'auto.draft': 'auto draft',
        'essay.points': 'Your answer points (0 chars, used for review)',
        'essay.selfScore': 'Self score (A/B/C or a number)',
        'essay.save': 'Save points',
        'essay.saved': 'Saved',
        'essay.model': 'Model score (paid)',
        'essay.modelOff': 'Disabled: pick a model in “Grade settings” first; only a click spends money.',
        'essay.scored': 'Model score: {score}',
        'essay.needPoints': 'Write the points (0 chars) before scoring.',
        'essay.imageOnly': 'This is a scan, so nothing is read from the image type the points yourself.',
        'mat.bank': '{n} questions in the bank',
        'grade.open': 'Grade settings',
        'grade.title': 'Model and grading',
        'grade.fields': 'Fields sent for grading (only ticked ones)',
        'grade.model': 'Model (shared by grader and expert)',
        'grade.modelEmpty': 'This DSH has no model available (no provider mounted).',
        'grade.modelLoading': 'Reading the model catalog',
        'grade.pick': 'Pick a model',
        'grade.modelSaved': 'saved (not in the catalog right now)',
        'grade.save': 'Save settings',
        'grade.saved': 'Saved the next grade uses this.',
        'grade.cost': 'Grading sends the ticked fields plus the first 4000 characters of the article to your chosen model and bills your account; nothing is sent until you click “AI grade”.',
        'grade.notConfigured': 'Open “Grade settings” and pick a model first.',
        'grade.fieldRequired': 'Tick at least one field.',
        'grade.noFields': 'Every ticked field is still empty write something first.',
        'grade.score': 'AI {n}',
        'grade.scoreFull': 'AI grade {n}',
        'grade.fixCount': '{n} notes',
        'grade.fixPrefix': 'AI tip: ',
        'grade.good': 'Good: ',
        'grade.bad': 'Problem: ',
        'grade.fix': 'Fix: ',
        'grade.noFixes': 'the model did not return per-field notes this time; try grading again',
        'grade.usage': '{input} in / {output} out tokens',
        'grade.cost': '≈¥{cost}',
        'grade.pricing': 'Price per million tokens (¥); 0 shows tokens only',
        'grade.priceIn': 'Input price',
        'grade.priceOut': 'Output price',
        'grade.priceSave': 'Save prices',
        'grade.priceSaved': 'Prices saved',
        'grade.suggestion': 'Next: {text}',
        'grade.advice': 'Advice: {text}',
        'grade.failed': 'Grading failed: {why}',
        'grade.done': 'Graded: {n}',
        'mat.splitCount': '{n} questions split',
        'mat.notSplit': 'not split yet',
        'mat.paper': 'Paper type',
        'mat.search': 'Search titles',
        'mat.searchNone': 'No material title contains “{q}”.',
        'mat.filterNone': 'No material matches the current filters.',
        'mat.sort': 'Sort',
        'mat.sortNew': 'Time: new→old',
        'mat.sortOld': 'Time: old→new',
        'mat.font': 'Font',
        'mat.textHidden': 'Article hidden · click 「原文」 to show it',
        'mat.textHintHide': 'Hide the article on the left (the two columns stay)',
        'mat.textHintShow': 'Show the article on the left',
        'mat.displayTitle': 'Reading display',
        'mat.fontSize': 'Font size',
        'mat.fontSerif': 'Songti (申论 paper)',
        'mat.fontFangsong': 'Fangsong (行测 paper)',
        'mat.fontSans': 'Heiti (headings / emphasis)',
        'mat.fontSizeWu': 'Size 5 · 10.5pt (申论 paper)',
        'mat.fontSizeXiaosi': 'Size 4 (small) · 12pt (行测 paper)',
        'mat.fontSizeSi': 'Size 4 · 14pt',
        'mat.fontSizeXiaosan': 'Size 3 (small) · 15pt',
        'mat.fontSizeSan': 'Size 3 · 16pt',
        'mat.displayHint': '申论 body text: Songti 10.5pt; 行测 body text: Fangsong 12pt. The article page defaults to 申论.',
        'mat.feedbackSize': 'Feedback text size',
        'mat.feedbackSmall': 'Small · 11px',
        'mat.feedbackMedium': 'Standard · 13px',
        'mat.feedbackLarge': 'Large · 15px',
        'mat.feedbackXlarge': 'Extra large · 17px',
        'mat.feedbackHint': 'Text size for grader comments, expert review, and the reading review.',
        'mat.paperNone': 'untagged',
        'mat.xingce': 'Aptitude',
        'mat.shenlun': 'Essay paper',
        'gf.summary': 'Summary',
        'gf.why': 'Why read',
        'gf.keywords': 'Keywords',
        'gf.quotes': 'Phrasing',
        'gf.thesis': 'Central claim',
        'gf.points': 'Sub-claims',
        'gf.evidence': 'Evidence',
        'gf.methods': 'Methods',
        'gf.opening': 'Opening',
        'gf.closing': 'Closing',
        'gf.recall': 'Recall',
        'bd.open': 'Breakdown settings',
        'cfg.open': 'Settings',
        'bd.title': 'Breakdown sub-fields',
        'bd.hint': 'Rename, reorder, delete — built-ins included. What was already written stays in the event log (it is just not shown, and adding the field back does not read the old value).',
        'bd.add': '+ Add field (up to 24)',
        'bd.newLabel': 'New field name',
        'bd.up': 'Up',
        'bd.down': 'Down',
        'bd.remove': 'Remove',
        'bd.builtin': 'built-in',
        'bd.custom': 'custom',
        'bd.save': 'Save breakdown settings',
        'bd.saved': 'Saved; the form now follows the new order.',
        'bd.labelRequired': 'A name is required.',
        'bd.labelExists': 'Two fields share a name, change one.',
        'bd.builtinMissing': 'Built-in fields cannot be removed, only renamed.',
        'bd.limit': 'At most 24 fields.',
        'bd.fail': 'Save failed: {why}',
        'auto.title': 'Auto explain (rules, no cost)',
        'auto.useFor': 'Fits',
        'auto.recite': 'Worth memorising',
        'auto.head': 'opening',
        'auto.mid': 'middle',
        'auto.tail': 'ending',
        'auto.empty': 'No clear policy sentence found: use it for claims and phrasing.',
        'plan.title': 'The plan follows your wrong answers',
        'plan.hint': 'Every Sunday (and every recap day) the plan is re-cut from the last 14 days: a module under 70% gains a day, one at 85% or more loses one. Days already past are never rewritten.',
        'plan.none': 'Not adjusted yet. After a week of answers the Sunday cut runs by itself.',
        'plan.proposal': 'The cut right now',
        'plan.proposalHint': 'The button applies it; pressing again the same day recomputes instead of stacking.',
        'plan.noProposal': 'Two weeks of answers do not show a clearly weak or strong module yet (at least 6 questions each).',
        'plan.run': 'Re-cut the plan',
        'plan.done': 'Re-cut: ',
        'plan.repeat': 'extra drill',
        'plan.repeatMark': '+',
        'tag.you': 'you',
        'tag.draft': 'system draft',
        'tag.candidate': 'system picks',
        'skill.unknown': 'unattributed',
        'q.untagged': 'Topic: not tagged (pick one)',
        'stats.coverage': 'Topic coverage (bank by lecture)',
        'stats.untagged': '{n} untagged',
        'stats.bank': 'Question bank',
        tabCards: 'Cards',
        'fw.title': 'Three-line framework',
        'fw.hint': 'First contact with a module: write three lines first; questions unlock after that.',
        'fw.module': 'Module',
        'fw.manage': 'New / edit framework',
        'fw.signals': 'Recognition signal (what tells you it is this kind of question)',
        'fw.firstStep': 'First move (what to compute or look at first)',
        'fw.traps': 'Common trap',
        'fw.save': 'Save framework',
        'fw.saved': 'Saved this module can serve questions now.',
        'fw.incomplete': 'All three lines are required.',
        'fw.list': 'Saved frameworks',
        'fw.attached': 'linked: {q} errors · {m} articles',
        'fw.empty': 'No framework yet.',
        'ct.title': 'Contrast card',
        'ct.hint': 'Turn two concepts you keep mixing up into a difference card; saving queues it for tomorrow.',
        'ct.a': 'Concept A',
        'ct.b': 'Concept B',
        'ct.same': 'Shared point (one line)',
        'ct.diff': 'Differences (one dimension per line, e.g. when to use | A | B …)',
        'ct.mnemonic': 'Memory hook (one line)',
        'ct.save': 'Create contrast card',
        'ct.saved': 'Created and queued for tomorrow.',
        'ct.needPair': 'Both A and B are required.',
        'ct.needDiff': 'Write the differences or a memory hook.',
        'ct.list': 'Saved contrast cards',
        'ct.empty': 'No contrast cards yet.',
        'link.framework': 'Link a framework (optional)',
        'link.none': 'Do not link',
        'stats.badges': 'Badges',
        'queue.label': 'Review queue',
        'queue.today': '{n} due today',
        'queue.next': 'next batch {date}',
        'queue.none': 'Queue is empty: add a knowledge card and it will be scheduled.',
        'queue.overdue': '{n} cards are overdue (oldest {date}). Clear those first.',
        'practice.reset': 'Re-draw the block',
        'practice.resetting': 'Re-drawing',
        'practice.resetBlocked': 'This block is half done; finish it before re-drawing.',
        'practice.resetHint': 'Nothing answered yet, so you can re-draw from the current bank.',
        'stats.trend': 'Timed accuracy, last 7 days',
        'stats.trendEmpty': 'No timed answers yet.',
        'gk.open': 'View',
        'week.title': 'This week (from Monday)',
        'week.done': '{n}/{total}',
        'week.checkin': 'checked in',
        'week.miss': 'missed',
        'export.run': 'Export snapshot',
        'verify.run': 'Verify data',
        'export.done': 'Exported {n} events and {m} articles {path}',
        'export.fail': 'Export failed: {why}',
        'verify.ok': 'Verified: {n} events match the cache.',
        'verify.bad': 'Mismatch: {detail}',
        'verify.noSnap': 'No cache to compare; rebuilt from events.',
        'badge.closed_book_first_pass': 'First closed-book pass',
        'badge.streak_7': '7-day streak',
        'badge.timed_80': 'Timed accuracy 80%',
        'badge.skills_5': 'Errors attributed to 5 micro-skills',
        'badge.recall_10': '10 articles recalled',
        'badge.visits_4': '4 visits in a week',
        'badge.locked': 'not yet',
        'lvl.label': 'Level',
        'lvl.hint': 'L1 three sentences; L2 six with a counter-example; L3 full explanation with limits. The check is formal only.',
      },
    }

    const CSS = `
.gk-root {
  display: flex; flex: 1 1 auto; flex-direction: column;
  height: 100%; min-height: 0;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  font-size: 14px;
}
.gk-root *, .gk-root *::before, .gk-root *::after { box-sizing: border-box; }
.gk-head { flex: 0 0 auto; padding: 14px 24px 6px; }
html[data-platform='darwin'] .gk-head { padding-top: calc(26px + var(--dsh-frame-top-clearance, 0px)); }
.gk-title { margin: 0; font-size: 18px; font-weight: 600; letter-spacing: -0.01em; }
.gk-sub { margin: 4px 0 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-secondary); }
.gk-meters { display: flex; gap: 8px; flex-wrap: wrap; }
.gk-chip {
  display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 9px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px;
  font-size: 11px; color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.gk-chip--on { color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
.gk-tabs { display: flex; gap: 2px; padding: 8px 24px 0; flex: 0 0 auto; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.gk-tab {
  height: 32px; padding: 0 12px; border: 0; border-radius: 7px 7px 0 0;
  background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 12px; cursor: pointer; position: relative; top: 1px;
}
.gk-tab[aria-selected='true'] {
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-border-l2); border-bottom-color: var(--dsw-alias-bg-base);
}
.gk-tab:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.gk-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 12px 24px 44px; }
.gk-error {
  margin: 0 0 10px; padding: 8px 12px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 1.5;
}
.gk-loading { padding: 40px 0; text-align: center; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.gk-card {
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1); margin-bottom: 10px; overflow: hidden;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
}
.gk-card[data-status='done'] { opacity: 0.62; }
.gk-card[data-active='true'] { border-color: var(--dsw-alias-brand-primary); }
.gk-row { display: flex; align-items: flex-start; gap: 12px; padding: 14px 16px; }
.gk-num {
  flex: 0 0 auto; width: 22px; height: 22px; border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary);
  font-size: 11px; font-variant-numeric: tabular-nums;
}
.gk-card[data-status='done'] .gk-num { background: var(--dsw-alias-brand-primary); color: #fff; }
.gk-main { flex: 1 1 auto; min-width: 0; }
.gk-h { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.45; }
.gk-meta { margin: 3px 0 0; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.gk-hint { margin: 6px 0 0; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-secondary); }
.gk-btn {
  flex: 0 0 auto; height: 28px; padding: 0 11px; border-radius: 7px;
  border: 1px solid var(--dsw-alias-brand-primary); background: transparent;
  color: var(--dsw-alias-brand-primary); font: inherit; font-size: 12px; cursor: pointer;
}
.gk-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
.gk-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.gk-btn--solid { background: var(--dsw-alias-brand-primary); color: #fff; }
.gk-btn--solid:hover:not(:disabled) { opacity: 0.9; background: var(--dsw-alias-brand-primary); }
.gk-btn--dark { background: #2b2f36; border-color: #2b2f36; color: #fff; }
.gk-btn--dark:hover:not(:disabled) { background: #3a3f48; border-color: #3a3f48; }
.gk-btn--ghost { border-color: var(--dsw-alias-border-l2); color: var(--dsw-alias-label-primary); }
.gk-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.gk-panel { padding: 0 16px 16px; border-top: 1px solid var(--dsw-alias-border-l2); }
.gk-note {
  margin: 12px 0 0; padding: 8px 10px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary);
  font-size: 11px; line-height: 1.6;
}
/* 阅卷人 / 专家讲评：分项标题和关键字加粗。 */
.gk-exam-note .gk-label { font-weight: 600; }
.gk-exam-note strong { font-weight: 600; }
.gk-note.gk-exam-note { font-size: var(--gk-feedback-size, 13px); }
.gk-exam-note .gk-label,
.gk-exam-note .gk-kv,
.gk-exam-note .gk-hint { font-size: var(--gk-feedback-size, 13px); }
/* AI grading: one summary strip above the split, one note under each field. */
.gk-ai-grade {
  display: flex; flex-wrap: wrap; align-items: baseline; gap: 10px;
  margin: 0 16px 10px; padding: 8px 12px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2); border-left: 3px solid var(--dsw-alias-state-error-primary);
  font-size: 12px; line-height: 1.6;
}
.gk-ai-score { font-weight: 600; color: var(--dsw-alias-state-error-primary); font-variant-numeric: tabular-nums; }
.gk-ai-text { color: var(--dsw-alias-label-primary); }
.gk-ai-advice, .gk-ai-count { color: var(--dsw-alias-label-secondary); }
.gk-ai-fix {
  margin: 6px 0 0; padding: 6px 8px; border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2); border-left: 2px solid var(--dsw-alias-state-error-primary);
  font-size: 11px; line-height: 1.65;
}
.gk-ai-fix p { margin: 0; }
.gk-ai-fix p + p { margin-top: 3px; }
.gk-ai-good { color: var(--dsw-alias-brand-primary); }
.gk-ai-bad { color: var(--dsw-alias-state-error-primary); }
.gk-ai-do { color: var(--dsw-alias-label-primary); }
.gk-field { display: block; margin-top: 12px; }
.gk-label { display: block; font-size: 11px; color: var(--dsw-alias-label-secondary); margin-bottom: 5px; }
.gk-input, .gk-area, .gk-select {
  width: 100%; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; line-height: 1.6; padding: 8px 10px;
}
.gk-area { min-height: 84px; resize: vertical; }
.gk-select { height: 34px; padding: 0 8px; }
.gk-input:focus, .gk-area:focus, .gk-select:focus {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 0; border-color: transparent;
}
.gk-actions { display: flex; align-items: center; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
.gk-kv { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.gk-kv--bad { color: var(--dsw-alias-state-error-primary); }
.gk-kv--good { color: var(--dsw-alias-brand-primary); }
.gk-points {
  margin: 10px 0 0; padding: 10px 12px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2); font-size: 12px; line-height: 1.65;
  white-space: pre-wrap;
}
.gk-tags { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 8px; }
.gk-tag {
  padding: 1px 7px; border-radius: 999px; font-size: 11px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary);
}
.gk-tag[data-hit='true'] { color: var(--dsw-alias-brand-primary); }
.gk-tag-btn {
  border: 0; background: transparent; padding: 0; color: inherit;
  font: inherit; font-size: 11px; cursor: pointer;
}
.gk-tag-btn:disabled { opacity: 0.5; cursor: default; }
.gk-tag-x {
  border: 0; background: transparent; padding: 0 2px; cursor: pointer;
  color: inherit; font-size: 12px; line-height: 1; opacity: 0.6;
}
.gk-tag-x:hover { opacity: 1; color: var(--dsw-alias-state-error-primary); }
.gk-timer { height: 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); margin: 12px 0 0; overflow: hidden; }
.gk-timer-fill { height: 100%; background: var(--dsw-alias-brand-primary); transition: width 400ms linear; }
.gk-timer-fill[data-hot='true'] { background: var(--dsw-alias-state-error-primary); }
.gk-stem {
  margin: 12px 0 0; padding: 12px; border-radius: 10px;
  border: 1px dashed var(--dsw-alias-border-l2);
  font-size: 13px; line-height: 1.7; white-space: pre-wrap;
}
.gk-stem--empty { color: var(--dsw-alias-label-secondary); font-style: italic; }
.gk-option {
  display: block; width: 100%; text-align: left; padding: 8px 10px;
  border: 0; border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; line-height: 1.6; cursor: pointer;
}
.gk-option:last-child { border-bottom: 0; }
.gk-option:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
.gk-option[data-selected='true'] {
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: inset 3px 0 0 var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary);
}
.gk-option[data-verdict='right'] {
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: inset 3px 0 0 var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary);
}
.gk-option[data-verdict='wrong'] {
  box-shadow: inset 3px 0 0 var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
  text-decoration: line-through;
}
.gk-option:disabled { cursor: default; }
.gk-option:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.gk-split { display: flex; align-items: stretch; gap: 0; border-top: 1px solid var(--dsw-alias-border-l2); }
.gk-split-handle {
  flex: 0 0 6px; width: 6px; cursor: col-resize; background: var(--dsw-alias-bg-layer-2);
  border-left: 1px solid var(--dsw-alias-border-l2); border-right: 1px solid var(--dsw-alias-border-l2);
}
.gk-split-handle:hover { background: var(--dsw-alias-brand-primary); opacity: 0.5; }
.gk-split-left {
  flex: 0 0 46%; width: 46%; min-width: 220px; max-width: 80%;
  overflow: auto; max-height: 62vh; padding: 12px 14px;
  border-right: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1);
}
.gk-split-pre { margin: 0; white-space: pre-wrap; font-size: 12px; line-height: 1.75; background: transparent; padding: 0; }
/* Reading pane: paragraph-friendly typesetting with a serif/sans choice. */
.gk-article {
  white-space: pre-wrap; word-break: break-word;
  font-size: 14.5px; line-height: 1.95; letter-spacing: 0.01em; text-align: justify;
}
.gk-split-right { flex: 1 1 auto; min-width: 260px; max-height: 62vh; overflow: auto; border-top: 0; }
/* 文章打开后整页用满高度：左右两栏各自滚动，不再在下面留大片空白。 */
.gk-article-page { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.gk-article-page > .gk-card { flex: 1 1 auto; display: flex; flex-direction: column; min-height: 0; margin-bottom: 0 !important; }
.gk-article-page .gk-split { flex: 1 1 auto; min-height: 0; }
.gk-article-page .gk-split-left,
.gk-article-page .gk-split-right { max-height: none; min-height: 0; }
.gk-body:has(.gk-article-page) { padding-bottom: 12px; }
.gk-recall {
  margin-top: 12px; padding: 12px 14px; border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2); border-left: 3px solid var(--dsw-alias-brand-primary);
}
.gk-recall-title { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.5; }
.gk-recall-hint { margin: 6px 0 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
.gk-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 12px; }
/* 计划页的标题统一加粗；卡片标题在 PlanView 里另外加粗。 */
.gk-plan .gk-label { font-weight: 600; }
.gk-plan .gk-item-stem { font-weight: 600; }
.gk-stat { border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; padding: 12px 14px; }
.gk-stat-v { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
.gk-stat-l { margin-top: 2px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.gk-bars { display: flex; align-items: flex-end; gap: 6px; height: 64px; margin-top: 6px; }
.gk-bar { flex: 1 1 0; display: flex; flex-direction: column; justify-content: flex-end; height: 100%; }
.gk-bar-fill { border-radius: 3px 3px 0 0; background: var(--dsw-alias-brand-primary); opacity: 0.85; min-height: 2px; }
.gk-bar-l { margin-top: 4px; text-align: center; font-size: 9px; color: var(--dsw-alias-label-secondary); }
.gk-cal { display: grid; grid-template-columns: repeat(7, 1fr); gap: 3px; margin-top: 4px; }
.gk-months { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
.gk-cell {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  min-height: 26px; padding: 1px 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 5px;
  font-size: 9px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-1);
  cursor: pointer;
}
.gk-cell-d { font-size: 10px; font-variant-numeric: tabular-nums; line-height: 1.1; }
.gk-cell-k { font-size: 8px; opacity: 0.75; line-height: 1.1; }
.gk-cell[data-status='full'] { background: var(--dsw-alias-brand-primary); border-color: transparent; color: #fff; }
.gk-cell[data-status='part'] { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.gk-cell[data-status='miss'] { opacity: 0.45; }
.gk-cell[data-today='true'] { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.gk-legend { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 8px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.gk-swatch { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 4px; vertical-align: -1px; }
.gk-code {
  display: block; margin-top: 6px; padding: 8px 10px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2); font-size: 11px; line-height: 1.6;
  word-break: break-all;
}
.gk-list { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.gk-item {
  display: flex; align-items: flex-start; gap: 10px;
  padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;
}
.gk-item[data-active='true'] {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: inset 3px 0 0 var(--dsw-alias-brand-primary);
}
.gk-item-main { flex: 1 1 auto; min-width: 0; }
.gk-item-stem {
  margin: 0; font-size: 12px; line-height: 1.6; white-space: pre-wrap;
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
}
.gk-item-meta { margin: 4px 0 0; font-size: 11px; color: var(--dsw-alias-label-secondary); }
@media (max-width: 767px) {
  .gk-head { padding: 20px 18px 8px; }
  .gk-body { padding: 10px 18px 36px; }
  .gk-tabs { padding: 6px 18px 0; }
  .gk-row { padding: 12px 13px; }
}
`

    const Ctx = React.createContext(null)

    /**
     * Every /focus-loop request rides DSH's browser connection. A carrier that
     * exposes `__DSH_TRANSPORT__.fetch` (the desktop shell) is preferred; a
     * plain page falls back to same-origin fetch, which carries DSH's
     * `dsh-auth-*` session cookie. The host verifies that exact credential with
     * `ctx.connection.requestRejection(req)` before any route logic runs.
     */
    function dshFetch(url, init) {
      const transport = globalThis.__DSH_TRANSPORT__
      if (transport !== undefined && typeof transport.fetch === 'function') {
        return transport.fetch(url, init)
      }
      return fetch(url, { credentials: 'same-origin', ...init })
    }

    async function call(method, path, body) {
      let response
      try {
        response = await dshFetch(path, {
          method,
          headers: body === undefined ? undefined : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      } catch {
        throw Object.assign(new Error('network'), { code: 'network' })
      }
      const text = await response.text()
      let payload = null
      if (text !== '') {
        try {
          payload = JSON.parse(text)
        } catch {
          payload = null
        }
      }
      if (!response.ok) {
        throw Object.assign(new Error((payload && payload.error) || `http-${response.status}`), {
          code: (payload && payload.error) || `http-${response.status}`,
          status: response.status,
          state: payload && payload.state,
        })
      }
      return payload
    }

    function useTranslate(ctx) {
      const [, force] = React.useReducer((value) => value + 1, 0)
      React.useEffect(() => {
        if (typeof ctx.locale?.subscribe !== 'function') return undefined
        return ctx.locale.subscribe(force)
      }, [])
      // Rebind every render so a locale switch is picked up, but keep `t` itself
      // identity-stable: callbacks such as load() must not change every render.
      const boundRef = React.useRef(null)
      boundRef.current = ctx.locale.bind(NS)
      const t = React.useCallback((key, params) => {
        let text = boundRef.current(key)
        if (params) {
          for (const [name, value] of Object.entries(params)) {
            text = text.split(`{${name}}`).join(String(value))
          }
        }
        return text
      }, [])
      return { t }
    }

    function GkIcon({ size = 16, active = false }) {
      return h(
        'svg',
        { viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': 'true', focusable: 'false', style: { display: 'block' } },
        h('path', {
          d: 'M2.6 8a5.4 5.4 0 1 1 1.7 3.9',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M2.2 4.6v3.6h3.6',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
        h('circle', { cx: 8, cy: 8, r: 1.6, fill: 'currentColor', fillOpacity: active ? 1 : 0.55 }),
      )
    }

    function FocusArea({ value, onChange, placeholder, label, autoFocus, tag }) {
      const ref = React.useRef(null)
      React.useEffect(() => {
        if (autoFocus && ref.current !== null) ref.current.focus()
      }, [autoFocus])
      return h(
        'label',
        { className: 'gk-field' },
        h('span', { className: 'gk-label' }, label, tag === undefined ? null : h('span', { className: 'gk-tag', style: { marginLeft: 6, fontSize: 10 } }, tag)),
        h('textarea', {
          ref,
          className: 'gk-area',
          value,
          placeholder,
          onChange: (event) => onChange(event.target.value),
        }),
      )
    }

    function ReviewBody({ state, t, onDone }) {
      const review = state.review
      const [phase, setPhase] = React.useState('closed')
      // A half-written recall must survive collapsing the card and coming back.
      const [text, setText] = React.useState(
        review !== null && reviewDraft.cardId === review.cardId ? reviewDraft.text : '',
      )
      const [check, setCheck] = React.useState(null)
      const [next, setNext] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)

      const write = (value) => {
        setText(value)
        reviewDraft = { cardId: review?.cardId ?? '', text: value }
      }

      React.useEffect(() => {
        setPhase('closed')
        setText(reviewDraft.cardId === review?.cardId ? reviewDraft.text : '')
        setCheck(null)
        setNext(null)
        setError(null)
      }, [review?.cardId])

      if (review === null) return h('p', { className: 'gk-hint' }, t('errors.empty'))

      const isDue = review.due !== false
      const stageTotal = review.stageTotal ?? 5
      const passedToday = review.passedToday ?? 0
      const position = passedToday + 1
      const todayTotal = passedToday + (review.dueCount ?? 0)
      const ladder = (review.intervals ?? []).join(' → ')

      const submit = async (mode) => {
        setError(null)
        setBusy(true)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'review.submit',
            cardId: review.cardId,
            mode,
            text,
          })
          setCheck(payload.check)
          setNext(payload.next ?? null)
          if (mode === 'closed') {
            setPhase('reveal')
          } else {
            setPhase('result')
            reviewDraft = { cardId: '', text: '' }
            onDone(payload.state)
          }
        } catch (caught) {
          setError(
            caught.code === 'not-due'
              ? t('review.notDueError')
              : caught.code === 'network'
                ? t('error.network')
                : t('errorSave'),
          )
        } finally {
          setBusy(false)
        }
      }

      const hitSet = new Set(check ? review.keywords.filter((word) => text.includes(word)) : [])

      return h(
        'div',
        null,
        h(
          'div',
          { className: 'gk-actions', style: { marginTop: 10 } },
          isDue ? h('span', { className: 'gk-chip' }, t('review.position', { i: position, n: todayTotal })) : null,
          h('span', { className: 'gk-chip' }, t('review.stageOf', { n: review.stage + 1, total: stageTotal })),
          h('span', { className: 'gk-kv' }, t('review.ladder', { steps: ladder })),
          check === null
            ? null
            : h(
                'span',
                { className: `gk-kv ${check.passed ? 'gk-kv--good' : 'gk-kv--bad'}` },
                t('review.hits', { hits: check.hits, total: check.total }),
              ),
        ),
        // 未到期的卡只是预览：看要点可以，作答不算数（不会推进档位）。
        isDue
          ? null
          : h(
              'div',
              null,
              h('div', { className: 'gk-recall' },
                h('p', { className: 'gk-recall-title' }, review.title),
                h('p', { className: 'gk-recall-hint' }, t('review.notDue', { date: review.dueDate })),
              ),
              review.keywords.length === 0
                ? null
                : h('div', { className: 'gk-tags' }, review.keywords.map((word) =>
                    h('span', { key: word, className: 'gk-tag' }, word),
                  )),
              review.points === ''
                ? null
                : h('div', null,
                    h('p', { className: 'gk-label', style: { marginTop: 10 } }, t('review.points')),
                    h('div', { className: 'gk-points' }, review.points),
                  ),
            ),
        isDue && phase === 'closed'
          ? h(
              'div',
              null,
              h('div', { className: 'gk-recall' },
                h('p', { className: 'gk-recall-title' }, review.title),
                h('p', { className: 'gk-recall-hint' }, t('review.prompt', { n: review.keywords.length })),
              ),
              h(FocusArea, {
                value: text,
                onChange: write,
                label: t('review.closedLabel'),
                placeholder: t('review.closedPlaceholder'),
                autoFocus: true,
              }),
              error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
              h(
                'div',
                { className: 'gk-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'gk-btn gk-btn--solid',
                    disabled: busy || text.trim() === '',
                    onClick: () => submit('closed'),
                  },
                  t('review.submit'),
                ),
              ),
            )
          : null,
        isDue && phase === 'reveal'
          ? h(
              'div',
              null,
              h('div', { className: 'gk-note' }, t('review.revealNote')),
              h('div', { className: 'gk-tags' }, review.keywords.map((word) =>
                h('span', { key: word, className: 'gk-tag', 'data-hit': hitSet.has(word) }, word),
              )),
              review.points === ''
                ? null
                : h('div', null,
                    h('p', { className: 'gk-label', style: { marginTop: 10 } }, t('review.points')),
                    h('div', { className: 'gk-points' }, review.points),
                  ),
              check === null || check.misses.length === 0
                ? null
                : h('p', { className: 'gk-kv gk-kv--bad', style: { marginTop: 10 } },
                    t('review.misses') + check.misses.join('、')),
              h(
                'div',
                { className: 'gk-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'gk-btn gk-btn--solid',
                    disabled: busy,
                    onClick: () => {
                      write('')
                      setPhase('retry')
                    },
                  },
                  t('review.retry'),
                ),
              ),
            )
          : null,
        isDue && phase === 'retry'
          ? h(
              'div',
              null,
              h(FocusArea, {
                value: text,
                onChange: write,
                label: t('review.retryLabel'),
                placeholder: t('review.closedPlaceholder'),
                autoFocus: true,
              }),
              error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
              h(
                'div',
                { className: 'gk-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'gk-btn gk-btn--solid',
                    disabled: busy || text.trim() === '',
                    onClick: () => submit('retry'),
                  },
                  t('review.submit'),
                ),
              ),
            )
          : null,
        phase === 'result'
          ? h(
              'div',
              { className: 'gk-note' },
              check?.passed
                ? next?.done === true
                  ? t('review.passFinal')
                  : t('review.passNext', { date: next?.dueDate ?? '', stage: (next?.stage ?? 0) + 1 })
                : t('review.failNext', { date: next?.dueDate ?? '' }),
            )
          : null,
      )
    }

    function NewCardBody({ onDone, t, initialTitle }) {
      const [title, setTitle] = React.useState(initialTitle ?? '')
      const [keywords, setKeywords] = React.useState('')
      const [points, setPoints] = React.useState('')
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)

      const save = async () => {
        setError(null)
        setBusy(true)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'card.add', title, keywords, points })
          setTitle('')
          setKeywords('')
          setPoints('')
          onDone(payload.state)
        } catch (caught) {
          setError(
            caught.code === 'title-required'
              ? t('new.title')
              : caught.code === 'keywords-required'
                ? t('new.keywords')
                : caught.code === 'network'
                  ? t('error.network')
                  : t('errorSave'),
          )
        } finally {
          setBusy(false)
        }
      }

      return h(
        'div',
        null,
        h('label', { className: 'gk-field' },
          h('span', { className: 'gk-label' }, t('new.title')),
          h('input', { className: 'gk-input', value: title, onChange: (event) => setTitle(event.target.value) }),
        ),
        h('label', { className: 'gk-field' },
          h('span', { className: 'gk-label' }, t('new.keywords')),
          h('input', {
            className: 'gk-input',
            value: keywords,
            placeholder: '基期 现期 增长',
            onChange: (event) => setKeywords(event.target.value),
          }),
        ),
        h(FocusArea, {
          value: points,
          onChange: setPoints,
          label: t('new.points'),
          placeholder: '一句话定义 + 一个例+ 一个易错点',
        }),
        error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
        h('div', { className: 'gk-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'gk-btn gk-btn--solid',
              disabled: busy || title.trim() === '' || keywords.trim() === '',
              onClick: save,
            },
            t('new.save'),
          ),
        ),
      )
    }

    function PendingBody({ practice, onDone, onGoErrors, t }) {
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)

      if (practice === null) {
        return h(
          'div',
          null,
          h('p', { className: 'gk-hint', style: { marginTop: 12 } }, t('practice.empty')),
          h(
            'div',
            { className: 'gk-actions' },
            h('button', { type: 'button', className: 'gk-btn gk-btn--solid', onClick: onGoErrors }, t('practice.go')),
          ),
        )
      }

      const create = async () => {
        setBusy(true)
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'practice.plan' })
          onDone(payload.state)
        } catch (caught) {
          setError(caught.code === 'bank-empty' ? t('practice.empty') : t('errorSave'))
        } finally {
          setBusy(false)
        }
      }

      return h(
        'div',
        null,
        h('p', { className: 'gk-hint', style: { marginTop: 12 } },
          t('practice.candidates', { n: practice.candidates ?? 0 })),
        (practice.contextOnly ?? 0) > 0
          ? h('p', { className: 'gk-hint', style: { marginTop: 4 } },
              t('practice.contextOnly', { n: practice.contextOnly }))
          : null,
        error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
        h(
          'div',
          { className: 'gk-actions' },
          h(
            'button',
            { type: 'button', className: 'gk-btn gk-btn--solid', disabled: busy, onClick: create },
            busy ? t('practice.generating') : t('practice.generate'),
          ),
        ),
      )
    }

    function PracticeBody({ state, practice, onDone, onGoErrors, initialIndex, t }) {
      const items = practice.items
      const total = items.length
      const isSolved = (item) => item.solved !== null && item.solved !== undefined
      const firstOpen = items.findIndex((item) => !isSolved(item))
      const [idx, setIdx] = React.useState(
        initialIndex === undefined ? (firstOpen < 0 ? total : firstOpen) : initialIndex,
      )
      const [elapsed, setElapsed] = React.useState(0)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [chosen, setChosen] = React.useState('')
      const firedRef = React.useRef(false)
      const pendingRef = React.useRef(false)
      const blockRef = React.useRef('')
      const limit = practice.limitSeconds
      // A re-draw replaces every id: that is how the view knows to start over.
      const blockKey = items.map((item) => item.id).join(',')
      const solvedCount = items.filter(isSolved).length
      const summary = total === 0 || idx >= total
      const current = summary ? undefined : items[idx]
      const solved = current === undefined || !isSolved(current) ? null : current.solved
      const solvedNow = solved === null ? 0 : 1

      const reset = async () => {
        pendingRef.current = true
        setBusy(true)
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'practice.reset' })
          onDone(payload.state)
        } catch (caught) {
          setError(caught.code === 'block-in-progress' ? t('practice.resetBlocked') : t('errorSave'))
        } finally {
          pendingRef.current = false
          setBusy(false)
        }
      }

      React.useEffect(() => {
        if (blockRef.current === blockKey) return
        blockRef.current = blockKey
        setIdx(firstOpen < 0 ? total : firstOpen)
      }, [blockKey])

      // The clock only runs while the current question is unanswered.
      React.useEffect(() => {
        if (summary || solvedNow === 1 || limit <= 0) return undefined
        const started = Date.now()
        firedRef.current = false
        setElapsed(0)
        const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 500)
        return () => clearInterval(timer)
      }, [idx, blockKey, summary, solvedNow, limit])

      const answer = React.useCallback(
        async (correct, timedOut, seconds, picked) => {
          const item = items[idx]
          if (item === undefined || pendingRef.current) return
          pendingRef.current = true
          setBusy(true)
          setError(null)
          try {
            const payload = await call('POST', `${API}/action`, {
              type: 'practice.answer',
              questionId: item.id,
              mode: 'timed',
              correct,
              timedOut,
              seconds,
              chosen: picked ?? '',
            })
            setChosen('')
            // The verdict lives in the new state (item.solved), so it survives
            // the refresh instead of flashing and disappearing.
            onDone(payload.state)
          } catch (caught) {
            setError(caught.code === 'network' ? t('error.network') : t('errorSave'))
            firedRef.current = false
          } finally {
            pendingRef.current = false
            setBusy(false)
          }
        },
        [items, idx, onDone, t],
      )

      React.useEffect(() => {
        if (summary || solvedNow === 1 || limit <= 0 || firedRef.current) return
        if (elapsed >= limit) {
          firedRef.current = true
          answer(false, true, limit)
        }
      }, [elapsed, summary, solvedNow, limit, answer])

      if (total === 0) {
        return h(
          'div',
          null,
          h('p', { className: 'gk-hint', style: { marginTop: 12 } }, t('practice.empty')),
          h(
            'div',
            { className: 'gk-actions' },
            h('button', { type: 'button', className: 'gk-btn gk-btn--solid', onClick: onGoErrors }, t('practice.go')),
          ),
        )
      }

      if (summary) {
        const right = items.filter((item) => item.solved?.correct === true).length
        return h(
          'div',
          null,
          h('div', { className: 'gk-note' }, t('practice.blockDoneShort', { right, n: total })),
          h(
            'div',
            { className: 'gk-list', style: { marginTop: 8 } },
            items.map((item, index) => {
              const mark = item.solved?.correct === true ? '✓' : item.solved === null || item.solved === undefined ? '—' : '✗'
              const tail = item.solved !== null && item.solved !== undefined && item.key !== '' && item.solved.correct !== true ? `（答案 ${item.key}）` : ''
              return h(
                'div',
                { key: item.id, className: 'gk-item', style: { padding: '6px 10px', display: 'block' } },
                h(
                  'p',
                  { className: 'gk-item-meta', style: { margin: 0 } },
                  `${index + 1}. ${mark}${tail} ${String(item.stem ?? '').replace(/\s+/g, ' ').slice(0, 42)}`,
                ),
              )
            }),
          ),
          error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
          h(
            'div',
            { className: 'gk-actions' },
            h(
              'button',
              { type: 'button', className: 'gk-btn', disabled: busy, onClick: reset },
              busy ? t('practice.resetting') : t('practice.reset'),
            ),
            h(
              'button',
              { type: 'button', className: 'gk-btn gk-btn--ghost', onClick: () => setIdx(0) },
              t('practice.reviewBlock'),
            ),
          ),
        )
      }

      const remaining = limit > 0 ? Math.max(0, limit - elapsed) : 0
      const ratio = limit > 0 ? Math.min(100, Math.round((elapsed / limit) * 100)) : 0
      const verdictOf = (option) => {
        if (solved === null) return ''
        if (current.judged) {
          if (option.letter === current.key) return 'right'
          return option.letter === solved.chosen ? 'wrong' : ''
        }
        return option.letter === solved.chosen ? 'right' : ''
      }

      return h(
        'div',
        null,
        h(
          'div',
          { className: 'gk-actions', style: { marginTop: 10 } },
          h('span', { className: 'gk-chip' }, t('practice.progress', { i: idx + 1, n: total })),
          h('span', { className: 'gk-chip' }, t('practice.doneCount', { done: Math.max(solvedCount, 0), n: total })),
          h('span', { className: 'gk-chip' }, limit > 0 ? t('practice.limit', { n: limit }) : t('practice.noLimit')),
          limit > 0 && solved === null ? h('span', { className: 'gk-kv' }, t('practice.remain', { n: remaining })) : null,
        ),
        limit > 0 && solved === null
          ? h('div', { className: 'gk-timer' },
              h('div', {
                className: 'gk-timer-fill',
                'data-hot': ratio >= 80 ? 'true' : 'false',
                style: { width: `${ratio}%` },
              }),
            )
          : null,
        h(
          'div',
          { className: `gk-stem ${current.stem === '' ? 'gk-stem--empty' : ''}` },
          current.stem === '' ? `${t('practice.progress', { i: idx + 1, n: total })} · 用题册里的第 ${idx + 1} 题` : current.stem,
        ),
        (current.options ?? []).length === 0
          ? null
          : h(
              'div',
              { className: 'gk-stem', style: { marginTop: 6, borderStyle: 'solid', padding: 0 } },
              current.options.map((option) => {
                const verdict = verdictOf(option)
                return h(
                  'button',
                  {
                    key: option.letter,
                    type: 'button',
                    className: 'gk-option',
                    'data-selected': solved === null && chosen === option.letter ? 'true' : 'false',
                    'data-verdict': verdict,
                    disabled: busy || solved !== null,
                    onClick: () => setChosen(option.letter),
                  },
                  `${option.letter}. ${option.text}`,
                )
              }),
            ),
        solved === null
          ? h(
              'div',
              { className: 'gk-actions' },
              current.judged
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'gk-btn gk-btn--solid',
                      disabled: busy || chosen === '',
                      onClick: () => answer(false, false, elapsed, chosen),
                    },
                    t('practice.confirm'),
                  )
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'gk-btn gk-btn--solid',
                      disabled: busy,
                      onClick: () => answer(true, false, elapsed),
                    },
                    t('practice.right'),
                  ),
              current.judged
                ? null
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'gk-btn',
                      disabled: busy,
                      onClick: () => answer(false, false, elapsed),
                    },
                    t('practice.wrong'),
                  ),
            )
          : h(
              'div',
              null,
              h(
                'div',
                {
                  className: 'gk-note',
                  style: solved.correct ? undefined : { color: 'var(--dsw-alias-state-error-primary)' },
                },
                [
                  solved.correct ? t('practice.solvedOk') : t('practice.solvedBad'),
                  solved.timedOut ? t('practice.overtime') : null,
                  solved.chosen === '' ? null : t('practice.yourPick', { x: solved.chosen }),
                  current.judged ? t('practice.correctIs', { x: current.key }) : null,
                ]
                  .filter(Boolean)
                  .join(' · '),
              ),
              current.answer === ''
                ? null
                : h(
                    'p',
                    { className: 'gk-hint', style: { marginTop: 8 } },
                    `${t('practice.explain')}：${current.answer}`,
                  ),
              h(
                'div',
                { className: 'gk-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'gk-btn gk-btn--solid',
                    onClick: () => setIdx(idx + 1),
                  },
                  idx + 1 >= total ? t('practice.finish') : t('practice.next'),
                ),
              ),
            ),
        error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
        h(
          'div',
          { className: 'gk-actions', style: { marginTop: 6 } },
          h(
            'button',
            { type: 'button', className: 'gk-btn gk-btn--ghost', disabled: busy, onClick: reset },
            busy ? t('practice.resetting') : t('practice.reset'),
          ),
        ),
        limit > 0 ? h('p', { className: 'gk-hint', style: { marginTop: 8 } }, t('practice.timedOutNote')) : null,
      )
    }

    function QuestionForm({ modules, frameworks, materials, initial, onDone, onCancel, t }) {
      const editing = initial !== undefined && initial !== null
      const initialModule = initial?.module ?? modules[0]?.module ?? ''
      const initialSkills = modules.find((entry) => entry.module === initialModule)?.skills ?? []
      const [module, setModule] = React.useState(initialModule)
      const [skill, setSkill] = React.useState(initial?.skill || initialSkills[0] || '')
      const [stem, setStem] = React.useState(initial?.stem ?? '')
      const [answer, setAnswer] = React.useState(initial?.answer ?? '')
      const [key, setKey] = React.useState(initial?.key ?? '')
      const [optionsText, setOptionsText] = React.useState(
        (initial?.options ?? []).map((item) => `${item.letter ?? ''}. ${item.text ?? ''}`).join('\n'),
      )
      const [frameworkId, setFrameworkId] = React.useState(initial?.frameworkId ?? '')
      const [materialId, setMaterialId] = React.useState(initial?.materialId ?? '')
      const [sourceType, setSourceType] = React.useState(
        initial?.source?.type || (initialModule === '申论' ? 'shenlun' : 'xingce'),
      )
      const [sourceYear, setSourceYear] = React.useState(initial?.source?.year ?? '')
      const [sourceLabel, setSourceLabel] = React.useState(initial?.source?.label ?? '')
      const [sourceDate, setSourceDate] = React.useState(initial?.source?.date ?? '')
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const skills = modules.find((entry) => entry.module === module)?.skills ?? []
      const linked = (frameworks ?? []).filter((item) => item.module === module)
      const materialList = materials ?? []

      const parseOptions = (text) => {
        const out = []
        for (const line of String(text ?? '').split('\n')) {
          const trimmed = line.trim()
          if (trimmed === '') continue
          const hit = /^([A-Za-z])[.、．:：)]\s*(.*)$/.exec(trimmed)
          if (hit !== null) {
            if (hit[2].trim() !== '') out.push({ letter: hit[1].toUpperCase(), text: hit[2].trim() })
            continue
          }
          out.push({ letter: String.fromCharCode(65 + out.length), text: trimmed })
        }
        return out
      }

      const save = async () => {
        setError(null)
        if (module === '') {
          setError(t('error.module'))
          return
        }
        if (skill === '') {
          setError(t('errors.needSkill'))
          return
        }
        setBusy(true)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: editing ? 'question.update' : 'question.add',
            ...(editing ? { questionId: initial.id } : {}),
            module,
            skill,
            stem,
            answer,
            key,
            options: parseOptions(optionsText),
            no: initial?.no ?? 0,
            frameworkId: frameworkId === '' ? null : frameworkId,
            materialId: materialId === '' ? null : materialId,
            // 选了材料时来源由宿主按材料带出；没选才用下面四个手填字段。
            sourceType: materialId === '' ? sourceType : '',
            sourceYear: materialId === '' ? sourceYear : '',
            sourceLabel: materialId === '' ? sourceLabel : '',
            sourceDate: materialId === '' ? sourceDate : '',
          })
          if (!editing) {
            setStem('')
            setAnswer('')
            setKey('')
            setOptionsText('')
          }
          onDone(payload.state)
        } catch (caught) {
          setError(caught.code === 'network' ? t('error.network') : t('errorSave'))
        } finally {
          setBusy(false)
        }
      }

      const materialLabel = (material) => {
        const kind =
          material.kind === 'article' ? t('mat.articles') : material.kind === 'essay' ? t('mat.essays') : t('mat.exams')
        const name = material.title || material.name
        return `${kind} · ${name}${material.origin ? ` · ${material.origin}` : ''}${material.date ? ` · ${material.date}` : ''}`
      }

      return h(
        'div',
        null,
        h(
          'label',
          { className: 'gk-field' },
          h('span', { className: 'gk-label' }, t('errors.module')),
          h(
            'select',
            {
              className: 'gk-select',
              value: module,
              onChange: (event) => {
                const next = event.target.value
                setModule(next)
                setFrameworkId('')
                const list = modules.find((entry) => entry.module === next)?.skills ?? []
                setSkill(list[0] ?? '')
              },
            },
            modules.map((entry) => h('option', { key: entry.module, value: entry.module }, entry.module)),
          ),
        ),
        h(
          'label',
          { className: 'gk-field' },
          h('span', { className: 'gk-label' }, t('errors.skill')),
          h(
            'select',
            { className: 'gk-select', value: skill, onChange: (event) => setSkill(event.target.value) },
            skills.map((entry) => h('option', { key: entry, value: entry }, entry)),
          ),
        ),
        linked.length === 0
          ? null
          : h(
              'label',
              { className: 'gk-field', style: { display: 'inline-block', width: '48%' } },
              h('span', { className: 'gk-label' }, t('link.framework')),
              h(
                'select',
                { className: 'gk-select', value: frameworkId, onChange: (event) => setFrameworkId(event.target.value) },
                h('option', { value: '' }, t('link.none')),
                linked.map((item) =>
                  h('option', { key: item.id, value: item.id }, `${item.module} · ${item.signals.slice(0, 24)}`),
                ),
              ),
            ),
        h(FocusArea, {
          value: stem,
          onChange: setStem,
          label: t('errors.stem'),
          placeholder: '题干或题号，例如024 副省118 ',
        }),
        h(FocusArea, {
          value: optionsText,
          onChange: setOptionsText,
          label: t('errors.options'),
          placeholder: 'A. …\nB. …\nC. …\nD. …（没有选项就留空）',
        }),
        h(
          'label',
          { className: 'gk-field', style: { display: 'inline-block', width: '48%', marginRight: '4%' } },
          h('span', { className: 'gk-label' }, t('errors.key')),
          h('input', { className: 'gk-input', value: key, onChange: (event) => setKey(event.target.value) }),
        ),
        h(FocusArea, {
          value: answer,
          onChange: setAnswer,
          label: t('errors.answer'),
          placeholder: '答案 / 正确思路',
        }),
        h(
          'label',
          { className: 'gk-field' },
          h('span', { className: 'gk-label' }, t('errors.material')),
          h(
            'select',
            {
              className: 'gk-select',
              value: materialId,
              onChange: (event) => setMaterialId(event.target.value),
            },
            h('option', { value: '' }, t('errors.noMaterial')),
            materialList.map((material) =>
              h('option', { key: material.id, value: material.id }, materialLabel(material)),
            ),
          ),
        ),
        materialId === ''
          ? h(
              'div',
              null,
              h(
                'label',
                { className: 'gk-field', style: { display: 'inline-block', width: '48%', marginRight: '4%' } },
                h('span', { className: 'gk-label' }, t('errors.sourceType')),
                h(
                  'select',
                  {
                    className: 'gk-select',
                    value: sourceType,
                    onChange: (event) => setSourceType(event.target.value),
                  },
                  h('option', { value: 'xingce' }, t('mat.xingce')),
                  h('option', { value: 'shenlun' }, t('mat.shenlun')),
                  h('option', { value: 'article' }, t('mat.articles')),
                ),
              ),
              sourceType === 'article'
                ? h(
                    'label',
                    { className: 'gk-field', style: { display: 'inline-block', width: '48%' } },
                    h('span', { className: 'gk-label' }, t('errors.sourceLabel')),
                    h('input', {
                      className: 'gk-input',
                      value: sourceLabel,
                      onChange: (event) => setSourceLabel(event.target.value),
                    }),
                  )
                : h(
                    'label',
                    { className: 'gk-field', style: { display: 'inline-block', width: '48%' } },
                    h('span', { className: 'gk-label' }, t('errors.sourceYear')),
                    h('input', {
                      className: 'gk-input',
                      value: sourceYear,
                      onChange: (event) => setSourceYear(event.target.value),
                    }),
                  ),
              sourceType === 'article'
                ? h(
                    'label',
                    { className: 'gk-field', style: { display: 'inline-block', width: '48%' } },
                    h('span', { className: 'gk-label' }, t('errors.sourceDate')),
                    h('input', {
                      className: 'gk-input',
                      value: sourceDate,
                      onChange: (event) => setSourceDate(event.target.value),
                    }),
                  )
                : null,
            )
          : h('p', { className: 'gk-kv', style: { marginTop: 6 } }, t('errors.sourceAuto')),
        error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
        h(
          'div',
          { className: 'gk-actions' },
          h(
            'button',
            { type: 'button', className: 'gk-btn gk-btn--solid', disabled: busy, onClick: save },
            editing ? t('errors.saveEdit') : t('errors.save'),
          ),
          onCancel === undefined
            ? null
            : h('button', { type: 'button', className: 'gk-btn', onClick: onCancel }, t('cancel')),
        ),
      )
    }
    function ErrorsView({ state, onDone, t, onOpenMaterial }) {
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [editingId, setEditingId] = React.useState(null)
      const [confirmId, setConfirmId] = React.useState(null)
      const [mode, setMode] = React.useState('wrong')
      const pendingRef = React.useRef(false)

      const tagQuestion = async (question, lecture) => {
        if (pendingRef.current) return
        pendingRef.current = true
        setBusy(true)
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'question.tag',
            questionId: question.id,
            lecture,
          })
          onDone(payload.state)
        } catch (caught) {
          setError(caught.code === 'network' ? t('error.network') : t('errorSave'))
        } finally {
          pendingRef.current = false
          setBusy(false)
        }
      }

      const reviewQuestion = async (question, correct) => {
        // Two fast clicks land before React re-renders; a ref stops the second
        // request from recording a duplicate untimed answer.
        if (pendingRef.current) return
        pendingRef.current = true
        setBusy(true)
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'practice.answer',
            questionId: question.id,
            mode: 'untimed',
            correct,
            seconds: 0,
          })
          onDone(payload.state)
        } catch (caught) {
          setError(caught.code === 'network' ? t('error.network') : t('errorSave'))
        } finally {
          pendingRef.current = false
          setBusy(false)
        }
      }

      const removeQuestion = async (question) => {
        if (pendingRef.current) return
        pendingRef.current = true
        setBusy(true)
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'question.remove',
            questionId: question.id,
          })
          if (editingId === question.id) setEditingId(null)
          setConfirmId(null)
          onDone(payload.state)
        } catch (caught) {
          setError(caught.code === 'network' ? t('error.network') : t('errorSave'))
        } finally {
          pendingRef.current = false
          setBusy(false)
        }
      }

      const sourceText = (question) => {
        const source = question.source ?? {}
        if (source.type === 'article') {
          return t('errors.sourceArticle', {
            label: source.label || t('errors.sourceUnknown'),
            date: source.date || t('errors.dateUnknown'),
          })
        }
        if (source.type === 'xingce' || source.type === 'shenlun') {
          return t('errors.sourcePaper', {
            type: source.type === 'shenlun' ? t('mat.shenlun') : t('mat.xingce'),
            year: source.year || t('errors.yearUnknown'),
          })
        }
        return t('errors.noSource')
      }

      const modeText = (mode) =>
        mode === 'timed'
          ? t('errors.modeTimed')
          : mode === 'untimed'
            ? t('errors.modeUntimed')
            : t('errors.modeMock')

      const wrongOnes = state.questions.filter(
        (question) => question.wrong > 0 || question.lastWrong !== null || question.logged === true || !question.materialId,
      )
      const visible = mode === 'wrong' ? wrongOnes : state.questions

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column' } },
        error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
        h(
          'div',
          { className: 'gk-tags', style: { marginBottom: 8, order: 1 } },
          [
            ['wrong', t('errors.tabWrong', { n: wrongOnes.length })],
            ['all', t('errors.tabAll', { n: state.questions.length })],
          ].map(([id, label]) =>
            h(
              'button',
              {
                key: id,
                type: 'button',
                className: 'gk-tag',
                'data-hit': mode === id,
                onClick: () => setMode(id),
                style: {
                  border: 0,
                  cursor: 'pointer',
                  font: 'inherit',
                  fontSize: 12,
                  padding: '3px 10px',
                  background: mode === id ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-bg-layer-2)',
                  color: mode === id ? '#fff' : 'var(--dsw-alias-label-secondary)',
                },
              },
              label,
            ),
          ),
        ),
        visible.length === 0
          ? h(
              'p',
              { className: 'gk-hint', style: { order: 2 } },
              mode === 'wrong' ? t('errors.wrongEmpty') : t('errors.empty'),
            )
          : h(
              'div',
              { className: 'gk-list', style: { order: 2 } },
              visible.map((question) => {
                const source = question.source ?? {}
                const lastWrong = question.lastWrong ?? null
                const key = question.key ?? ''
                const options = question.options ?? []
                const editing = editingId === question.id
                const aiHas =
                  question.aiScore > 0 ||
                  question.aiTotal > 0 ||
                  question.aiComment !== '' ||
                  question.aiFix !== '' ||
                  (question.aiHits ?? []).length > 0 ||
                  (question.aiMisses ?? []).length > 0
                return h(
                  'div',
                  { key: question.id, className: 'gk-item', style: { display: 'block' } },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'flex-start', gap: 10 } },
                    h(
                      'div',
                      { className: 'gk-item-main' },
                      h(
                        'p',
                        { className: 'gk-item-stem', style: { display: 'block', WebkitLineClamp: 'unset', overflow: 'visible' } },
                        question.stem === '' ? '（无题干）' : question.stem,
                      ),
                      h(
                        'p',
                        { className: 'gk-item-meta' },
                        `${question.no ? `第 ${question.no} 题 · ` : ''}${question.module} / ${question.skill || t('skill.unknown')} · ` +
                          t('errors.counts', { timed: question.timed, wrong: question.wrong }) +
                          (question.logged === true ? ` · ${t('errors.recorded')}` : ''),
                      ),
                      h(
                        'p',
                        { className: 'gk-item-meta' },
                        t('errors.source', { text: sourceText(question) }) +
                          (source.materialTitle ? ` · ${source.materialTitle}` : ''),
                      ),
                      options.length === 0
                        ? null
                        : h(
                            'div',
                            { className: 'gk-points', style: { marginTop: 4 } },
                            options.map((option) =>
                              h(
                                'p',
                                {
                                  key: option.letter,
                                  className: 'gk-kv',
                                  style: {
                                    margin: '1px 0',
                                    fontWeight: key === option.letter ? 600 : 400,
                                    color: key === option.letter ? 'var(--dsw-alias-brand-primary)' : undefined,
                                  },
                                },
                                `${option.letter}. ${option.text}${key === option.letter ? ' ✓' : ''}${lastWrong?.chosen === option.letter ? ' ✗' : ''}`,
                              ),
                            ),
                          ),
                      key === ''
                        ? null
                        : h('p', { className: 'gk-kv' }, t('errors.answerKey', { key })),
                      question.answer === ''
                        ? null
                        : h(
                            'p',
                            { className: 'gk-kv', style: { whiteSpace: 'pre-wrap' } },
                            t('errors.answerText', { text: question.answer }),
                          ),
                      question.userAnswer === ''
                        ? null
                        : h(
                            'p',
                            { className: 'gk-kv', style: { whiteSpace: 'pre-wrap' } },
                            t('errors.userAnswer', { text: question.userAnswer }),
                          ),
                      aiHas
                        ? h(
                            'div',
                            { className: 'gk-note', style: { marginTop: 4 } },
                            question.aiScore > 0 || question.aiTotal > 0
                              ? h(
                                  'p',
                                  { className: 'gk-label' },
                                  t('errors.aiGrade', { score: question.aiScore, total: question.aiTotal }),
                                )
                              : null,
                            (question.aiHits ?? []).length === 0
                              ? null
                              : h(
                                  'p',
                                  { className: 'gk-kv' },
                                  `${t('exam.gradeHits')}：${question.aiHits.join('；')}`,
                                ),
                            (question.aiMisses ?? []).length === 0
                              ? null
                              : h(
                                  'p',
                                  {
                                    className: 'gk-kv',
                                    style: { color: 'var(--dsw-alias-state-error-primary)' },
                                  },
                                  `${t('exam.gradeMisses')}：${question.aiMisses.join('；')}`,
                                ),
                            question.aiComment === ''
                              ? null
                              : h('p', { className: 'gk-kv' }, question.aiComment),
                            question.aiFix === ''
                              ? null
                              : h(
                                  'p',
                                  { className: 'gk-kv', style: { fontWeight: 600 } },
                                  t('exam.gradeFix', { text: question.aiFix }),
                                ),
                          )
                        : null,
                      key === '' && question.answer === '' && !aiHas
                        ? h(
                            'p',
                            { className: 'gk-kv', style: { color: 'var(--dsw-alias-state-error-primary)' } },
                            t('errors.noAnswer'),
                          )
                        : null,
                      lastWrong === null
                        ? null
                        : h(
                            'p',
                            { className: 'gk-kv' },
                            lastWrong.chosen === ''
                              ? t('errors.lastWrongNoChoice', {
                                  date: lastWrong.date || '',
                                  mode: modeText(lastWrong.mode),
                                })
                              : t('errors.lastWrong', {
                                  chosen: lastWrong.chosen,
                                  date: lastWrong.date || '',
                                  mode: modeText(lastWrong.mode),
                                }),
                          ),
                      source.type === 'article' && source.materialId && typeof onOpenMaterial === 'function'
                        ? h(
                            'button',
                            {
                              type: 'button',
                              className: 'gk-btn',
                              style: { marginTop: 6 },
                              onClick: () => onOpenMaterial(source.materialId),
                            },
                            t('errors.openArticle'),
                          )
                        : null,
                      h(
                        'select',
                        {
                          className: 'gk-select',
                          style: { marginTop: 6, maxWidth: 280, fontSize: 12, height: 28 },
                          value: question.lecture ?? '',
                          disabled: busy,
                          onChange: (event) => tagQuestion(question, event.target.value),
                        },
                        h('option', { value: '' }, t('q.untagged')),
                        (state.lectures ?? [])
                          .filter((lecture) => lecture.module === question.module)
                          .map((lecture) =>
                            h('option', { key: lecture.key, value: lecture.key }, `第 ${lecture.no} 讲 ${lecture.title}`),
                          ),
                      ),
                    ),
                    h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'gk-btn gk-btn--ghost',
                          disabled: busy,
                          onClick: () => reviewQuestion(question, true),
                        },
                        t('errors.reviewRight'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'gk-btn gk-btn--ghost',
                          disabled: busy,
                          onClick: () => reviewQuestion(question, false),
                        },
                        t('errors.reviewWrong'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'gk-btn',
                          disabled: busy,
                          onClick: () => setEditingId(editing ? null : question.id),
                        },
                        editing ? t('collapse') : t('errors.edit'),
                      ),
                      confirmId === question.id
                        ? h(
                            'div',
                            { style: { display: 'flex', gap: 4 } },
                            h(
                              'button',
                              {
                                type: 'button',
                                className: 'gk-btn',
                                style: { color: 'var(--dsw-alias-state-error-primary)' },
                                disabled: busy,
                                onClick: () => removeQuestion(question),
                              },
                              t('errors.confirmRemove'),
                            ),
                            h(
                              'button',
                              { type: 'button', className: 'gk-btn', onClick: () => setConfirmId(null) },
                              t('cancel'),
                            ),
                          )
                        : h(
                            'button',
                            {
                              type: 'button',
                              className: 'gk-btn',
                              disabled: busy,
                              onClick: () => setConfirmId(question.id),
                            },
                            t('errors.remove'),
                          ),
                    ),
                  ),
                  editing
                    ? h(
                        'div',
                        { className: 'gk-panel', style: { marginTop: 8 } },
                        h(QuestionForm, {
                          modules: state.modules,
                          frameworks: state.frameworks,
                          materials: state.materials,
                          initial: question,
                          onDone: (next) => {
                            setEditingId(null)
                            onDone(next)
                          },
                          onCancel: () => setEditingId(null),
                          t,
                        }),
                      )
                    : null,
                )
              }),
            ),
        h(
          'section',
          { className: 'gk-card', style: { order: 3, marginTop: 16 } },
          h('div', { className: 'gk-row' }, h('h2', { className: 'gk-h' }, t('errors.title'))),
          h(
            'div',
            { className: 'gk-panel' },
            h(QuestionForm, {
              modules: state.modules,
              frameworks: state.frameworks,
              materials: state.materials,
              onDone,
              t,
            }),
          ),
        ),
      )
    }
    /** Per-field badge: ● filled / ○ empty, then who writes it. */
    function FieldBadge({ value, tag }) {
      const filled = String(value ?? '').trim() !== ''
      return h(
        'span',
        { className: 'gk-tag', 'data-hit': filled, style: { marginLeft: 6, fontSize: 10, opacity: filled ? 1 : 0.6 } },
        `${filled ? '●' : '○'}${tag === undefined ? '' : ` ${tag}`}`,
      )
    }

    function Field({ label, value, onChange, placeholder, tag, type, note }) {
      return h(
        'label',
        { className: 'gk-field' },
        h('span', { className: 'gk-label' }, label, h(FieldBadge, { value, tag })),
        h('input', {
          className: 'gk-input',
          value,
          placeholder,
          type: type ?? 'text',
          onChange: (event) => onChange(event.target.value),
        }),
        note === undefined ? null : h('div', { className: 'gk-ai-fix' }, note),
      )
    }

    function TextField({ label, value, onChange, placeholder, rows, tag, note }) {
      return h(
        'label',
        { className: 'gk-field' },
        h('span', { className: 'gk-label' }, label, h(FieldBadge, { value, tag })),
        h('textarea', {
          className: 'gk-area',
          value,
          placeholder,
          rows: rows ?? 3,
          onChange: (event) => onChange(event.target.value),
        }),
        note === undefined ? null : h('div', { className: 'gk-ai-fix' }, note),
      )
    }

    /* ------------------------------------------------------- breakdown form */
    // How each built-in field renders. Custom fields are always a 2-row area.
    const ONE_LINE_FIELDS = new Set(['keywords', 'thesis', 'evidence', 'methods'])
    const FIELD_ROWS = { summary: 2, why: 2, quotes: 3, points: 3, opening: 2, closing: 2, recall: 4 }
    const FIELD_PLACEHOLDER = {
      keywords: '基层治理, 减负, 考核',
      evidence: '事例 / 数据 / 政策',
      methods: '举例 / 对比 / 引用',
    }
    const FIELD_TAG = { summary: 'tag.draft', quotes: 'tag.candidate' }

    /** The live field list from the host, with a fallback for older builds. */
    const fieldList = (fields) =>
      (fields ?? []).length > 0
        ? fields
        : GRADE_FIELD_IDS.map((id) => ({ id, label: '', kind: 'builtin', defaultLabel: '' }))

    /**
     * A field's display name: the shipped hint label until the user renames it,
     * after that exactly what they typed.
     */
    const fieldLabel = (field, t) =>
      field.kind === 'builtin' && (field.label === '' || field.label === field.defaultLabel)
        ? t(`mat.${field.id}`)
        : field.label || t(`gf.${field.id}`)

    /**
     * Rename / reorder / add / remove the breakdown sub-fields. Saved on the
     * host in state/settings.json. Built-ins can only be renamed: the event log
     * keys their values by id and article.save still requires some of them.
     */
    function FieldsConfig({ fields, onDone, t }) {
      const [list, setList] = React.useState(
        (fields ?? []).map((field) => ({
          id: field.id,
          label: field.label,
          kind: field.kind,
          defaultLabel: field.defaultLabel ?? '',
        })),
      )
      const [busy, setBusy] = React.useState(false)
      const [note, setNote] = React.useState(null)

      const setLabel = (index, label) =>
        setList((current) => current.map((field, at) => (at === index ? { ...field, label } : field)))

      const move = (index, delta) =>
        setList((current) => {
          const to = index + delta
          if (to < 0 || to >= current.length) return current
          const next = [...current]
          const moved = next[index]
          next[index] = next[to]
          next[to] = moved
          return next
        })

      const add = () =>
        setList((current) =>
          current.length >= 24
            ? current
            : [...current, { id: `cf_${Math.random().toString(36).slice(2, 8)}`, label: '', kind: 'custom', defaultLabel: '' }],
        )

      const save = async () => {
        if (list.length === 0) {
          setNote({ ok: false, text: t('bd.labelRequired') })
          return
        }
        const cleaned = list.map((field) => ({ id: field.id, label: field.label.trim() }))
        if (cleaned.some((field) => field.label === '')) {
          setNote({ ok: false, text: t('bd.labelRequired') })
          return
        }
        const seen = new Set()
        for (const field of cleaned) {
          if (seen.has(field.label)) {
            setNote({ ok: false, text: t('bd.labelExists') })
            return
          }
          seen.add(field.label)
        }
        setBusy(true)
        setNote(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'fields.save', fields: cleaned })
          setNote({ ok: true, text: t('bd.saved') })
          onDone(payload.state)
        } catch (caught) {
          const code = caught.code || ''
          setNote({
            ok: false,
            text: t('bd.fail', {
              why:
                code === 'field-label-exists'
                  ? t('bd.labelExists')
                  : code === 'field-label-required'
                    ? t('bd.labelRequired')
                    : code === 'field-builtin-missing'
                      ? t('bd.builtinMissing')
                      : code === 'field-limit'
                        ? t('bd.limit')
                        : code || 'http',
            }),
          })
        } finally {
          setBusy(false)
        }
      }

      return h(
        'div',
        null,
        h('p', { className: 'gk-h', style: { marginTop: 12 } }, t('bd.title')),
        h('p', { className: 'gk-kv', style: { marginTop: 4, lineHeight: 1.55 } }, t('bd.hint')),
        h(
          'div',
          { style: { marginTop: 8 } },
          list.map((field, index) =>
            h(
              'div',
              { key: field.id, style: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 } },
              h('input', {
                className: 'gk-input',
                value: field.label,
                maxLength: 20,
                placeholder: field.defaultLabel || t('bd.newLabel'),
                onChange: (event) => setLabel(index, event.target.value),
                style: { flex: '1 1 0', height: 28 },
              }),
              h(
                'span',
                { className: 'gk-tag', style: { fontSize: 10, opacity: 0.85 } },
                field.kind === 'builtin' ? t('bd.builtin') : t('bd.custom'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gk-btn',
                  title: t('bd.up'),
                  disabled: busy || index === 0,
                  onClick: () => move(index, -1),
                },
                '↑',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gk-btn',
                  title: t('bd.down'),
                  disabled: busy || index === list.length - 1,
                  onClick: () => move(index, 1),
                },
                '↓',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gk-btn',
                  title: t('bd.remove'),
                  style: { color: 'var(--dsw-alias-state-error-primary)' },
                  disabled: busy || list.length <= 1,
                  onClick: () => setList((current) => current.filter((entry, at) => at !== index)),
                },
                '×',
              ),
            ),
          ),
        ),
        h(
          'div',
          { className: 'gk-actions', style: { marginTop: 6 } },
          h(
            'button',
            { type: 'button', className: 'gk-btn gk-btn--ghost', disabled: busy || list.length >= 24, onClick: add },
            t('bd.add'),
          ),
        ),
        note === null
          ? null
          : h(
              'div',
              { className: 'gk-note', style: note.ok ? undefined : { color: 'var(--dsw-alias-state-error-primary)' } },
              note.text,
            ),
        h(
          'div',
          { className: 'gk-actions' },
          h('button', { type: 'button', className: 'gk-btn gk-btn--dark', disabled: busy, onClick: save }, busy ? t('saving') : t('bd.save')),
        ),
      )
    }

    function warningOf(meta, t) {
      if (!meta || !meta.warning) return null
      if (meta.warning === 'no-text-layer') return t('mat.warnNoText')
      if (meta.warning === 'python-missing') return t('mat.warnNoPython')
      return t('mat.warnFailed', { detail: meta.warning })
    }

    /**
     * Which breakdown fields reach the model, and which model. Stored on the
     * host in state/settings.json; the model list comes from the DSH catalog.
     */
    function GradeConfig({ grade, fields: defs, onDone, t }) {
      const [choice, setChoice] = React.useState(
        grade?.provider && grade?.model ? `${grade.provider}|${grade.model}` : '',
      )
      const [style, setStyle] = React.useState(grade?.style ?? 'standard')
      const [models, setModels] = React.useState(null)
      const [modelErrors, setModelErrors] = React.useState([])
      const [busy, setBusy] = React.useState(false)
      const [note, setNote] = React.useState(null)

      React.useEffect(() => {
        let alive = true
        call('GET', `${API}/models`)
          .then((payload) => {
            if (!alive) return
            setModels(payload.models ?? [])
            setModelErrors(Array.isArray(payload.errors) ? payload.errors : [])
          })
          .catch(() => {
            if (alive) setModels([])
          })
        return () => {
          alive = false
        }
      }, [])

      const save = async () => {
        const [provider, model] = choice === '' ? ['', ''] : choice.split('|')
        setBusy(true)
        setNote(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'grade.config.save',
            provider: provider ?? '',
            model: model ?? '',
            style,
          })
          setNote({ ok: true, text: t('grade.saved') })
          onDone(payload.state)
        } catch {
          setNote({ ok: false, text: t('errorSave') })
        } finally {
          setBusy(false)
        }
      }

      const optionLabel = (entry) => `${entry.name} · ${entry.provider}`
      const known = (models ?? []).some((entry) => `${entry.provider}|${entry.id}` === choice)
      const savedMissing = choice !== '' && models !== null && !known

      return h(
        'div',
        null,
        h('p', { className: 'gk-h', style: { marginTop: 12 } }, t('grade.title')),
        h(
          'label',
          { className: 'gk-field' },
          h('span', { className: 'gk-label' }, t('grade.model')),
          models === null
            ? h('p', { className: 'gk-kv' }, t('grade.modelLoading'))
            : models.length === 0
              ? h(
                  'p',
                  { className: 'gk-kv gk-kv--bad' },
                  modelErrors.length === 0
                    ? t('grade.modelEmpty')
                    : `${t('grade.modelEmpty')} · ${modelErrors.slice(0, 2).join(' · ')}`,
                )
              : h(
                  'select',
                  { className: 'gk-select', value: choice, onChange: (event) => setChoice(event.target.value) },
                  h('option', { value: '' }, t('grade.pick')),
                  savedMissing
                    ? h('option', { value: choice }, `${grade.model} · ${grade.provider} · ${t('grade.modelSaved')}`)
                    : null,
                  models.map((entry) =>
                    h('option', { key: `${entry.provider}|${entry.id}`, value: `${entry.provider}|${entry.id}` }, optionLabel(entry)),
                  ),
                ),
        ),
        h(
          'label',
          { className: 'gk-field' },
          h('span', { className: 'gk-label' }, t('grade.style')),
          h(
            'select',
            { className: 'gk-select', value: style, onChange: (event) => setStyle(event.target.value) },
            h('option', { value: 'strict' }, t('grade.styleStrict')),
            h('option', { value: 'standard' }, t('grade.styleStandard')),
            h('option', { value: 'encouraging' }, t('grade.styleEncouraging')),
          ),
        ),
        h('p', { className: 'gk-kv', style: { marginTop: 6 } }, t('grade.styleHint')),
        note === null
          ? null
          : h(
              'div',
              { className: 'gk-note', style: note.ok ? undefined : { color: 'var(--dsw-alias-state-error-primary)' } },
              note.text,
            ),
        h(
          'div',
          { className: 'gk-actions' },
          h(
            'button',
            { type: 'button', className: 'gk-btn gk-btn--dark', disabled: busy, onClick: save },
            busy ? t('saving') : t('grade.save'),
          ),
        ),
      )
    }
    function ArticleEditor({ material, text, truncated, frameworks, topics, grade, fields, modules, display, explain, initialOpen, onDone, onClose, onReload, t }) {
      const [form, setForm] = React.useState({
        title: material.title || material.name,
        source: material.source || '',
        topic: material.topic || material.auto?.topic || '',
        frameworkId: material.frameworkId || '',
        keywords: (material.keywords || []).join(', '),
        summary: material.summary || material.auto?.summary || '',
        why: material.why || '',
        quotes: (material.quotes || []).join('\n') || (material.auto?.quotes || []).join('\n'),
        thesis: material.thesis || '',
        points: material.points || '',
        evidence: material.evidence || '',
        methods: material.methods || '',
        opening: material.opening || '',
        closing: material.closing || '',
        // Restore what was saved: a short recall must not look erased on reopen.
        recall: material.recall || '',
        // User-defined sub-fields, keyed by `cf_…` id.
        custom: { ...(material.custom ?? {}) },
        // 申论五类的作答，键是 summary / view / comment / advice / essay。
        examAnswers: { ...(material.examAnswers ?? {}) },
        // 「我的理解与结构」。
        reading: material.reading ?? '',
      })
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [saved, setSaved] = React.useState(null)
      const [open, setOpen] = React.useState(initialOpen !== false)
      const [leftWidth, setLeftWidth] = React.useState(46)
      const [grading, setGrading] = React.useState(false)
      const [gradingKind, setGradingKind] = React.useState('')
      const [expertizingKind, setExpertizingKind] = React.useState('')
      const [speakingKind, setSpeakingKind] = React.useState('')
      const [activeRole, setActiveRole] = React.useState({})
      const [feedbackCollapsed, setFeedbackCollapsed] = React.useState({})
      const [loggedKinds, setLoggedKinds] = React.useState({})
      const [examGenerating, setExamGenerating] = React.useState(false)
      const [readingReviewing, setReadingReviewing] = React.useState(false)
      const [readingCollapsed, setReadingCollapsed] = React.useState(material.readingReviewCollapsed !== false)
      const [readingError, setReadingError] = React.useState(null)
      const [showSettings, setShowSettings] = React.useState(false)
      const [font, setFont] = React.useState(display?.font ?? lastFont)
      const [fontSize, setFontSize] = React.useState(display?.size ?? lastSize)
      const [feedbackSize, setFeedbackSize] = React.useState(display?.feedbackSize ?? lastFeedbackSize)
      const [displaySaving, setDisplaySaving] = React.useState(false)

      /** 原文: show/hide the article inside the fixed left column. */
      const toggleText = () => setOpen((value) => !value)

      const pickDisplay = async (nextFont, nextSize, nextFeedbackSize) => {
        const previousFont = font
        const previousSize = fontSize
        const previousFeedbackSize = feedbackSize
        setFont(nextFont)
        setFontSize(nextSize)
        setFeedbackSize(nextFeedbackSize)
        lastFont = nextFont
        lastSize = nextSize
        lastFeedbackSize = nextFeedbackSize
        setDisplaySaving(true)
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'display.save',
            font: nextFont,
            size: nextSize,
            feedbackSize: nextFeedbackSize,
          })
          onDone(payload.state)
        } catch (caught) {
          setFont(previousFont)
          setFontSize(previousSize)
          setFeedbackSize(previousFeedbackSize)
          lastFont = previousFont
          lastSize = previousSize
          lastFeedbackSize = previousFeedbackSize
          setError(caught.code === 'network' ? t('error.network') : t('errorSave'))
        } finally {
          setDisplaySaving(false)
        }
      }

      const startDrag = (event) => {
        event.preventDefault()
        const container = event.currentTarget.parentElement
        if (container === null) return
        const move = (moveEvent) => {
          const rect = container.getBoundingClientRect()
          const pct = ((moveEvent.clientX - rect.left) / rect.width) * 100
          setLeftWidth(Math.min(78, Math.max(22, pct)))
        }
        const stop = () => {
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', stop)
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', stop)
      }
      const set = (key) => (value) => setForm((current) => ({ ...current, [key]: value }))
      const setCustom = (id, value) =>
        setForm((current) => ({ ...current, custom: { ...current.custom, [id]: value } }))

      const save = async () => {
        setBusy(true)
        setError(null)
        setSaved(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'article.save',
            materialId: material.id,
            title: form.title,
            source: form.source,
            topic: form.topic,
            frameworkId: form.frameworkId === '' ? null : form.frameworkId,
            keywords: form.keywords,
            summary: form.summary,
            why: form.why,
            quotes: form.quotes.split('\n').map((line) => line.trim()).filter((line) => line !== ''),
            thesis: form.thesis,
            points: form.points,
            evidence: form.evidence,
            methods: form.methods,
            opening: form.opening,
            closing: form.closing,
            recall: form.recall,
            // Custom sub-fields travel as an id → text map, not as top-level keys.
            custom: form.custom,
            // 真题五类的作答，按 kind 存。
            examAnswers: form.examAnswers,
            // 「我的理解与结构」。
            reading: form.reading,
          })
          // The save always succeeds; the check only says whether the recall
          // counts. Keep the whole check so the note can name what is missing.
          setSaved(payload.check)
          onDone(payload.state)
          return true
        } catch (caught) {
          const code = caught.code || ''
          setError(
            code === 'network'
              ? t('error.network')
              : code === 'summary-required'
                ? t('mat.summary')
                : code === 'why-required'
                  ? t('mat.why')
                  : code === 'quotes-required'
                    ? t('mat.quotes')
                    : code === 'keywords-required'
                      ? t('mat.keywords')
                      : t('errorSave'),
          )
          return false
        } finally {
          setBusy(false)
        }
      }

      /** 「关闭」= 先保存，成功再关；保存失败就留在页面上。 */
      const saveAndClose = async () => {
        const ok = await save()
        if (ok === true) onClose()
      }

      const refresh = async () => {
        setBusy(true)
        setError(null)
        try {
          const payload = await call('POST', API + '/action', { type: 'material.refresh', materialId: material.id })
          onDone(payload.state)
          // The list state carries only metadata: re-read the body so the
          // left pane shows the text that was just re-parsed.
          if (typeof onReload === 'function') await onReload()
        } catch (caught) {
          setError(caught.code === 'no-source' ? t('mat.noSource') : t('errorSave'))
        } finally {
          setBusy(false)
        }
      }

      const generateExam = async () => {
        setExamGenerating(true)
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'exam.generate', materialId: material.id })
          onDone(payload.state)
        } catch (caught) {
          const code = caught.code ?? ''
          setError(
            code === 'model-not-configured'
              ? t('exam.modelMissing')
              : code === 'no-text'
                ? t('exam.noText')
                : code === 'model-bad-response'
                  ? t('exam.badResponse')
                  : t('exam.failed', { why: code || 'http' }),
          )
        } finally {
          setExamGenerating(false)
        }
      }

      const reviewReading = async () => {
        setReadingError(null)
        setError(null)
        if (form.reading.trim().length < 20) {
          setReadingError(t('reading.required'))
          return
        }
        setReadingReviewing(true)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'reading.review',
            materialId: material.id,
            reading: form.reading,
          })
          onDone(payload.state)
          setReadingCollapsed(false)
        } catch (caught) {
          const code = caught.code ?? ''
          setReadingError(
            code === 'reading-required'
              ? t('reading.required')
              : code === 'model-not-configured'
                ? t('exam.modelMissing')
                : t('reading.failed', { why: code || 'http' }),
          )
        } finally {
          setReadingReviewing(false)
        }
      }

      /** 收起/展开理解核对结果，状态记在宿主数据里。 */
      const toggleReadingCollapsed = async (next) => {
        setReadingError(null)
        setReadingCollapsed(next)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'reading.collapse',
            materialId: material.id,
            collapsed: next,
          })
          onDone(payload.state)
        } catch {
          setReadingCollapsed(!next)
          setReadingError(t('errorSave'))
        }
      }

      const gradeError = (caught) => {
        const code = caught.code ?? ''
        setError(
          code === 'exam-required'
            ? t('exam.required')
            : code === 'answers-required'
              ? t('exam.answersRequired')
              : code === 'model-not-configured'
                ? t('exam.modelMissing')
                : t('exam.gradeFailed', { why: code || 'http' }),
        )
      }

      const gradeExam = async () => {
        setGrading(true)
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'exam.grade',
            materialId: material.id,
            answers: form.examAnswers,
          })
          onDone(payload.state)
          setActiveRole({})
          setFeedbackCollapsed({})
        } catch (caught) {
          gradeError(caught)
        } finally {
          setGrading(false)
        }
      }

      const gradeOne = async (kind) => {
        setGradingKind(kind)
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'exam.grade',
            materialId: material.id,
            answers: form.examAnswers,
            kind,
          })
          onDone(payload.state)
          setActiveRole((current) => ({ ...current, [kind]: 'grader' }))
          setFeedbackCollapsed((current) => ({ ...current, [kind]: false }))
        } catch (caught) {
          gradeError(caught)
        } finally {
          setGradingKind('')
        }
      }

      /** 专家讲评：教方法，不重新打分；和阅卷人的结果分开保存。 */
      const expertOne = async (kind) => {
        setExpertizingKind(kind)
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'exam.expert',
            materialId: material.id,
            answers: form.examAnswers,
            kind,
          })
          onDone(payload.state)
          setActiveRole((current) => ({ ...current, [kind]: 'expert' }))
          setFeedbackCollapsed((current) => ({ ...current, [kind]: false }))
        } catch (caught) {
          const code = caught.code ?? ''
          setError(
            code === 'exam-required'
              ? t('exam.required')
              : code === 'model-not-configured'
                ? t('exam.modelMissing')
                : code === 'no-text'
                  ? t('errorLoad')
                  : t('exam.expertFailed', { why: code || 'http' }),
          )
        } finally {
          setExpertizingKind('')
        }
      }

      /** 朗读用文本：只读专家讲评，按分项串起来。 */
      const expertSpeechText = (expert) => {
        const parts = []
        if (expert.overview) parts.push(`${t('exam.expertOverview')}：${expert.overview}`)
        if ((expert.scorePoints ?? []).length > 0) {
          parts.push(
            `${t('exam.expertPoints')}：${expert.scorePoints
              .map((point) => `${point.point}${point.score > 0 ? `，${point.score} 分` : ''}`)
              .join('；')}`,
          )
        }
        if (expert.approach) parts.push(`${t('exam.expertApproach')}：${expert.approach}`)
        if ((expert.steps ?? []).length > 0) {
          parts.push(`${t('exam.expertSteps')}：${expert.steps.map((step, index) => `${index + 1}，${step}`).join('；')}`)
        }
        if (expert.outline) parts.push(`${t('exam.expertOutline')}：${expert.outline}`)
        if (expert.diagnosis) parts.push(`${t('exam.expertDiagnosis')}：${expert.diagnosis}`)
        if (expert.practice) parts.push(`${t('exam.expertPractice')}：${expert.practice}`)
        return parts.join('。')
      }

      const speakExpert = (kind, expert) => {
        if (
          typeof window === 'undefined' ||
          !('speechSynthesis' in window) ||
          typeof window.SpeechSynthesisUtterance === 'undefined'
        ) {
          setError(t('exam.readUnsupported'))
          return
        }
        const synth = window.speechSynthesis
        if (speakingKind === kind) {
          synth.cancel()
          setSpeakingKind('')
          return
        }
        const text = expertSpeechText(expert)
        if (text === '') return
        synth.cancel()
        const utterance = new window.SpeechSynthesisUtterance(text)
        utterance.lang = 'zh-CN'
        utterance.rate = 1
        utterance.onend = () => setSpeakingKind((current) => (current === kind ? '' : current))
        utterance.onerror = () => setSpeakingKind((current) => (current === kind ? '' : current))
        synth.speak(utterance)
        setSpeakingKind(kind)
      }

      /** 朗读时离开文章，停止声音。 */
      React.useEffect(
        () => () => {
          if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel()
        },
        [],
      )

      /** 把这篇文章的这道题（含我的作答和 AI 批改）记进错题，来源就是这篇文章。 */
      const logExamToErrors = async (spec, question) => {
        if (question === undefined) return
        const moduleEntry = (modules ?? []).find((entry) => entry.module === '申论')
        const skills = moduleEntry?.skills ?? []
        const wanted = {
          summary: '要点遗漏',
          view: '结构松散',
          comment: '语言口语化',
          advice: '对策不落地',
          essay: '结构松散',
        }[spec.kind] ?? ''
        const skill = skills.includes(wanted) ? wanted : (skills[0] ?? '')
        if (skill === '') {
          setError(t('exam.logFailed'))
          return
        }
        const graded = material.examGrade?.items?.[spec.kind]
        const requirementsText = (question.requirements ?? []).join('\n')
        const fullStem = `【${t(spec.label)}】\n${question.stem}${requirementsText === '' ? '' : `\n${requirementsText}`}`
        setLoggedKinds((current) => ({ ...current, [spec.kind]: 'saving' }))
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'question.add',
            module: '申论',
            skill,
            stem: fullStem,
            materialId: material.id,
            answer: '',
            userAnswer:
              material.examGrade?.answers?.[spec.kind] ?? form.examAnswers[spec.kind] ?? '',
            aiScore: graded?.score ?? 0,
            aiTotal: spec.score,
            aiComment: graded?.comment ?? '',
            aiFix: graded?.fix ?? '',
            aiHits: graded?.hits ?? [],
            aiMisses: graded?.misses ?? [],
          })
          setLoggedKinds((current) => ({ ...current, [spec.kind]: 'done' }))
          onDone(payload.state)
        } catch (caught) {
          setLoggedKinds((current) => ({ ...current, [spec.kind]: '' }))
          setError(caught.code === 'network' ? t('error.network') : t('errorSave'))
        }
      }

      // Saving never "fails" on a weak recall: the note names what is missing.
      const saveNote = (() => {
        if (saved === null) return null
        return saved.queued ? t('mat.savedQueued') : t('mat.savedAlready')
      })()

      /** 一张批改卡：阅卷人 / 专家两个页签；按钮在上面，结果在下面。 */
      const renderFeedbackCard = (spec, question, graded, expert) => {
        if (question === undefined || (graded === undefined && expert === undefined)) return null
        const active = activeRole[spec.kind] ?? (graded !== undefined ? 'grader' : 'expert')
        const collapsed = feedbackCollapsed[spec.kind] === true
        const selectRole = (role) => {
          setActiveRole((current) => ({ ...current, [spec.kind]: role }))
          setFeedbackCollapsed((current) => ({ ...current, [spec.kind]: false }))
        }
        const tab = (role, label) =>
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': active === role,
              onClick: () => selectRole(role),
              style: {
                border: 0,
                cursor: 'pointer',
                font: 'inherit',
                fontSize: 12,
                padding: '2px 10px',
                borderRadius: 6,
                background: active === role ? 'var(--dsw-alias-bg-base)' : 'transparent',
                color: active === role ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
                fontWeight: active === role ? 600 : 400,
              },
            },
            label,
          )
        const graderLabel =
          graded === undefined
            ? t('exam.graderTab')
            : `${t('exam.graderTab')} · ${t('exam.gradeScore', { score: graded.score, total: spec.score })}`
        return h(
          'div',
          { className: 'gk-note gk-exam-note', style: { margin: '8px 0' } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            h(
              'div',
              {
                role: 'tablist',
                style: {
                  display: 'inline-flex',
                  gap: 2,
                  padding: 2,
                  borderRadius: 8,
                  background: 'var(--dsw-alias-bg-layer-2)',
                },
              },
              tab('grader', graderLabel),
              tab('expert', t('exam.expertTab')),
            ),
            h(
              'div',
              { style: { marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' } },
              active === 'grader' && graded !== undefined
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'gk-btn',
                      title: t('exam.logHint'),
                      disabled:
                        busy ||
                        expertizingKind !== '' ||
                        loggedKinds[spec.kind] === 'saving' ||
                        loggedKinds[spec.kind] === 'done' ||
                        String(form.examAnswers[spec.kind] ?? '').trim() === '',
                      onClick: () => logExamToErrors(spec, question),
                    },
                    loggedKinds[spec.kind] === 'done'
                      ? t('exam.logged')
                      : loggedKinds[spec.kind] === 'saving'
                        ? t('saving')
                        : t('exam.logToErrors'),
                  )
                : null,
              active === 'expert' && expert !== undefined
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'gk-btn',
                      onClick: () => speakExpert(spec.kind, expert),
                    },
                    speakingKind === spec.kind ? t('exam.expertStop') : t('exam.expertRead'),
                  )
                : null,
              h(
                'button',
                {
                  type: 'button',
                  className: 'gk-btn',
                  onClick: () =>
                    setFeedbackCollapsed((current) => ({
                      ...current,
                      [spec.kind]: !current[spec.kind],
                    })),
                },
                collapsed ? t('exam.expand') : t('exam.collapse'),
              ),
            ),
          ),
          collapsed
            ? null
            : active === 'grader'
              ? graded === undefined
                ? h('p', { className: 'gk-kv', style: { marginTop: 6 } }, t('exam.graderEmpty'))
                : h(
                    'div',
                    { style: { marginTop: 6 } },
                    (graded.hits ?? []).length === 0
                      ? null
                      : h(
                          'p',
                          { className: 'gk-kv' },
                          h('strong', null, `${t('exam.gradeHits')}：`),
                          graded.hits.join('；'),
                        ),
                    (graded.misses ?? []).length === 0
                      ? null
                      : h(
                          'p',
                          { className: 'gk-kv', style: { color: 'var(--dsw-alias-state-error-primary)' } },
                          h('strong', null, `${t('exam.gradeMisses')}：`),
                          graded.misses.join('；'),
                        ),
                    graded.comment === ''
                      ? null
                      : h(
                          'p',
                          { className: 'gk-kv' },
                          h('strong', null, `${t('exam.gradeComment')}：`),
                          graded.comment,
                        ),
                    graded.fix === ''
                      ? null
                      : h(
                          'p',
                          { className: 'gk-kv' },
                          h('strong', null, `${t('exam.gradeFixLabel')}：`),
                          graded.fix,
                        ),
                  )
              : expert === undefined
                ? h('p', { className: 'gk-kv', style: { marginTop: 6 } }, t('exam.expertEmpty'))
                : h(
                    'div',
                    { style: { marginTop: 6 } },
                    expert.overview === ''
                      ? null
                      : h(
                          'p',
                          { className: 'gk-kv' },
                          h('strong', null, `${t('exam.expertOverview')}：`),
                          expert.overview,
                        ),
                    (expert.scorePoints ?? []).length === 0
                      ? null
                      : h(
                          'div',
                          { style: { marginTop: 4 } },
                          h(
                            'p',
                            { className: 'gk-label', style: { margin: '4px 0 2px' } },
                            t('exam.expertPoints'),
                          ),
                          expert.scorePoints.map((point, index) =>
                            h(
                              'p',
                              { key: index, className: 'gk-kv', style: { margin: '1px 0' } },
                              `${index + 1}. ${point.point}${point.score > 0 ? `（${point.score} 分）` : ''}`,
                            ),
                          ),
                        ),
                    expert.approach === ''
                      ? null
                      : h(
                          'p',
                          { className: 'gk-kv', style: { marginTop: 6 } },
                          h('strong', null, `${t('exam.expertApproach')}：`),
                          expert.approach,
                        ),
                    (expert.steps ?? []).length === 0
                      ? null
                      : h(
                          'div',
                          { style: { marginTop: 4 } },
                          h(
                            'p',
                            { className: 'gk-label', style: { margin: '4px 0 2px' } },
                            t('exam.expertSteps'),
                          ),
                          expert.steps.map((step, index) =>
                            h(
                              'p',
                              { key: index, className: 'gk-kv', style: { margin: '1px 0' } },
                              `${index + 1}. ${step}`,
                            ),
                          ),
                        ),
                    expert.outline === ''
                      ? null
                      : h(
                          'p',
                          { className: 'gk-kv', style: { whiteSpace: 'pre-wrap', marginTop: 6 } },
                          h('strong', null, `${t('exam.expertOutline')}：`),
                          '\n',
                          expert.outline,
                        ),
                    expert.diagnosis === ''
                      ? null
                      : h(
                          'p',
                          { className: 'gk-kv', style: { marginTop: 6 } },
                          h('strong', null, `${t('exam.expertDiagnosis')}：`),
                          expert.diagnosis,
                        ),
                    expert.practice === ''
                      ? null
                      : h(
                          'p',
                          { className: 'gk-kv', style: { marginTop: 6 } },
                          h('strong', null, `${t('exam.expertPractice')}：`),
                          expert.practice,
                        ),
                  ),
        )
      }

      return h(
        'div',
        { className: 'gk-card', style: { marginBottom: 12, '--gk-feedback-size': FEEDBACK_SIZES[feedbackSize] ?? FEEDBACK_SIZES.medium } },
        h(
          'div',
          { className: 'gk-row', style: { flexWrap: 'wrap' } },
          h(
            'div',
            { className: 'gk-main' },
            h('h2', { className: 'gk-h' }, material.name),
            h('p', { className: 'gk-meta' },
              `${t('mat.chars', { n: material.chars })}` +
                (material.pages ? ` · ${t('mat.pages', { n: material.pages })}` : '')),
            warningOf(material, t) === null
              ? null
              : h('p', { className: 'gk-hint', style: { color: 'var(--dsw-alias-state-error-primary)' } }, warningOf(material, t)),
          ),
          h('button', { type: 'button', className: 'gk-btn', disabled: busy, onClick: refresh }, t('mat.refresh')),
          h(
            'button',
            {
              type: 'button',
              className: 'gk-btn',
              onClick: toggleText,
              'aria-pressed': open,
              title: open ? t('mat.textHintHide') : t('mat.textHintShow'),
            },
            t('mat.text'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'gk-btn gk-btn--solid',
              disabled: busy || examGenerating,
              onClick: generateExam,
            },
            examGenerating
              ? t('exam.generating')
              : material.exam
                ? t('exam.regenerate')
                : t('exam.generate'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'gk-btn',
              disabled: busy || examGenerating || grading || gradingKind !== '' || expertizingKind !== '',
              onClick: gradeExam,
            },
            grading ? t('exam.grading') : t('exam.grade'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'gk-btn gk-btn--dark',
              'aria-expanded': showSettings,
              onClick: () => setShowSettings((value) => !value),
            },
            t('cfg.open'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'gk-btn gk-btn--solid',
              style: { marginLeft: 'auto' },
              disabled: busy,
              onClick: save,
            },
            t('mat.saveOutline'),
          ),
          h(
            'button',
            { type: 'button', className: 'gk-btn gk-btn--ghost', disabled: busy, onClick: saveAndClose },
            t('mat.closeEditor'),
          ),
        ),
        // 设置：阅读显示（字体/字号）走宿主设置，和模型批改分开。
        showSettings
          ? h(
              'div',
              { className: 'gk-panel' },
              h('p', { className: 'gk-h', style: { marginTop: 12 } }, t('mat.displayTitle')),
              h(
                'label',
                { className: 'gk-field' },
                h('span', { className: 'gk-label' }, t('mat.font')),
                h(
                  'select',
                  {
                    className: 'gk-select',
                    value: font,
                    disabled: displaySaving,
                    onChange: (event) => pickDisplay(event.target.value, fontSize, feedbackSize),
                  },
                  h('option', { value: 'serif' }, t('mat.fontSerif')),
                  h('option', { value: 'fangsong' }, t('mat.fontFangsong')),
                  h('option', { value: 'sans' }, t('mat.fontSans')),
                ),
              ),
              h(
                'label',
                { className: 'gk-field' },
                h('span', { className: 'gk-label' }, t('mat.fontSize')),
                h(
                  'select',
                  {
                    className: 'gk-select',
                    value: fontSize,
                    disabled: displaySaving,
                    onChange: (event) => pickDisplay(font, event.target.value, feedbackSize),
                  },
                  h('option', { value: 'wu' }, t('mat.fontSizeWu')),
                  h('option', { value: 'xiaosi' }, t('mat.fontSizeXiaosi')),
                  h('option', { value: 'si' }, t('mat.fontSizeSi')),
                  h('option', { value: 'xiaosan' }, t('mat.fontSizeXiaosan')),
                  h('option', { value: 'san' }, t('mat.fontSizeSan')),
                ),
              ),
              h(
                'label',
                { className: 'gk-field' },
                h('span', { className: 'gk-label' }, t('mat.feedbackSize')),
                h(
                  'select',
                  {
                    className: 'gk-select',
                    value: feedbackSize,
                    disabled: displaySaving,
                    onChange: (event) => pickDisplay(font, fontSize, event.target.value),
                  },
                  h('option', { value: 'small' }, t('mat.feedbackSmall')),
                  h('option', { value: 'medium' }, t('mat.feedbackMedium')),
                  h('option', { value: 'large' }, t('mat.feedbackLarge')),
                  h('option', { value: 'xlarge' }, t('mat.feedbackXlarge')),
                ),
              ),
              h('p', { className: 'gk-kv', style: { marginTop: 6 } }, t('mat.displayHint')),
              h('p', { className: 'gk-kv', style: { marginTop: 4 } }, t('mat.feedbackHint')),
              h(GradeConfig, { grade, fields, onDone, t }),
            )
          : null,
        h(
          'div',
          { className: 'gk-split' },
          // The two columns are always there; 原文 only shows/hides the text
          // inside the left one, so the layout never jumps.
          h(
            'div',
            { className: 'gk-split-left', style: { flex: `0 0 ${leftWidth}%`, width: `${leftWidth}%` } },
            open
              ? h(
                  'div',
                  {
                    className: 'gk-article',
                    style: {
                      fontFamily: FONT_STACKS[font] ?? FONT_STACKS.serif,
                      fontSize: FONT_SIZES[fontSize] ?? FONT_SIZES.wu,
                    },
                  },
                  text === '' ? t('mat.loading') : articleLinesOf(text),
                )
              : h('p', { className: 'gk-kv', style: { margin: '6px 0 0' } }, t('mat.textHidden')),
            open && truncated ? h('p', { className: 'gk-kv' }, t('mat.truncated')) : null,
          ),
          h('div', { className: 'gk-split-handle', onMouseDown: startDrag, title: '拖动调宽' }),
          h(
            'div',
            { className: 'gk-panel gk-split-right' },
          h(
            'label',
            { className: 'gk-field', style: { display: 'inline-block', width: '48%', marginRight: '4%' } },
              
            h('span', { className: 'gk-label' }, t('mat.topic')),
            h(
              'select',
              { className: 'gk-select', value: form.topic, onChange: (event) => set('topic')(event.target.value) },
              h('option', { value: '' }, '—'),
              (topics ?? []).map((topic) => h('option', { key: topic, value: topic }, topic)),
            ),
          ),
          // 六大块的第 1 块：先写自己的理解与结构，再让 AI 核对。
          h(
            'div',
            { className: 'gk-panel', style: { marginTop: 12 } },
            h('p', { className: 'gk-label' }, t('reading.title')),
            h('textarea', {
              className: 'gk-area',
              rows: 4,
              value: form.reading,
              placeholder: t('reading.placeholder'),
              onChange: (event) => setForm((current) => ({ ...current, reading: event.target.value })),
            }),
            h(
              'div',
              { className: 'gk-actions' },
              h(
                'button',
                { type: 'button', className: 'gk-btn', disabled: busy || readingReviewing, onClick: reviewReading },
                readingReviewing ? t('reading.reviewing') : t('reading.review'),
              ),
            ),
            readingReviewing
              ? h(
                  'div',
                  { className: 'gk-note', style: { marginTop: 8 } },
                  h('p', { className: 'gk-label' }, t('reading.processing')),
                  h('p', { className: 'gk-kv' }, t('reading.processingHint')),
                )
              : null,
            readingError === null
              ? null
              : h('p', { className: 'gk-error', role: 'alert', style: { marginTop: 8 } }, readingError),
            material.readingReview === null || material.readingReview === undefined
              ? null
              : h(
                  'div',
                  { style: { marginTop: 8 } },
                  h(
                    'div',
                    { className: 'gk-actions', style: { marginTop: 0 } },
                    h('span', { className: 'gk-label', style: { margin: 0 } }, t('reading.record')),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'gk-btn',
                        onClick: () => toggleReadingCollapsed(!readingCollapsed),
                      },
                      readingCollapsed ? t('reading.expand') : t('reading.collapse'),
                    ),
                  ),
                  readingCollapsed
                    ? null
                    : h(
                        'div',
                        { className: 'gk-note gk-exam-note', style: { marginTop: 6 } },
                        h('p', { className: 'gk-label' }, t('reading.verdict', { verdict: material.readingReview.verdict })),
                        (material.readingReview.hits ?? []).length === 0
                          ? null
                          : h('p', { className: 'gk-kv' }, `${t('reading.hits')}：${material.readingReview.hits.join('；')}`),
                        (material.readingReview.misses ?? []).length === 0
                          ? null
                          : h(
                              'p',
                              { className: 'gk-kv', style: { color: 'var(--dsw-alias-state-error-primary)' } },
                              `${t('reading.misses')}：${material.readingReview.misses.join('；')}`,
                            ),
                        material.readingReview.corrected === ''
                          ? null
                          : h(
                              'p',
                              { className: 'gk-kv', style: { whiteSpace: 'pre-wrap', marginTop: 6 } },
                              `${t('reading.corrected')}：\n${material.readingReview.corrected}`,
                            ),
                      ),
                ),
          ),
          // 拆解主体：AI 按真卷的 5 种作答要求出题，每类一个作答框。
          material.exam?.model
            ? h('p', { className: 'gk-kv', style: { margin: '4px 0 8px' } }, material.exam.model)
            : null,
          material.exam
            ? null
            : h('p', { className: 'gk-kv', style: { margin: '4px 0 8px' } }, t('exam.hint')),
          EXAM_KINDS.map((spec) => {
            const question = (material.exam?.questions ?? []).find((item) => item.kind === spec.kind)
            const graded = material.examGrade?.items?.[spec.kind]
            const expert = material.examExpert?.items?.[spec.kind]
            return h(
              'div',
              { key: spec.kind, className: 'gk-panel', style: { marginTop: 10 } },
              h('p', { className: 'gk-label' }, `${t(spec.label)} · ${spec.score} 分 · ${spec.chars} 字`),
              question === undefined
                ? h('p', { className: 'gk-hint' }, t('exam.notGenerated'))
                : h(
                    'div',
                    null,
                    h(
                      'p',
                      { className: 'gk-item-stem', style: { margin: '4px 0 6px', WebkitLineClamp: 0 } },
                      question.stem,
                    ),
                    (question.requirements ?? []).length === 0
                      ? null
                      : h(
                          'ol',
                          { className: 'gk-points', style: { margin: '0 0 8px', paddingLeft: 20 } },
                          question.requirements.map((line, index) => h('li', { key: index }, line)),
                        ),
                  ),
              h('textarea', {
                className: 'gk-area',
                rows: 5,
                value: form.examAnswers[spec.kind] ?? '',
                placeholder: t('exam.answerPlaceholder'),
                onChange: (event) =>
                  setForm((current) => ({
                    ...current,
                    examAnswers: { ...current.examAnswers, [spec.kind]: event.target.value },
                  })),
              }),
              question === undefined
                ? null
                : h(
                    'div',
                    { className: 'gk-actions', style: { marginTop: 6 } },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'gk-btn',
                        disabled:
                          busy ||
                          grading ||
                          gradingKind !== '' ||
                          expertizingKind !== '' ||
                          String(form.examAnswers[spec.kind] ?? '').trim() === '',
                        onClick: () => gradeOne(spec.kind),
                      },
                      gradingKind === spec.kind ? t('exam.grading') : t('exam.gradeOne'),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'gk-btn',
                        disabled:
                          busy ||
                          grading ||
                          gradingKind !== '' ||
                          expertizingKind !== '',
                        onClick: () => expertOne(spec.kind),
                      },
                      expertizingKind === spec.kind ? t('exam.expertizing') : t('exam.expertOne'),
                    ),
                  ),
              renderFeedbackCard(spec, question, graded, expert),
            )
          }),
          material.examGrade === null || material.examGrade === undefined
            ? null
            : h(
                'div',
                { className: 'gk-note gk-exam-note', style: { marginTop: 10 } },
                h(
                  'p',
                  { className: 'gk-label' },
                  t('exam.gradeTotal', {
                    score: EXAM_KINDS.reduce(
                      (sum, spec) => sum + (material.examGrade.items?.[spec.kind]?.score ?? 0),
                      0,
                    ),
                  }),
                ),
                material.examGrade.overall === ''
                  ? null
                  : h(
                      'p',
                      { className: 'gk-kv' },
                      h('strong', null, `${t('exam.gradeOverallLabel')}：`),
                      material.examGrade.overall,
                    ),
              ),
          error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
          saveNote === null ? null : h('div', { className: 'gk-note' }, saveNote),
          ),
        ),
      )
    }

    function PullTools({ sources, onDone, t, topicsButton, uploadButton, showImport = true, showSources = true }) {
      const [busy, setBusy] = React.useState('')
      const [message, setMessage] = React.useState(null)
      const [exams, setExams] = React.useState(null)
      const [selected, setSelected] = React.useState('')
      const [adding, setAdding] = React.useState(false)
      const [managing, setManaging] = React.useState(false)
      const [drafts, setDrafts] = React.useState({})
      const [draft, setDraft] = React.useState({ label: '', url: '', limit: '8' })

      const fail = (caught) =>
        setMessage({
          ok: false,
          text:
            caught.code === 'duplicate'
              ? t('mat.duplicate', { name: caught.name ?? '' })
              : caught.code === 'bad-url'
                ? t('src.badUrl')
                : caught.code === 'source-exists'
                  ? t('src.exists')
                  : caught.code === 'list-page'
                    ? t('mat.pullListPage')
                    : t('mat.pullFail', {
                        why: caught.code === 'network' ? t('mat.pullFailNetwork') : caught.code || `http-${caught.status}`,
                      }),
        })

      const pull = async (source) => {
        setBusy(source.id)
        setMessage(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'source.pull', sourceId: source.id })
          const added = payload.added ?? []
          const limit = Number(source.limit) || 8
          setMessage({
            ok: true,
            text:
              added.length === 0
                ? t('mat.pullNone')
                : added.length === 1
                  ? t('mat.pullOk', { title: added[0].title })
                  : t('mat.pullMany', { n: added.length }) +
                    (added.length >= limit ? ` · ${t('mat.pullMore', { n: limit })}` : ''),
          })
          onDone(payload.state)
        } catch (caught) {
          fail(caught)
        } finally {
          setBusy('')
        }
      }

      const removeSource = async (source) => {
        setBusy(source.id)
        setMessage(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'source.remove', sourceId: source.id })
          onDone(payload.state)
        } catch (caught) {
          fail(caught)
        } finally {
          setBusy('')
        }
      }

      const updateSource = async (source) => {
        const draft = drafts[source.id] ?? { label: source.label, url: source.url ?? '', limit: String(source.limit ?? 8) }
        setBusy(source.id)
        setMessage(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'source.update',
            sourceId: source.id,
            label: draft.label,
            url: draft.url,
            limit: Number(draft.limit) || source.limit,
          })
          onDone(payload.state)
        } catch (caught) {
          fail(caught)
        } finally {
          setBusy('')
        }
      }

      const addSource = async (pullNow) => {
        setBusy('add')
        setMessage(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'source.add',
            label: draft.label,
            url: draft.url,
            limit: Number(draft.limit) || 8,
          })
          setAdding(false)
          setDraft({ label: '', url: '', limit: '8' })
          onDone(payload.state)
          // 「保存并抓取」必须真的抓一次，否则两个按钮没有区别。
          if (pullNow === true && payload.source !== undefined) await pull(payload.source)
        } catch (caught) {
          fail(caught)
        } finally {
          setBusy('')
        }
      }

      const loadExams = async (which) => {
        setBusy('list')
        setMessage(null)
        try {
          const payload = await call('GET', `${API}/exams${which === 'answers' ? '?dir=answers' : ''}`)
          const files = payload.files ?? []
          setExams(files)
          if (files.length > 0) setSelected(files[files.length - 1].path)
          if (files.length === 0) setMessage({ ok: false, text: t('mat.pullNone') })
        } catch (caught) {
          fail(caught)
        } finally {
          setBusy('')
        }
      }

      const importExam = async () => {
        if (selected === '') return
        setBusy('exam')
        setMessage(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'pull.exam', path: selected })
          setMessage({ ok: true, text: t('mat.examOk', { name: payload.meta?.name ?? '' }) })
          onDone(payload.state)
        } catch (caught) {
          fail(caught)
        } finally {
          setBusy('')
        }
      }

      return h(
        'div',
        { style: { marginBottom: 12 } },
        showSources && adding
          ? h(
              'div',
              { className: 'gk-panel', style: { borderTop: 0, paddingTop: 0 } },
              h(Field, {
                label: t('src.label'),
                value: draft.label,
                onChange: (value) => setDraft((current) => ({ ...current, label: value })),
              }),
              h(Field, {
                label: t('src.url'),
                value: draft.url,
                onChange: (value) => setDraft((current) => ({ ...current, url: value })),
                placeholder: 'https://opinion.people.com.cn/n1/2026/1110/',
              }),
              h(Field, {
                label: t('src.limit'),
                value: draft.limit,
                type: 'number',
                onChange: (value) => setDraft((current) => ({ ...current, limit: value })),
              }),
              h(
                'div',
                { className: 'gk-actions' },
                h(
                  'button',
                  { type: 'button', className: 'gk-btn', disabled: busy !== '', onClick: () => addSource(false) },
                  t('src.saveOnly'),
                ),
                h(
                  'button',
                  { type: 'button', className: 'gk-btn gk-btn--solid', disabled: busy !== '', onClick: () => addSource(true) },
                  t('src.save'),
                ),
                h(
                  'button',
                  { type: 'button', className: 'gk-btn gk-btn--ghost', onClick: () => setAdding(false) },
                  t('cancel'),
                ),
              ),
            )
          : null,
        h(
          'div',
          { className: 'gk-actions', style: { marginTop: 8 } },
          // 导入真题 / 答案册只属于真题页；素材页不该出现。
          showImport === false
            ? null
            : h(
                'button',
                { type: 'button', className: 'gk-btn', disabled: busy !== '', onClick: () => loadExams('exams') },
                busy === 'list' ? t('mat.examLoading') : t('mat.exam'),
              ),
          showImport === false
            ? null
            : h(
                'button',
                { type: 'button', className: 'gk-btn', disabled: busy !== '', onClick: () => loadExams('answers') },
                t('mat.answerBook'),
              ),
          showSources
            ? (sources ?? []).map((source) =>
                h(
                  'button',
                  {
                    key: source.id,
                    type: 'button',
                    className: 'gk-btn',
                    disabled: busy !== '',
                    title: `${source.url || source.label} · ${t('src.limitShort', { n: source.limit ?? 8 })}`,
                    onClick: () => pull(source),
                  },
                  busy === source.id ? t('mat.pulling') : source.label,
                ),
              )
            : null,
          showSources
            ? h(
                'button',
                { type: 'button', className: 'gk-btn', onClick: () => setAdding((value) => !value) },
                adding ? '−' : '＋',
              )
            : null,
          showSources
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'gk-btn gk-btn--solid',
                  onClick: () => {
                    setManaging((value) => !value)
                    setDrafts(
                      Object.fromEntries(
                        (sources ?? []).map((item) => [
                          item.id,
                          { label: item.label, url: item.url ?? '', limit: String(item.limit ?? 8) },
                        ]),
                      ),
                    )
                  },
                },
                managing ? t('collapse') : t('src.manage'),
              )
            : null,
          // 「管理主题」 sits in the same row as 「管理来源」: both are settings.
          // 设置类按钮都挤在这一行：管理来源 → 上传文件（+ 导入，已在上面）→ 管理主题
          topicsButton === undefined ? null : topicsButton,
          uploadButton === undefined ? null : uploadButton,
        ),
        showSources && managing
          ? h(
              'div',
              { className: 'gk-list', style: { marginBottom: 10 } },
              (sources ?? []).map((source) => {
                const draft = drafts[source.id] ?? {
                  label: source.label,
                  url: source.url ?? '',
                  limit: String(source.limit ?? 8),
                }
                return h(
                  'div',
                  { key: source.id, className: 'gk-item' },
                  h(
                    'div',
                    { className: 'gk-item-main' },
                    h(Field, {
                      label: t('src.label'),
                      value: draft.label,
                      onChange: (value) => setDrafts((current) => ({ ...current, [source.id]: { ...draft, label: value } })),
                    }),
                    h(Field, {
                      label: t('src.url'),
                      value: draft.url,
                      onChange: (value) => setDrafts((current) => ({ ...current, [source.id]: { ...draft, url: value } })),
                    }),
                    h(Field, {
                      label: t('src.limit'),
                      value: draft.limit,
                      type: 'number',
                      onChange: (value) => setDrafts((current) => ({ ...current, [source.id]: { ...draft, limit: value } })),
                    }),
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                    h(
                      'button',
                      { type: 'button', className: 'gk-btn gk-btn--solid', disabled: busy !== '', onClick: () => updateSource(source) },
                      t('src.saveEdit'),
                    ),
                    h(
                      'button',
                      { type: 'button', className: 'gk-btn gk-btn--ghost', disabled: busy !== '', onClick: () => removeSource(source) },
                      t('src.remove'),
                    ),
                  ),
                )
              }),
            )
          : null,
        exams === null
          ? null
          : h(
              'div',
              { className: 'gk-actions' },
              h(
                'select',
                {
                  className: 'gk-select',
                  style: { maxWidth: 420 },
                  value: selected,
                  onChange: (event) => setSelected(event.target.value),
                },
                exams.map((file) =>
                  h('option', { key: file.path, value: file.path }, `${file.name} · ${Math.round(file.size / 1024)} KB`),
                ),
              ),
              h(
                'button',
                { type: 'button', className: 'gk-btn gk-btn--solid', disabled: busy !== '', onClick: importExam },
                busy === 'exam' ? t('saving') : t('mat.examImport'),
              ),
            ),
        h('p', { className: 'gk-kv', style: { marginTop: 8 } }, t('mat.examNote')),
        message === null
          ? null
          : h(
              'div',
              { className: 'gk-note', style: message.ok ? undefined : { color: 'var(--dsw-alias-state-error-primary)' } },
              message.text,
            ),
      )
    }

    /** mm:ss for the paper clock. */
    const clockOf = (seconds) => {
      const total = Math.max(0, Math.round(seconds))
      return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
    }

    /**
     * 套题答题卡：一屏做完整卷，不倒计时切换。每选一个答案就记一条
     * `mock.answer`，刷新不会丢；交卷后由报告页接管。
     */
    function MockPaper({ mock, t, onSubmitted, onClose }) {
      const [picks, setPicks] = React.useState(() => {
        const out = {}
        for (const row of mock.rows) if (row.chosen !== '') out[row.id] = row.chosen
        return out
      })
      const [elapsed, setElapsed] = React.useState(0)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      React.useEffect(() => {
        const started = Date.now()
        const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000)
        return () => clearInterval(timer)
      }, [])
      const answered = Object.keys(picks).length
      const pick = (row, letter) => {
        setPicks((current) => ({ ...current, [row.id]: letter }))
        // 记一条就够，不阻塞界面；丢了也不值得打断做题。
        call('POST', `${API}/action`, { type: 'mock.answer', mockId: mock.mockId, questionId: row.id, chosen: letter }).catch(() => {})
      }
      const submit = async () => {
        setBusy(true)
        setError(null)
        try {
          await call('POST', `${API}/action`, {
            type: 'mock.submit',
            mockId: mock.mockId,
            answers: picks,
            seconds: elapsed,
          })
          await onSubmitted()
        } catch (caught) {
          setError(caught.code === 'network' ? t('error.network') : t('errorSave'))
        } finally {
          setBusy(false)
        }
      }
      return h(
        'div',
        { className: 'gk-card', style: { marginBottom: 12 } },
        h(
          'div',
          { className: 'gk-row', style: { flexWrap: 'wrap' } },
          h(
            'div',
            { className: 'gk-main' },
            h('h2', { className: 'gk-h' }, mock.title),
            h(
              'p',
              { className: 'gk-meta' },
              `${t('mock.answered', { done: answered, n: mock.total })} · ${t('mock.elapsed', { time: clockOf(elapsed) })}`,
            ),
            h('p', { className: 'gk-hint' }, t('mock.hint')),
          ),
          h(
            'button',
            { type: 'button', className: 'gk-btn gk-btn--solid', disabled: busy, onClick: submit },
            busy ? t('mock.submitting') : t('mock.submit'),
          ),
          h('button', { type: 'button', className: 'gk-btn gk-btn--ghost', onClick: onClose }, t('collapse')),
        ),
        error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
        h(
          'div',
          { className: 'gk-panel' },
          mock.rows.map((row, index) =>
            h(
              'div',
              { key: row.id, style: { padding: '10px 0', borderTop: index === 0 ? 0 : '1px solid var(--dsw-alias-border-l2)' } },
              h('p', { className: 'gk-kv', style: { margin: 0 } }, `${index + 1}. ${row.lecture === '' ? row.module : row.lecture} · ${t('mock.no', { n: row.no || index + 1 })}`),
              h('div', { className: `gk-stem ${row.stem === '' ? 'gk-stem--empty' : ''}` }, row.stem),
              (row.options ?? []).length === 0
                ? null
                : h(
                    'div',
                    { className: 'gk-stem', style: { marginTop: 6, borderStyle: 'solid', padding: 0 } },
                    row.options.map((option) =>
                      h(
                        'button',
                        {
                          key: option.letter,
                          type: 'button',
                          className: 'gk-option',
                          'data-selected': picks[row.id] === option.letter ? 'true' : 'false',
                          onClick: () => pick(row, option.letter),
                        },
                        `${option.letter}. ${option.text}`,
                      ),
                    ),
                  ),
            ),
          ),
          h(
            'div',
            { className: 'gk-actions', style: { marginTop: 10 } },
            h(
              'button',
              { type: 'button', className: 'gk-btn gk-btn--solid', disabled: busy, onClick: submit },
              busy ? t('mock.submitting') : t('mock.submit'),
            ),
            h('span', { className: 'gk-kv' }, t('mock.answered', { done: answered, n: mock.total })),
          ),
        ),
      )
    }

    /** 交卷报告：按讲（没标签按模块）归因，没有答案键的题逐题自评。 */
    function MockReport({ report, t, busy, onMark, onClose }) {
      const mmss = clockOf(report.seconds ?? 0)
      return h(
        'div',
        { className: 'gk-card', style: { marginBottom: 12 } },
        h(
          'div',
          { className: 'gk-row' },
          h(
            'div',
            { className: 'gk-main' },
            h('h2', { className: 'gk-h' }, `${t('mock.reportTitle')} · ${report.title}`),
            h(
              'p',
              { className: 'gk-meta' },
              [
                `${String(report.at ?? '').slice(0, 16).replace('T', ' ')}`,
                t('mock.elapsed', { time: mmss }),
                t('mock.answeredCount', { n: report.answered }),
                report.pending > 0 ? t('mock.pending', { n: report.pending }) : null,
              ]
                .filter(Boolean)
                .join(' · '),
            ),
          ),
          h('button', { type: 'button', className: 'gk-btn gk-btn--ghost', onClick: onClose }, t('collapse')),
        ),
        h(
          'div',
          { className: 'gk-panel' },
          h(
            'div',
            { className: 'gk-stats', style: { marginTop: 8 } },
            h('div', { className: 'gk-stat' },
              h('div', { className: 'gk-stat-v' }, `${report.right}/${report.answered}`),
              h('div', { className: 'gk-stat-l' }, t('mock.score'))),
            h('div', { className: 'gk-stat' },
              h('div', { className: 'gk-stat-v' }, `${report.wrong}`),
              h('div', { className: 'gk-stat-l' }, t('mock.wrongCount'))),
            h('div', { className: 'gk-stat' },
              h('div', { className: 'gk-stat-v' }, report.rate === null ? '—' : `${report.rate}%`),
              h('div', { className: 'gk-stat-l' }, t('mock.rate'))),
          ),
          h('div', { className: 'gk-note', style: { marginTop: 10 } }, report.advice),
          (report.byGroup ?? []).filter((group) => group.wrong > 0).length === 0
            ? null
            : h(
                'div',
                { style: { marginTop: 10 } },
                h('p', { className: 'gk-label', style: { marginTop: 0 } }, t('mock.byGroup')),
                (report.byGroup ?? [])
                  .filter((group) => group.wrong > 0)
                  .map((group) =>
                    h(
                      'p',
                      { key: group.key, className: 'gk-kv', style: { margin: '2px 0 0' } },
                      `${group.key}：${t('mock.groupLine', { wrong: group.wrong, total: group.total })}`,
                    ),
                  ),
              ),
          h('p', { className: 'gk-label', style: { marginTop: 12 } }, t('mock.rowsTitle')),
          report.rows.map((row, index) =>
            h(
              'div',
              { key: row.id, style: { padding: '8px 0', borderTop: index === 0 ? 0 : '1px solid var(--dsw-alias-border-l2)' } },
              h(
                'p',
                { className: 'gk-kv', style: { margin: 0 } },
                `${index + 1}. ${row.correct === true ? '✓' : row.correct === false ? '✗' : '—'} ${row.lecture === '' ? row.module : row.lecture}`,
              ),
              h('div', { className: 'gk-stem', style: { marginTop: 4 } }, row.stem),
              h(
                'p',
                { className: 'gk-kv', style: { margin: '4px 0 0' } },
                [
                  row.chosen === '' ? t('mock.noAnswer') : t('mock.rowYour', { x: row.chosen }),
                  row.key === '' ? null : t('mock.rowKey', { x: row.key }),
                ]
                  .filter(Boolean)
                  .join(' · '),
              ),
              row.correct === null
                ? h(
                    'div',
                    { className: 'gk-actions', style: { marginTop: 4 } },
                    h('span', { className: 'gk-kv' }, t('mock.rowPending')),
                    h(
                      'button',
                      { type: 'button', className: 'gk-btn', disabled: busy, onClick: () => onMark(row, true) },
                      t('mock.markRight'),
                    ),
                    h(
                      'button',
                      { type: 'button', className: 'gk-btn', disabled: busy, onClick: () => onMark(row, false) },
                      t('mock.markWrong'),
                    ),
                  )
                : null,
            ),
          ),
        ),
      )
    }

    function MaterialsView({ state, onDone, t, kind = 'article' }) {
      // 文章页只管文章；真题页管试卷（exam）和申论废卷（essay）。
      // 一份组件两个入口：功能完全独立，代码不复制，免得两边跑偏。
      const examsPage = kind === 'exam'
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [detail, setDetail] = React.useState(null)
      // `openId` is the highlighted row and outlives the editor; `editing`
      // is whether the editor itself is open. 收起 only clears the latter.
      const [openId, setOpenId] = React.useState(lastOpenId)
      const [editing, setEditing] = React.useState(lastEditing && lastOpenId !== null)
      const [filter, setFilter] = React.useState('')
      const [query, setQuery] = React.useState('')
      // '' means "every source"; otherwise the material's origin label.
      const [sourceFilter, setSourceFilter] = React.useState('')
      // 'default' keeps the host order (newest import first).
      const [sort, setSort] = React.useState('new')
      const [note, setNote] = React.useState(null)
      const [confirming, setConfirming] = React.useState(null)
      const [picked, setPicked] = React.useState([])
      // 套题：正在做的整卷 / 上次的报告
      const [mockHidden, setMockHidden] = React.useState(false)
      const [reportOpen, setReportOpen] = React.useState(false)
      const fileRef = React.useRef(null)
      const owns = (item) => (examsPage ? item.kind === 'exam' || item.kind === 'essay' : item.kind === 'article')
      const pool = state.materials.filter(owns)
      // Source chips come from the materials themselves, in first-seen order,
      // so they match the labels typed in 「管理来源」
      const origins = [...new Set(pool.map((item) => item.origin).filter(Boolean))]
      const activeSource = origins.includes(sourceFilter) ? sourceFilter : ''
      const needDate = sort === 'new' || sort === 'old'
      const needle = query.trim().toLowerCase()
      const filtered = pool.filter(
        (item) =>
          (activeSource === '' || item.origin === activeSource) &&
          (!examsPage || filter === '' || item.paper === filter) &&
          (examsPage || filter === '' || item.topic === filter) &&
          (needle === '' || `${item.title ?? ''} ${item.name ?? ''}`.toLowerCase().includes(needle)),
      )
      // Sort by the date printed under the title; rows without one go last.
      const shown = needDate
        ? [...filtered].sort((left, right) => {
            const a = left.date || ''
            const b = right.date || ''
            if (a === '' && b === '') return 0
            if (a === '') return 1
            if (b === '') return -1
            return sort === 'new' ? b.localeCompare(a) : a.localeCompare(b)
          })
        : filtered
      // Hundreds of articles are fine: only this many rows render at a time.
      const [visible, setVisible] = React.useState(PAGE_SIZE)
      const [managingTopics, setManagingTopics] = React.useState(false)
      const [topicDraft, setTopicDraft] = React.useState('')
      const [topicNote, setTopicNote] = React.useState(null)
      const visibleRows = shown.slice(0, visible)
      const remaining = Math.max(0, shown.length - visibleRows.length)
      const allPicked = visibleRows.length > 0 && visibleRows.every((item) => picked.includes(item.id))

      // Come back to the tab the way it was left: highlight always survives,
      // the editor only reopens if it was open.
      React.useEffect(() => {
        if (lastOpenId !== null && pool.some((item) => item.id === lastOpenId)) {
          if (lastEditing) openMaterial(lastOpenId)
        }
      }, [])

      const openMaterial = async (id) => {
        setOpenId(id)
        lastOpenId = id
        setEditing(true)
        lastEditing = true
        setDetail(null)
        setError(null)
        try {
          const payload = await call('GET', `${API}/material?id=${encodeURIComponent(id)}`)
          setDetail(payload)
        } catch (caught) {
          setError(caught.code === 'network' ? t('error.network') : t('errorLoad'))
        }
      }

      /** Collapse the editor without losing which row is selected. */
      const closeEditor = () => {
        setEditing(false)
        lastEditing = false
        setDetail(null)
      }

      /** Re-read one article after its text was re-parsed on the host. */
      const reloadDetail = async (id) => {
        try {
          const payload = await call('GET', `${API}/material?id=${encodeURIComponent(id)}`)
          setDetail(payload)
        } catch (caught) {
          setError(caught.code === 'network' ? t('error.network') : t('errorLoad'))
        }
      }

      const addTopic = async () => {
        const name = topicDraft.trim()
        if (name === '') return
        setTopicNote(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'topic.add', name })
          setTopicDraft('')
          onDone(payload.state)
        } catch (caught) {
          setTopicNote(caught.code === 'topic-exists' ? t('mat.topicExists') : t('errorSave'))
        }
      }

      const removeTopic = async (name) => {
        setTopicNote(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'topic.remove', name })
          onDone(payload.state)
        } catch (caught) {
          setTopicNote(caught.code === 'topic-last' ? t('mat.topicLast') : t('errorSave'))
        }
      }

      const upload = async (file) => {
        setBusy(true)
        setError(null)
        try {
          const response = await dshFetch(`${API}/upload`, {
            method: 'POST',
            headers: { 'x-file-name': encodeURIComponent(file.name), 'x-file-kind': examsPage ? 'exam' : 'article' },
            body: file,
          })
          const payload = await response.json().catch(() => null)
          if (!response.ok || !payload || payload.ok !== true) {
            const code = payload?.error ?? `http-${response.status}`
            setError(
              code === 'unsupported-kind'
                ? t('mat.unsupported')
                : code === 'duplicate'
                  ? t('mat.duplicate', { name: payload?.name ?? file.name })
                  : t('errorSave'),
            )
            return
          }
          onDone(payload.state)
          if (payload.meta) openMaterial(payload.meta.id)
        } catch {
          setError(t('error.network'))
        } finally {
          setBusy(false)
          if (fileRef.current !== null) fileRef.current.value = ''
        }
      }

      /** 开一整卷：交给宿主抽题（按题号取前 20 题，可传 count）。 */
      const startMockPaper = async (material) => {
        setBusy(true)
        setError(null)
        setNote(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'mock.start', materialId: material.id, count: 20 })
          setMockHidden(false)
          setReportOpen(false)
          const next = await call('GET', `${API}/state`)
          onDone(next)
          if (!payload.total) setNote({ ok: false, text: t('mock.noQuestions') })
        } catch (caught) {
          setNote({
            ok: false,
            text:
              caught.code === 'paper-empty'
                ? t('mock.needSplit')
                : caught.code === 'bank-empty'
                  ? t('mock.noQuestions')
                  : t('errorSave'),
          })
        } finally {
          setBusy(false)
        }
      }

      /** 交卷后给没有答案键的题自评：点一次记一次，报告当场重算。 */
      const markMockRow = async (row, correct) => {
        if (state.mock.last === null) return
        setBusy(true)
        try {
          await call('POST', `${API}/action`, {
            type: 'mock.mark',
            mockId: state.mock.last.mockId,
            questionId: row.id,
            correct,
          })
          const next = await call('GET', `${API}/state`)
          onDone(next)
        } catch (caught) {
          setError(caught.code === 'network' ? t('error.network') : t('errorSave'))
        } finally {
          setBusy(false)
        }
      }

      const splitExam = async (material) => {
        setBusy(true)
        setError(null)
        setNote(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'exam.split', materialId: material.id })
          setNote({ ok: true, text: t('mat.splitOk', { n: payload.added, total: payload.total }) })
          onDone(payload.state)
        } catch (caught) {
          const code = caught.code
          setNote({
            ok: false,
            text:
              code === 'no-text-layer'
                ? t('mat.splitNoText')
                : code === 'no-questions'
                  ? t('mat.splitNone')
                  : code === 'already-split'
                    ? t('mat.splitDone')
                    : t('mat.splitFail', { why: code ?? 'http' }),
          })
        } finally {
          setBusy(false)
        }
      }

      const selected = state.materials.find((item) => item.id === openId)

      const matchAnswers = async (material) => {
        setBusy(true)
        setError(null)
        setNote(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'answer.attach', materialId: material.id })
          setNote({ ok: true, text: t('mat.matched', { n: payload.matched, total: payload.answers }) })
          onDone(payload.state)
        } catch (caught) {
          const code = caught.code
          setNote({
            ok: false,
            text:
              code === 'no-answers'
                ? t('mat.matchNone')
                : code === 'no-match'
                  ? t('mat.matchNoPaper')
                  : t('mat.matchFail', { why: code ?? 'http' }),
          })
        } finally {
          setBusy(false)
        }
      }

      const togglePick = (id) =>
        setPicked((list) => (list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id]))

      const bulkRemove = async (purge) => {
        if (picked.length === 0) return
        setBusy(true)
        setError(null)
        try {
          let state
          for (const id of picked) {
            const payload = await call('POST', `${API}/action`, { type: 'material.remove', materialId: id, purge })
            state = payload.state
          }
          setPicked([])
          setConfirming(null)
          // A removed row must not stay highlighted as "last picked".
          if (picked.includes(openId)) {
            lastOpenId = null
            lastEditing = false
            setOpenId(null)
            setEditing(false)
            setDetail(null)
          }
          if (state) onDone(state)
        } catch (caught) {
          setError(caught.code === 'network' ? t('error.network') : t('errorSave'))
        } finally {
          setBusy(false)
        }
      }

      const refreshMaterial = async (material) => {
        setBusy(true)
        setError(null)
        setNote(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'material.refresh', materialId: material.id })
          setNote({ ok: true, text: t('mat.refreshed', { n: payload.chars }) })
          onDone(payload.state)
          // Keep an open editor in sync with the re-parsed body.
          if (editing && openId === material.id) await reloadDetail(material.id)
        } catch (caught) {
          const code = caught.code
          setNote({
            ok: false,
            text:
              code === 'no-source'
                ? t('mat.noSource')
                : code === 'no-text'
                  ? t('mat.splitNoText')
                  : t('mat.matchFail', { why: code ?? 'http' }),
          })
        } finally {
          setBusy(false)
        }
      }

      const setPaper = async (material, paper) => {
        setBusy(true)
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'material.tag', materialId: material.id, paper })
          onDone(payload.state)
        } catch (caught) {
          setError(caught.code === 'network' ? t('error.network') : t('errorSave'))
        } finally {
          setBusy(false)
        }
      }

      const removeMaterial = async (material) => {
        setBusy(true)
        setError(null)
        setNote(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'material.remove', materialId: material.id })
          setConfirming(null)
          if (openId === material.id) {
            lastOpenId = null
            lastEditing = false
            setOpenId(null)
            setEditing(false)
            setDetail(null)
          }
          onDone(payload.state)
        } catch (caught) {
          setError(caught.code === 'network' ? t('error.network') : t('errorSave'))
        } finally {
          setBusy(false)
        }
      }

      // 打开文章后整页只显示文章本身：来源工具栏、筛选和列表都不再出现。
      if (editing && selected !== undefined && owns(selected)) {
        if (selected.kind === 'essay') {
          return h(
            'div',
            null,
            error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
            h(EssayEditor, {
              material: selected,
              grade: state.grade,
              fields: state.fields,
              onDone,
              onClose: closeEditor,
              t,
            }),
          )
        }
        if (!examsPage) {
          return h(
            'div',
            { className: 'gk-article-page' },
            error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
            detail === null
              ? h('p', { className: 'gk-loading' }, t('mat.loading'))
              : h(ArticleEditor, {
                  key: selected.id,
                  material: selected,
                  text: detail.text,
                  truncated: detail.truncated,
                  frameworks: state.frameworks,
                  topics: state.topics,
                  grade: state.grade,
                  fields: state.fields,
                  modules: state.modules,
                  display: state.display,
                  explain: detail.explain ?? null,
                  onDone,
                  onClose: closeEditor,
                  onReload: () => reloadDetail(selected.id),
                  t,
                }),
          )
        }
      }

      return h(
        'div',
        null,
        error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
        note === null
          ? null
          : h(
              'div',
              { className: 'gk-note', style: note.ok ? undefined : { color: 'var(--dsw-alias-state-error-primary)' } },
              note.text,
            ),
        h(PullTools, {
          sources: state.sources,
          onDone,
          t,
          // 导入真题 / 答案册只属于真题页。
          showImport: examsPage,
          // 文章抓取源（本报评论员…）只属于素材页；真题页不显示。
          showSources: !examsPage,
          // 上传按钮并进这一行：管理来源 → 上传文件 → 管理主题
          uploadButton: [
            h('input', {
              key: 'file',
              ref: fileRef,
              type: 'file',
              multiple: true,
              accept: '.txt,.md,.markdown,.csv,.docx,.pdf',
              style: { display: 'none' },
              onChange: async (event) => {
                const files = Array.from(event.target.files ?? [])
                for (const file of files) await upload(file)
              },
            }),
            h(
              'button',
              {
                key: 'upload',
                type: 'button',
                className: 'gk-btn gk-btn--solid',
                disabled: busy,
                onClick: () => fileRef.current?.click(),
              },
              t('mat.upload'),
            ),
          ],
          topicsButton: examsPage
            ? undefined
            : h(
                'button',
                {
                  type: 'button',
                  className: 'gk-btn',
                  'aria-expanded': managingTopics,
                  onClick: () => setManagingTopics((value) => !value),
                },
                managingTopics ? t('collapse') : t('mat.topics'),
              ),
        }),
        examsPage || topicNote === null
          ? null
          : h(
              'div',
              { className: 'gk-note', style: { color: 'var(--dsw-alias-state-error-primary)' } },
              topicNote,
            ),
        !examsPage && managingTopics
          ? h(
              'div',
              { className: 'gk-panel' },
              h('p', { className: 'gk-label' }, t('mat.topicsHint')),
              h(
                'div',
                { className: 'gk-tags', style: { marginBottom: 8 } },
                (state.topics ?? []).map((topic) =>
                  h(
                    'span',
                    { key: topic, className: 'gk-tag', style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
                    topic,
                    h('button', {
                      type: 'button',
                      className: 'gk-tag-x',
                      title: t('mat.topicRemove'),
                      onClick: () => removeTopic(topic),
                    }, '×'),
                  ),
                ),
              ),
              h(
                'div',
                { className: 'gk-actions', style: { marginTop: 0 } },
                h('input', {
                  className: 'gk-input',
                  value: topicDraft,
                  placeholder: t('mat.topicNew'),
                  maxLength: 20,
                  onChange: (event) => setTopicDraft(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') addTopic()
                  },
                  style: { width: 200, height: 28 },
                }),
                h('button', { type: 'button', className: 'gk-btn gk-btn--solid', onClick: addTopic }, t('mat.topicAdd')),
              ),
            )
          : null,
        h('p', { className: 'gk-kv', style: { margin: '0 0 10px' } }, examsPage ? t('mat.hintExam') : t('mat.hint')),
        examsPage && state.mock.active !== null && !mockHidden
          ? h(MockPaper, {
              mock: state.mock.active,
              t,
              onSubmitted: async () => {
                setMockHidden(false)
                setReportOpen(true)
                const payload = await call('GET', `${API}/state`)
                onDone(payload)
              },
              onClose: () => setMockHidden(true),
            })
          : null,
        examsPage && reportOpen && state.mock.last !== null
          ? h(MockReport, {
              report: state.mock.last,
              t,
              busy,
              onMark: markMockRow,
              onClose: () => setReportOpen(false),
            })
          : null,
        examsPage && state.mock.last !== null && !reportOpen
          ? h(
              'div',
              { className: 'gk-note', style: { marginBottom: 10 } },
              `${t('mock.last')}：${state.mock.last.right}/${state.mock.last.answered} · ${state.mock.last.advice}`,
              ' ',
              h(
                'button',
                { type: 'button', className: 'gk-btn', onClick: () => setReportOpen(true) },
                t('mock.showReport'),
              ),
            )
          : null,
        h(
          'label',
          { className: 'gk-kv', style: { display: 'inline-flex', alignItems: 'center', gap: 4, marginBottom: 6, cursor: 'pointer' } },
          h('input', {
            type: 'checkbox',
            checked: allPicked,
            onChange: () => setPicked(allPicked ? [] : visibleRows.map((item) => item.id)),
          }),
          t('mat.selectAll'),
        ),
        h(
          'div',
          { className: 'gk-tags', style: { marginBottom: 6 } },
          [
            // 真题页按卷面类型分；文章页按来源分。两页都不再混显另一种 kind。
            ...(examsPage
              ? [
                  { key: 'all', label: t('mat.all'), source: '' },
                  { key: 'xingce', label: t('mat.xingce'), paper: 'xingce', source: '' },
                  { key: 'shenlun', label: t('mat.shenlun'), paper: 'shenlun', source: '' },
                ]
              : [{ key: 'all', label: t('mat.topicAll'), source: '' }]),
            ...(examsPage ? [] : origins.map((origin) => ({ key: `src:${origin}`, label: origin, source: origin }))),
          ].map((chip) => {
            const active =
              chip.source === ''
                ? activeSource === '' && (examsPage ? filter === (chip.paper ?? '') : filter === '')
                : activeSource === chip.source
            return h(
              'button',
              {
                key: chip.key,
                type: 'button',
                className: 'gk-tag',
                'data-hit': active,
                onClick: () => {
                  setSourceFilter(chip.source)
                  if (chip.source === '') setFilter(chip.paper ?? '')
                },
                style: {
                  border: 0,
                  cursor: 'pointer',
                  font: 'inherit',
                  fontSize: 11,
                  padding: '2px 8px',
                  background: active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-bg-layer-2)',
                  color: active ? '#fff' : 'var(--dsw-alias-label-secondary)',
                },
              },
              chip.label,
            )
          }),
        ),
        examsPage
          ? null
          : h(
          'div',
          { className: 'gk-tags', style: { marginBottom: 10, alignItems: 'center' } },
          ['', ...(state.topics ?? [])].map((topic) =>
            h(
              'button',
              {
                key: topic === '' ? 'all' : topic,
                type: 'button',
                className: 'gk-tag',
                'data-hit': filter === topic,
                onClick: () => setFilter(topic),
                style: {
                  border: 0,
                  cursor: 'pointer',
                  font: 'inherit',
                  fontSize: 11,
                  padding: '2px 8px',
                  background: filter === topic ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-bg-layer-2)',
                  color: filter === topic ? '#fff' : 'var(--dsw-alias-label-secondary)',
                },
              },
              topic === '' ? t('mat.topicAll') : topic,
            ),
          ),
          // Sort sits after the topic chips, then the title search on the right.
          h(
            'label',
            { className: 'gk-kv', style: { display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 8 } },
            t('mat.sort'),
            h(
              'select',
              {
                className: 'gk-select',
                value: sort,
                onChange: (event) => setSort(event.target.value),
                style: { height: 26, width: 140, fontSize: 11, padding: '0 6px' },
              },
              h('option', { value: 'new' }, t('mat.sortNew')),
              h('option', { value: 'old' }, t('mat.sortOld')),
            ),
          ),
          // Title search sits at the end of the topic row.
          h('input', {
            type: 'search',
            className: 'gk-input',
            value: query,
            placeholder: t('mat.search'),
            onChange: (event) => setQuery(event.target.value),
            style: { marginLeft: 'auto', width: 180, height: 26, fontSize: 12, padding: '0 8px' },
          }),
        ),
        picked.length === 0
          ? null
          : h(
              'div',
              { className: 'gk-actions', style: { padding: '6px 0' } },
              h('span', { className: 'gk-kv' }, t('mat.picked', { n: picked.length })),
              h(
                'button',
                { type: 'button', className: 'gk-btn gk-btn--ghost', disabled: busy, onClick: () => bulkRemove(false) },
                t('mat.selectedRemove'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gk-btn gk-btn--ghost',
                  style: { color: 'var(--dsw-alias-state-error-primary)' },
                  disabled: busy,
                  onClick: () => bulkRemove(true),
                },
                t('mat.selectedPurge'),
              ),
              h(
                'button',
                { type: 'button', className: 'gk-btn gk-btn--ghost', onClick: () => setPicked([]) },
                t('cancel'),
              ),
            ),
        pool.length === 0
          ? h('p', { className: 'gk-hint' }, examsPage ? t('mat.emptyExams') : t('mat.empty'))
          : shown.length === 0
            ? h(
                'p',
                { className: 'gk-hint' },
                needle === '' ? t('mat.filterNone') : t('mat.searchNone', { q: query.trim() }),
              )
            : h(
              'div',
              { className: 'gk-list' },
              visibleRows.map((material) =>
                h(
                  'div',
                  {
                    key: material.id,
                    className: 'gk-item',
                    // Inline style wins over any theme rule; the attribute gives CSS
                    // the same state so the highlight cannot silently disappear.
                    'data-active': openId === material.id ? 'true' : 'false',
                    style: {
                      cursor: 'pointer',
                      ...(openId === material.id
                        ? { background: 'var(--dsw-alias-bg-layer-2)', borderColor: 'var(--dsw-alias-brand-primary)', boxShadow: 'inset 3px 0 0 var(--dsw-alias-brand-primary)' }
                        : {}),
                    },
                    onClick: () => {
                      // Same row still selected but collapsed: reopen it.
                      if (!(openId === material.id && editing)) openMaterial(material.id)
                    },
                  },
                  h('input', {
                    type: 'checkbox',
                    checked: picked.includes(material.id),
                    onChange: () => togglePick(material.id),
                    onClick: (event) => event.stopPropagation(),
                    style: { marginTop: 4 },
                  }),
                  h(
                    'div',
                    { className: 'gk-item-main' },
                    h('p', { className: 'gk-item-stem' }, material.parsed && material.title ? material.title : material.name),
                    h('p', { className: 'gk-item-meta', title: (material.kind === 'article' ? examSuggestionOf(material, t) : material.suggestion) || undefined },
                      [
                        material.kind === 'exam' ? t('mat.exams') : material.kind === 'essay' ? t('mat.essays') : t('mat.articles'),
                        material.origin || null,
                        material.date || null,
                        material.paper
                          ? material.paper === 'xingce'
                            ? t('mat.xingce')
                            : t('mat.shenlun')
                          : null,
                        material.kind === 'article'
                          ? `${material.exam ? '●' : '○'} ${material.exam ? t('mat.examReady') : t('mat.examNotReady')}`
                          : material.kind === 'exam'
                            ? material.split > 0
                              ? t('mat.splitCount', { n: material.split })
                              : t('mat.notSplit')
                            : null,
                        t('mat.chars', { n: material.chars }),
                        material.auto?.topic ?? null,
                        material.kind === 'article'
                          ? material.examGrade
                            ? t('mat.examGradedShort', { n: examTotalOf(material) })
                            : null
                          : material.grade
                            ? t('grade.score', { n: material.grade.score })
                            : null,
                        material.kind === 'article'
                          ? examSuggestionOf(material, t)
                          : material.suggestion
                            ? t('grade.suggestion', { text: material.suggestion })
                            : null,
                        material.warning ? warningOf(material, t) : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')),
                  ),
                  h(
                    'div',
                    {
                      style: { display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 4, justifyContent: 'flex-end' },
                      // Row click opens the article; buttons keep their own click.
                      onClick: (event) => event.stopPropagation(),
                    },
                    !examsPage
                      ? null
                      : material.kind === 'exam'
                        ? h(
                            'select',
                            {
                              className: 'gk-select',
                              value: material.paper ?? '',
                              disabled: busy,
                              title: t('mat.paper'),
                              style: { width: 92, height: 26, fontSize: 11, padding: '0 4px' },
                              onClick: (event) => event.stopPropagation(),
                              onChange: (event) => setPaper(material, event.target.value),
                            },
                            h('option', { value: '' }, t('mat.paperNone')),
                            h('option', { value: 'xingce' }, t('mat.xingce')),
                            h('option', { value: 'shenlun' }, t('mat.shenlun')),
                          )
                        : null,
                    material.sourceUrl
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'gk-btn gk-btn--ghost',
                            disabled: busy,
                            onClick: () => refreshMaterial(material),
                          },
                          t('mat.refresh'),
                        )
                      : null,
                    material.kind === 'exam' && examsPage
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'gk-btn gk-btn--ghost',
                            disabled: busy,
                            onClick: () => splitExam(material),
                          },
                          busy ? t('mat.splitting') : t('mat.split'),
                        )
                      : null,
                    material.kind === 'exam' && examsPage
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'gk-btn gk-btn--solid',
                            disabled: busy || material.split === 0,
                            title: material.split === 0 ? t('mock.needSplit') : t('mock.startHint'),
                            onClick: () => startMockPaper(material),
                          },
                          t('mock.start'),
                        )
                      : null,
                    examsPage && material.kind === 'exam'
                      ? null
                      : h(
                          'button',
                          {
                            type: 'button',
                            className: 'gk-btn gk-btn--ghost',
                            onClick: () => openMaterial(material.id),
                          },
                          t('mat.open'),
                        ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'gk-btn gk-btn--ghost',
                        style: confirming === material.id ? { color: 'var(--dsw-alias-state-error-primary)' } : undefined,
                        disabled: busy,
                        onClick: () => {
                          if (confirming === material.id) removeMaterial(material)
                          else setConfirming(material.id)
                        },
                      },
                      confirming === material.id ? t('mat.removeConfirm') : t('mat.remove'),
                    ),
                  ),
                ),
              ),
              shown.length === 0
                ? null
                : h(
                    'div',
                    { className: 'gk-actions', style: { marginTop: 10 } },
                    h(
                      'span',
                      { className: 'gk-kv' },
                      t('mat.showing', { shown: visibleRows.length, total: shown.length }),
                    ),
                    remaining > 0
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'gk-btn',
                            onClick: () => setVisible((value) => value + PAGE_SIZE),
                          },
                          t('mat.loadMore', { n: Math.min(PAGE_SIZE, remaining) }),
                        )
                      : null,
                  ),
            ),
      )
    }

    function FrameworkForm({ modules, initial, locked, onDone, t }) {
      const [module, setModule] = React.useState(initial?.module ?? modules[0]?.module ?? '')
      const [signals, setSignals] = React.useState(initial?.signals ?? '')
      const [firstStep, setFirstStep] = React.useState(initial?.firstStep ?? '')
      const [traps, setTraps] = React.useState(initial?.traps ?? '')
      const [busy, setBusy] = React.useState(false)
      const [message, setMessage] = React.useState(null)

      const save = async () => {
        setMessage(null)
        if (module === '') {
          setMessage({ ok: false, text: t('error.module') })
          return
        }
        if (signals.trim() === '' || firstStep.trim() === '' || traps.trim() === '') {
          setMessage({ ok: false, text: t('fw.incomplete') })
          return
        }
        setBusy(true)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'framework.save',
            module,
            signals,
            firstStep,
            traps,
          })
          setMessage({ ok: true, text: t('fw.saved') })
          // Hand the id back so a caller (the materials page) can select it.
          onDone(payload.state, payload.frameworkId)
        } catch (caught) {
          setMessage({
            ok: false,
            text: caught.code === 'framework-incomplete' ? t('fw.incomplete') : t('errorSave'),
          })
        } finally {
          setBusy(false)
        }
      }

      return h(
        'div',
        null,
        locked
          ? h('p', { className: 'gk-kv', style: { marginTop: 10 } }, t('fw.module') + '：' + module)
          : h(
              'label',
              { className: 'gk-field' },
              h('span', { className: 'gk-label' }, t('fw.module')),
              h(
                'select',
                { className: 'gk-select', value: module, onChange: (event) => setModule(event.target.value) },
                modules.map((entry) => h('option', { key: entry.module, value: entry.module }, entry.module)),
              ),
            ),
        h(Field, { label: t('fw.signals'), value: signals, onChange: setSignals }),
        h(Field, { label: t('fw.firstStep'), value: firstStep, onChange: setFirstStep }),
        h(Field, { label: t('fw.traps'), value: traps, onChange: setTraps }),
        message === null
          ? null
          : h(
              'div',
              { className: 'gk-note', style: message.ok ? undefined : { color: 'var(--dsw-alias-state-error-primary)' } },
              message.text,
            ),
        h(
          'div',
          { className: 'gk-actions' },
          h('button', { type: 'button', className: 'gk-btn gk-btn--solid', disabled: busy, onClick: save }, t('fw.save')),
        ),
      )
    }

    function FrameworkGate({ state, practice, onDone, t }) {
      return h(
        'div',
        null,
        h('p', { className: 'gk-hint', style: { marginTop: 12 } }, t('fw.hint')),
        h(FrameworkForm, { modules: state.modules, initial: { module: practice.module }, locked: true, onDone, t }),
      )
    }

    function ContrastForm({ modules, onDone, t }) {
      const [module, setModule] = React.useState('')
      const [a, setA] = React.useState('')
      const [b, setB] = React.useState('')
      const [same, setSame] = React.useState('')
      const [diff, setDiff] = React.useState('')
      const [mnemonic, setMnemonic] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [message, setMessage] = React.useState(null)

      const save = async () => {
        setMessage(null)
        if (a.trim() === '' || b.trim() === '') {
          setMessage({ ok: false, text: t('ct.needPair') })
          return
        }
        if (diff.trim() === '' && mnemonic.trim() === '') {
          setMessage({ ok: false, text: t('ct.needDiff') })
          return
        }
        setBusy(true)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'contrast.save',
            module,
            a,
            b,
            same,
            diff,
            mnemonic,
          })
          setMessage({ ok: true, text: t('ct.saved') })
          setA('')
          setB('')
          setSame('')
          setDiff('')
          setMnemonic('')
          onDone(payload.state)
        } catch (caught) {
          setMessage({ ok: false, text: caught.code === 'pair-required' ? t('ct.needPair') : t('errorSave') })
        } finally {
          setBusy(false)
        }
      }

      return h(
        'div',
        null,
        h(
          'label',
          { className: 'gk-field' },
          h('span', { className: 'gk-label' }, t('fw.module')),
          h(
            'select',
            { className: 'gk-select', value: module, onChange: (event) => setModule(event.target.value) },
            [h('option', { key: '', value: '' }, '—'), ...modules.map((entry) => h('option', { key: entry.module, value: entry.module }, entry.module))],
          ),
        ),
        h(Field, { label: t('ct.a'), value: a, onChange: setA }),
        h(Field, { label: t('ct.b'), value: b, onChange: setB }),
        h(TextField, { label: t('ct.same'), value: same, onChange: setSame, rows: 2 }),
        h(TextField, { label: t('ct.diff'), value: diff, onChange: setDiff, rows: 3 }),
        h(Field, { label: t('ct.mnemonic'), value: mnemonic, onChange: setMnemonic }),
        message === null
          ? null
          : h(
              'div',
              { className: 'gk-note', style: message.ok ? undefined : { color: 'var(--dsw-alias-state-error-primary)' } },
              message.text,
            ),
        h(
          'div',
          { className: 'gk-actions' },
          h('button', { type: 'button', className: 'gk-btn gk-btn--solid', disabled: busy, onClick: save }, t('ct.save')),
        ),
      )
    }

    function CardsView({ state, onDone, t }) {
      const frameworks = state.frameworks ?? []
      const contrasts = state.contrasts ?? []

      return h(
        'div',
        null,
        h('section', { className: 'gk-card' },
          h('div', { className: 'gk-row' },
            h('div', { className: 'gk-main' },
              h('h2', { className: 'gk-h' }, t('fw.title')),
              h('p', { className: 'gk-hint' }, t('fw.hint')))),
          h('div', { className: 'gk-panel' },
            h(FrameworkForm, { modules: state.modules, onDone, t })),
        ),
        h('p', { className: 'gk-label', style: { marginTop: 16 } }, t('fw.list')),
        frameworks.length === 0
          ? h('p', { className: 'gk-hint' }, t('fw.empty'))
          : h('div', { className: 'gk-list' },
              frameworks.map((item) =>
                h('div', { key: item.id, className: 'gk-item' },
                  h('div', { className: 'gk-item-main' },
                    h('p', { className: 'gk-item-stem', style: { WebkitLineClamp: 6 } },
                      `${item.module} · ${item.signals} · ${item.firstStep}；坑：${item.traps}`),
                    h('p', { className: 'gk-item-meta' }, t('fw.attached', { q: item.questions, m: item.materials })),
                  ),
                ),
              ),
            ),
        h('section', { className: 'gk-card', style: { marginTop: 18 } },
          h('div', { className: 'gk-row' },
            h('div', { className: 'gk-main' },
              h('h2', { className: 'gk-h' }, t('ct.title')),
              h('p', { className: 'gk-hint' }, t('ct.hint')))),
          h('div', { className: 'gk-panel' },
            h(ContrastForm, { modules: state.modules, onDone, t })),
        ),
        h('p', { className: 'gk-label', style: { marginTop: 16 } }, t('ct.list')),
        contrasts.length === 0
          ? h('p', { className: 'gk-hint' }, t('ct.empty'))
          : h('div', { className: 'gk-list' },
              contrasts.map((item) =>
                h('div', { key: item.id, className: 'gk-item' },
                  h('div', { className: 'gk-item-main' },
                    h('p', { className: 'gk-item-stem' }, `${item.a} vs ${item.b}`),
                    h('p', { className: 'gk-item-meta' },
                      [item.same, item.mnemonic].filter(Boolean).join(' · ') || '—'),
                  ),
                ),
              ),
            ),
      )
    }

    function CalendarView({ state, t }) {
      const plan = state.plan
      const today = state.today
      const [picked, setPicked] = React.useState(null)
      if (!plan || !Array.isArray(plan.days)) return h('p', { className: 'gk-hint' }, t('loading'))
      const months = new Map()
      for (const day of plan.days) {
        const month = day.date.slice(0, 7)
        if (!months.has(month)) months.set(month, [])
        months.get(month).push(day)
      }
      const total = state.completion.total || 4
      const statusOf = (day) => {
        const done = plan.done[day.date] ?? 0
        if (done >= total) return 'full'
        if (done > 0) return 'part'
        return day.date < today ? 'miss' : 'todo'
      }
      const labelOf = (day) => {
        const suffix = day.repeat === true ? ` · ${t('plan.repeat')}` : ''
        const base =
          day.kind === 'teach' || day.kind === 'train'
            ? `${day.module} · 第 ${day.no} 讲 ${day.title}（${day.inLecture}/${day.days}）`
            : day.kind === 'paper'
              ? `${t('cal.paper')} · ${day.year ?? ''} ${day.paperKind === 'shenlun' ? t('mat.shenlun') : t('mat.xingce')}`
              : day.kind === 'article'
                ? t('cal.article')
                : day.kind === 'recap'
                  ? t('cal.recap')
                  : t('cal.mock')
        return `${base}${suffix}`
      }

      return h(
        'div',
        null,
        h('p', { className: 'gk-hint', style: { marginTop: 0 } }, t('cal.hint')),
        h(
          'div',
          { className: 'gk-legend' },
          h('span', null, h('span', { className: 'gk-swatch', style: { background: 'var(--dsw-alias-brand-primary)' } }), t('cal.legendFull')),
          h('span', null, h('span', { className: 'gk-swatch', style: { border: '1px solid var(--dsw-alias-brand-primary)', background: 'var(--dsw-alias-bg-layer-2)' } }), t('cal.legendPart')),
          h('span', null, h('span', { className: 'gk-swatch', style: { background: 'var(--dsw-alias-bg-layer-2)', opacity: 0.5 } }), t('cal.legendMiss')),
        ),
        picked === null
          ? null
          : h(
              'div',
              { className: 'gk-note', style: { marginTop: 10 } },
              `${picked.date} · ${labelOf(picked)}${picked.date === today ? ` · ${t('cal.today')}` : ''}`,
            ),
        h(
          'div',
          { className: 'gk-months' },
          [...months.entries()].map(([month, days]) => {
            const monthFirst = new Date(`${month}-01T00:00:00`)
            // 计划可能从这个月的中旬开始：把 1 号到计划开始前的格子也空出来。
            const offset = ((monthFirst.getDay() + 6) % 7) + (Number(days[0].date.slice(8)) - 1)
            return h(
              'div',
              { key: month, className: 'gk-month' },
              h('p', { className: 'gk-label', style: { marginTop: 0 } }, month),
              h(
                'div',
                { className: 'gk-cal' },
                Array.from({ length: offset }, (_, index) => h('div', { key: `pad-${index}` })),
                days.map((day) =>
                  h(
                    'div',
                    {
                      key: day.date,
                      className: 'gk-cell',
                      'data-status': statusOf(day),
                      'data-today': day.date === today ? 'true' : 'false',
                      title: labelOf(day),
                      onClick: () => setPicked(day),
                    },
                    h('span', { className: 'gk-cell-d' }, String(Number(day.date.slice(8)))),
                    h(
                      'span',
                      { className: 'gk-cell-k' },
                      day.repeat === true
                        ? t('plan.repeatMark')
                        : day.kind === 'teach'
                          ? '讲'
                          : day.kind === 'train'
                            ? '练'
                            : day.kind === 'paper'
                              ? '真'
                              : day.kind === 'article'
                                ? '素'
                                : day.kind === 'recap'
                                  ? '复'
                                  : '套',
                    ),
                  ),
                ),
              ),
            )
          }),
        ),
      )
    }

    function LectureBody({ lecture, onDone, t }) {
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [done, setDone] = React.useState(false)

      const finish = async () => {
        setBusy(true)
        setError(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'lecture.open' })
          setDone(true)
          onDone(payload.state)
        } catch (caught) {
          setError(t('lec.fail', { why: caught.code ?? 'http' }))
        } finally {
          setBusy(false)
        }
      }

      return h(
        'div',
        null,
        h('p', { className: 'gk-label', style: { marginTop: 12 } }, t('lec.goal')),
        h('div', { className: 'gk-points' }, lecture.goal),
        h('p', { className: 'gk-label', style: { marginTop: 10 } }, t('lec.keys')),
        h('div', { className: 'gk-points' }, (lecture.keys ?? []).map((key, index) => `${index + 1}. ${key}`).join('\n')),
        lecture.signals
          ? h(
              'div',
              null,
              h('p', { className: 'gk-label', style: { marginTop: 10 } }, t('lec.signals')),
              h('div', { className: 'gk-points' }, lecture.signals),
            )
          : null,
        (lecture.steps ?? []).length === 0
          ? null
          : h(
              'div',
              null,
              h('p', { className: 'gk-label', style: { marginTop: 10 } }, t('lec.steps')),
              h('div', { className: 'gk-points' }, lecture.steps.map((step, index) => `${index + 1}. ${step}`).join('\n')),
            ),
        lecture.traps
          ? h(
              'div',
              null,
              h('p', { className: 'gk-label', style: { marginTop: 10 } }, t('lec.traps')),
              h('div', { className: 'gk-points', style: { color: 'var(--dsw-alias-state-error-primary)' } }, lecture.traps),
            )
          : null,
        lecture.train === ''
          ? null
          : h('p', { className: 'gk-hint', style: { marginTop: 10 } }, `${t('lec.train')}：${lecture.train}`),
        error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
        h(
          'div',
          { className: 'gk-actions' },
          h(
            'button',
            { type: 'button', className: 'gk-btn gk-btn--solid', disabled: busy || done, onClick: finish },
            done ? t('lec.done') : t('lec.finish'),
          ),
        ),
      )
    }

    function EssayEditor({ material, grade, fields, onDone, onClose, t }) {
      const [points, setPoints] = React.useState(material.essay?.points ?? '')
      const [selfScore, setSelfScore] = React.useState(material.essay?.selfScore ?? '')
      const [busy, setBusy] = React.useState(false)
      const [note, setNote] = React.useState(null)
      const [showGrade, setShowGrade] = React.useState(false)

      const save = async () => {
        setBusy(true)
        setNote(null)
        try {
          const payload = await call('POST', `${API}/action`, {
            type: 'essay.save',
            materialId: material.id,
            points,
            selfScore,
          })
          setNote({ ok: true, text: t('essay.saved') })
          onDone(payload.state)
        } catch (caught) {
          setNote({ ok: false, text: caught.code === 'points-required' ? t('essay.needPoints') : t('errorSave') })
        } finally {
          setBusy(false)
        }
      }

      const score = async () => {
        setBusy(true)
        setNote(null)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'essay.score', materialId: material.id })
          setNote({ ok: true, text: t('essay.scored', { score: payload.score }) })
          onDone(payload.state)
        } catch (caught) {
          setNote({
            ok: false,
            text:
              caught.code === 'model-not-configured'
                ? t('essay.modelOff')
                : caught.code === 'points-required'
                  ? t('essay.needPoints')
                  : t('errorSave'),
          })
        } finally {
          setBusy(false)
        }
      }

      const model = material.essay?.model

      return h(
        'div',
        { className: 'gk-card', style: { marginBottom: 12 } },
        h(
          'div',
          { className: 'gk-row' },
          h(
            'div',
            { className: 'gk-main' },
            h('h2', { className: 'gk-h' }, material.name),
            h('p', { className: 'gk-meta' }, t('essay.imageOnly')),
          ),
          h('button', { type: 'button', className: 'gk-btn gk-btn--ghost', onClick: onClose }, t('collapse')),
        ),
        h(
          'div',
          { className: 'gk-panel' },
          h(TextField, { label: t('essay.points'), value: points, onChange: setPoints, rows: 4 }),
          h(Field, { label: t('essay.selfScore'), value: selfScore, onChange: setSelfScore, placeholder: 'B' }),
          note === null
            ? null
            : h(
                'div',
                { className: 'gk-note', style: note.ok ? undefined : { color: 'var(--dsw-alias-state-error-primary)' } },
                note.text,
              ),
          model
            ? h('div', { className: 'gk-note' }, `${t('essay.scored', { score: model.score })} ${model.comment}`)
            : null,
          h(
            'div',
            { className: 'gk-actions' },
            h('button', { type: 'button', className: 'gk-btn gk-btn--solid', disabled: busy, onClick: save }, t('essay.save')),
            h('button', { type: 'button', className: 'gk-btn', disabled: busy, onClick: score }, t('essay.model')),
            h(
              'button',
              { type: 'button', className: 'gk-btn gk-btn--dark', 'aria-expanded': showGrade, onClick: () => setShowGrade((value) => !value) },
              t('grade.open'),
            ),
          ),
        ),
        showGrade ? h('div', { className: 'gk-panel' }, h(GradeConfig, { grade, fields, onDone, t })) : null,
      )
    }

    /**
     * 学习计划：先把总任务算平（真题/素材/讲都是有限的），再按月拆到明年 10 月，
     * 再拆到每天。数字来自宿主算好的 `state.study`，页面只负责摆清楚。
     */
    function PlanView({ state, t }) {
      const study = state.study
      const methodCard = (title, lines) =>
        h(
          'div',
          { className: 'gk-item', style: { display: 'block', padding: '10px 12px', marginBottom: 8 } },
          h('p', { className: 'gk-item-stem', style: { marginBottom: 4 } }, title),
          lines.map((line, index) => h('p', { key: index, className: 'gk-kv', style: { margin: '2px 0 0', lineHeight: 1.7 } }, line)),
        )
      const method = [
        h('p', { className: 'gk-label', style: { marginTop: 16 } }, t('plan.method')),
        methodCard(t('plan.curve.title'), [t('plan.curve.data'), t('plan.curve.why')]),
        methodCard(t('plan.recite.title'), [t('plan.recite.how'), t('plan.recite.map')]),
        methodCard(t('plan.times.title'), t('plan.times.rows').split('\n')),
        h('p', { className: 'gk-label', style: { marginTop: 12 } }, t('plan.methodNoteLabel')),
        h('p', { className: 'gk-hint' }, t('plan.methodNote')),
      ]

      // 旧宿主（没重启）拿不到 study：说清原因，别显示"正在读取"。
      if (study === undefined || study === null) {
        return h('div', null, h('p', { className: 'gk-error', role: 'alert' }, t('plan.noStudy')), method)
      }

      const totals = study.totals
      const phaseName = (id) => t(`plan.phase.${id}.name`)
      const stat = (value, label) =>
        h('div', { className: 'gk-stat' }, h('div', { className: 'gk-stat-v' }, String(value)), h('div', { className: 'gk-stat-l', style: { fontWeight: 600 } }, label))

      return h(
        'div',
        { className: 'gk-plan' },
        h('p', { className: 'gk-hint', style: { marginTop: 0 } }, t('plan.intro2', {
          start: study.horizonStart,
          end: study.horizonEnd,
          days: study.totalDays,
        })),

        h('p', { className: 'gk-label', style: { marginTop: 6 } }, t('plan.taskTitle')),
        h(
          'div',
          { className: 'gk-stats', style: { gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' } },
          stat(totals.days, t('plan.t.days', { start: study.horizonStart, end: study.horizonEnd })),
          stat(`${totals.papersHave}/${totals.papers}`, t('plan.t.papers')),
          stat(`${totals.articlesHave}/${totals.articles}`, t('plan.t.articles')),
          stat(`${totals.questions}`, t('plan.t.questions', { exam: totals.examQuestions, essay: totals.essayQuestions })),
        ),

        h('p', { className: 'gk-label', style: { marginTop: 14 } }, t('plan.perDayTitle')),
        h(
          'p',
          { className: 'gk-kv', style: { lineHeight: 1.7 } },
          t('plan.perDayMath', {
            exam: totals.examQuestions,
            days: totals.days,
            per: study.perDay.questions,
            papers: totals.papers,
          }),
        ),
        h(
          'div',
          { className: 'gk-list', style: { marginTop: 8 } },
          [
            ['plan.w.weekday', t('plan.w.weekday', { questions: study.perDay.questions })],
            ['plan.w.sat', t('plan.w.sat')],
            ['plan.w.sun', t('plan.w.sun')],
          ].map(([id, text]) =>
            h(
              'div',
              { key: id, className: 'gk-item', style: { display: 'block', padding: '8px 12px' } },
              h('p', { className: 'gk-kv', style: { margin: 0 } }, text),
            ),
          ),
        ),
        h('p', { className: 'gk-label', style: { marginTop: 10 } }, t('plan.todayTitle', { date: state.today })),
        h(
          'div',
          { className: 'gk-tags', style: { marginTop: 2 } },
          (state.tasks ?? []).map((task) =>
            h(
              'span',
              {
                key: task.id,
                className: 'gk-tag',
                'data-hit': task.status === 'done',
                style: task.status === 'done' ? { opacity: 0.55, textDecoration: 'line-through' } : undefined,
              },
              `${t('minutes', { n: task.minutes })} · ${task.title}`,
            ),
          ),
        ),

        h('p', { className: 'gk-label', style: { marginTop: 16 } }, t('plan.monthsTitle')),
        h(
          'div',
          { className: 'gk-list' },
          study.months.map((month) =>
            h(
              'div',
              {
                key: month.month,
                className: 'gk-item',
                style: {
                  display: 'block',
                  padding: '8px 12px',
                  borderColor: month.active ? 'var(--dsw-alias-brand-primary)' : undefined,
                },
              },
              h(
                'p',
                { className: 'gk-item-stem', style: { marginBottom: 2 } },
                `${month.month} · ${phaseName(month.phase)}${month.active ? ` · ${t('plan.current')}` : ''}`,
              ),
              h(
                'p',
                { className: 'gk-item-meta', style: { margin: 0, lineHeight: 1.7 } },
                [
                  month.papers > 0 ? t('plan.m.exam', { year: month.examYear }) : t('plan.m.rest'),
                  t('plan.m.articles', { n: month.articles }),
                  t('plan.m.done', { done: month.fullDays, n: month.days }),
                ].join(' · '),
              ),
            ),
          ),
        ),
        h('p', { className: 'gk-hint', style: { marginTop: 8 } }, t('plan.monthsNote')),

        ...method,
      )
    }

    function Bars({ rows }) {
      const max = Math.max(1, ...rows.map((row) => row.done))
      return h('div', { className: 'gk-bars' }, rows.map((row) =>
        h(
          'div',
          { key: row.date, className: 'gk-bar', title: `${row.date} · ${row.done}/4` },
          h('div', { className: 'gk-bar-fill', style: { height: `${Math.round((row.done / max) * 100)}%` } }),
          h('div', { className: 'gk-bar-l' }, row.date.slice(5)),
        ),
      ))
    }

    function DataView({ state, busy, onRefresh, t }) {
      const [message, setMessage] = React.useState(null)
      const [working, setWorking] = React.useState('')
      const stats = state.stats
      const pct = (value) => (value === null || value === undefined ? '—' : `${value}%`)
      const advice =
        stats.delta === null
          ? t('stats.adviceUnknown')
          : stats.delta >= 8
            ? t('stats.advicePace')
            : t('stats.adviceKnowledge')

      const run = async (type) => {
        setWorking(type)
        setMessage(null)
        try {
          const payload = await call('POST', `${API}/action`, { type })
          if (type === 'export.run') {
            setMessage({ ok: true, text: t('export.done', { n: payload.events, m: payload.materials, path: payload.path }) })
          } else if (type === 'plan.rebalance') {
            setMessage({
              ok: payload.changed !== false,
              text: payload.changed === false ? t('plan.noProposal') : `${t('plan.done')}${payload.summary}`,
            })
            if (typeof onRefresh === 'function') await onRefresh()
          } else {
            setMessage({
              ok: payload.ok === true,
              text:
                payload.snapshot === null
                  ? t('verify.noSnap')
                  : payload.ok === true
                    ? t('verify.ok', { n: payload.actual.eventCount })
                    : t('verify.bad', { detail: JSON.stringify(payload.diffs) }),
            })
          }
        } catch (caught) {
          setMessage({ ok: false, text: t('export.fail', { why: caught.code === 'network' ? t('error.network') : caught.code }) })
        } finally {
          setWorking('')
        }
      }

      return h(
        'div',
        null,
        h(
          'p',
          { className: 'gk-label', style: { marginTop: 0 } },
          `${t('stats.badges')} · ${(state.badges ?? []).filter((badge) => badge.earned).length}/${(state.badges ?? []).length}`,
        ),
        h(
          'div',
          { className: 'gk-tags', style: { marginTop: 4, marginBottom: 12 } },
          (state.badges ?? []).map((badge) =>
            h(
              'span',
              {
                key: badge.id,
                className: 'gk-tag',
                'data-hit': badge.earned,
                title: badge.earned ? undefined : t('badge.locked'),
                style: badge.earned ? undefined : { opacity: 0.45 },
              },
              t(`badge.${badge.id}`),
            ),
          ),
        ),
        h('div', { className: 'gk-stats' },
          h('div', { className: 'gk-stat' },
            h('div', { className: 'gk-stat-v' }, `${state.xp.total}`),
            h('div', { className: 'gk-stat-l' }, t('stats.xp'))),
          h('div', { className: 'gk-stat' },
            h('div', { className: 'gk-stat-v' }, pct(stats.onTimeRate)),
            h('div', { className: 'gk-stat-l' }, t('stats.ontime'))),
          h('div', { className: 'gk-stat' },
            h('div', { className: 'gk-stat-v' }, `${state.streak.best}`),
            h('div', { className: 'gk-stat-l' }, t('stats.best'))),
        ),
        h('div', { className: 'gk-stats' },
          h('div', { className: 'gk-stat' },
            h('div', { className: 'gk-stat-v' }, pct(stats.timedAccuracy)),
            h('div', { className: 'gk-stat-l' }, t('stats.timed'))),
          h('div', { className: 'gk-stat' },
            h('div', { className: 'gk-stat-v' }, pct(stats.untimedAccuracy)),
            h('div', { className: 'gk-stat-l' }, t('stats.untimed'))),
          h('div', { className: 'gk-stat' },
            h('div', { className: 'gk-stat-v' }, stats.delta === null ? '—' : `${stats.delta} pp`),
            h('div', { className: 'gk-stat-l' }, t('stats.delta'))),
          h('div', { className: 'gk-stat' },
            h('div', { className: 'gk-stat-v' }, pct(stats.timeoutRate)),
            h('div', { className: 'gk-stat-l' }, t('stats.timeout'))),
          h('div', { className: 'gk-stat' },
            h('div', { className: 'gk-stat-v' }, stats.avgSeconds === null ? '—' : `${stats.avgSeconds}s`),
            h('div', { className: 'gk-stat-l' }, t('stats.avg'))),
        ),
        h('p', { className: 'gk-note' }, advice),
        h('p', { className: 'gk-label', style: { marginTop: 14 } }, t('stats.bank')),
        h(
          'p',
          { className: 'gk-kv' },
          t('mat.bank', { n: state.bank?.total ?? 0 }) +
            ' · ' +
            Object.entries(state.bank?.byModule ?? {})
              .map(([module, count]) => `${module} ${count}`)
              .join(' / '),
        ),
        h('p', { className: 'gk-label', style: { marginTop: 14 } }, t('stats.coverage')),
        h(
          'p',
          { className: 'gk-kv' },
          t('stats.untagged', { n: state.untagged ?? 0 }),
        ),
        h(
          'div',
          { className: 'gk-list' },
          (state.lectures ?? [])
            .filter((lecture) => lecture.tally > 0)
            .sort((left, right) => right.tally - left.tally)
            .slice(0, 12)
            .map((lecture) =>
              h(
                'div',
                { key: lecture.key, className: 'gk-item', style: { padding: '4px 10px' } },
                h(
                  'div',
                  { className: 'gk-item-main' },
                  h(
                    'p',
                    { className: 'gk-item-meta', style: { margin: 0 } },
                    `${lecture.module} · 第 ${lecture.no} 讲 ${lecture.title} · ${lecture.tally} 题`,
                  ),
                ),
              ),
            ),
        ),
        h('p', { className: 'gk-label', style: { marginTop: 14 } }, t('stats.week')),
        h(Bars, { rows: stats.last7 }),
        h('p', { className: 'gk-label', style: { marginTop: 16 } }, t('stats.trend')),
        (state.trend ?? []).every((day) => day.rate === null)
          ? h('p', { className: 'gk-kv' }, t('stats.trendEmpty'))
          : h(
              'div',
              { className: 'gk-bars' },
              (state.trend ?? []).map((day) =>
                h(
                  'div',
                  {
                    key: day.date,
                    className: 'gk-bar',
                    title: `${day.date} · ${day.rate === null ? '—' : `${day.rate}%`}`,
                  },
                  h('div', {
                    className: 'gk-bar-fill',
                    style: { height: `${day.rate ?? 0}%`, opacity: day.rate === null ? 0.25 : 0.9 },
                  }),
                  h('div', { className: 'gk-bar-l' }, day.date.slice(5)),
                ),
              ),
            ),
        h('p', { className: 'gk-label', style: { marginTop: 16 } }, t('week.title')),
        h(
          'div',
          { className: 'gk-list' },
          (state.week ?? []).map((day) =>
            h(
              'div',
              {
                key: day.date,
                className: 'gk-item',
                style: {
                  padding: '6px 10px',
                  borderColor: day.isToday ? 'var(--dsw-alias-brand-primary)' : undefined,
                },
              },
              h(
                'div',
                { className: 'gk-item-main' },
                h(
                  'p',
                  { className: 'gk-item-meta', style: { margin: 0 } },
                  `${day.date} · ${t('week.done', { n: day.done, total: state.completion.total })} · ${day.done >= 2 ? t('week.checkin') : t('week.miss')}`,
                ),
              ),
            ),
          ),
        ),
        h('p', { className: 'gk-label', style: { marginTop: 16 } }, t('stats.path')),
        h('code', { className: 'gk-code' }, state.dataRoot),
        h('code', { className: 'gk-code' }, state.eventsFile),
        h('p', { className: 'gk-kv', style: { marginTop: 8 } }, t('stats.pathHint')),
        h('p', { className: 'gk-label', style: { marginTop: 16 } }, t('stats.extract')),
        h('code', { className: 'gk-code' }, state.python.path),
        state.python.available ? null : h('p', { className: 'gk-kv gk-kv--bad', style: { marginTop: 6 } }, t('stats.extractMissing')),
        h(
          'div',
          { className: 'gk-actions' },
          h(
            'button',
            { type: 'button', className: 'gk-btn', disabled: working !== '', onClick: () => run('export.run') },
            working === 'export.run' ? t('saving') : t('export.run'),
          ),
          h(
            'button',
            { type: 'button', className: 'gk-btn', disabled: working !== '', onClick: () => run('verify.run') },
            working === 'verify.run' ? t('saving') : t('verify.run'),
          ),
        ),
        message === null
          ? null
          : h(
              'div',
              { className: 'gk-note', style: message.ok ? undefined : { color: 'var(--dsw-alias-state-error-primary)' } },
              message.text,
            ),
        h('div', { className: 'gk-actions' },
          h('button', { type: 'button', className: 'gk-btn', disabled: busy, onClick: onRefresh }, t('refresh')),
        ),
      )
    }

    function TaskCard({ task, index, state, onState, onGoErrors, onGoMaterials, t }) {
      const [open, setOpen] = React.useState(false)
      const done = task.status === 'done'
      // 素材精读 has no body to expand: the button itself jumps to the 素材 tab.
      const jumps = task.kind === 'article'
      // A finished practice block stays openable so its summary and re-draw stay reachable.
      const openable = !done || task.kind !== 'new'

      const body =
        task.kind === 'review'
          ? h(ReviewBody, { state, t, onDone: onState })
          : task.kind === 'new'
            ? h(NewCardBody, { onDone: onState, t, initialTitle: state.unitTitle })
            : task.kind === 'lecture'
              ? h(LectureBody, { lecture: state.lecture, onDone: onState, t })
              : task.kind === 'framework-gate'
                ? h(FrameworkGate, { state, practice: state.practice, onDone: onState, t })
                : task.kind === 'practice-pending'
                  ? h(PendingBody, { practice: state.practice, onDone: onState, onGoErrors, t })
                  : task.kind === 'practice'
                    ? state.practice === null || state.practice.ready === false
                      ? h(PendingBody, { practice: state.practice, onDone: onState, onGoErrors, t })
                      : h(PracticeBody, { state, practice: state.practice, onDone: onState, onGoErrors, t })
                    : h(OutputBody, { state, onDone: onState, t })

      return h(
        'section',
        { className: 'gk-card', 'data-status': done ? 'done' : 'todo', 'data-active': open ? 'true' : 'false' },
        h(
          'div',
          { className: 'gk-row' },
          h('span', { className: 'gk-num' }, done ? '✓' : String(index + 1)),
          h(
            'div',
            { className: 'gk-main' },
            h('h2', { className: 'gk-h' }, task.title),
            h('p', { className: 'gk-meta' }, task.minutes > 0 ? t('minutes', { n: task.minutes }) : ''),
            h('p', { className: 'gk-hint' }, task.hint),
          ),
          jumps
            ? h(
                'button',
                { type: 'button', className: 'gk-btn gk-btn--solid', onClick: onGoMaterials },
                done ? t('gk.open') : t('start'),
              )
            : openable
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'gk-btn',
                    onClick: () => setOpen((value) => !value),
                    'aria-expanded': open,
                  },
                  open ? t('collapse') : done ? t('gk.open') : t('start'),
                )
              : h('span', { className: 'gk-kv gk-kv--good' }, t('done')),
        ),
        !jumps && open && openable ? h('div', { className: 'gk-panel' }, body) : null,
      )
    }

    function OutputBody({ state, onDone, t }) {
      const [text, setText] = React.useState('')
      const [check, setCheck] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [level, setLevel] = React.useState('L1')
      const output = state.output
      const levels = state.levels ?? []

      const submit = async () => {
        setError(null)
        setBusy(true)
        try {
          const payload = await call('POST', `${API}/action`, { type: 'output.submit', text, level })
          setCheck(payload.check)
          onDone(payload.state)
        } catch (caught) {
          setError(
            caught.code === 'network'
              ? t('error.network')
              : caught.code === 'no-unit'
                ? t('output.needUnit')
                : t('errorSave'),
          )
        } finally {
          setBusy(false)
        }
      }

      const why =
        check === null
          ? ''
          : [
              check.chars < check.minChars ? t('output.whyChars') : null,
              check.passed ? null : t('output.whyKeywords'),
              check.markerOk === false ? t('output.whyMarkers') : null,
            ]
              .filter(Boolean)
              .join(' / ')

      return h(
        'div',
        null,
        h(
          'div',
          { className: 'gk-actions', style: { marginTop: 10 } },
          h('span', { className: 'gk-label', style: { margin: 0 } }, t('lvl.label')),
          levels.map((entry) =>
            h(
              'button',
              {
                key: entry.level,
                type: 'button',
                className: 'gk-btn',
                'aria-pressed': level === entry.level,
                style: level === entry.level ? { background: 'var(--dsw-alias-bg-layer-2)' } : undefined,
                onClick: () => setLevel(entry.level),
              },
              `${entry.level} · ${entry.chars}`,
            ),
          ),
        ),
        h('p', { className: 'gk-kv', style: { marginTop: 6 } }, t('lvl.hint')),
        h(FocusArea, {
          value: text,
          onChange: setText,
          label: `${t('output.label')} — ${output.title}`,
          placeholder: t('output.placeholder'),
        }),
        output.keywords.length === 0
          ? null
          : h('div', { className: 'gk-tags' }, output.keywords.map((word) =>
              h('span', { key: word, className: 'gk-tag', 'data-hit': check ? text.includes(word) : false }, word),
            )),
        error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
        h(
          'div',
          { className: 'gk-actions' },
          h(
            'button',
            { type: 'button', className: 'gk-btn gk-btn--solid', disabled: busy || text.trim() === '', onClick: submit },
            t('output.submit'),
          ),
          h('span', { className: 'gk-kv' }, t('output.chars', { n: text.length, min: check?.minChars ?? output.minChars })),
        ),
        check === null
          ? null
          : h('div', { className: 'gk-note' }, check.passed ? t('output.pass') : t('output.fail', { why })),
      )
    }

    /** 计划、日历、数据合成一个页；日历/数据是计划的子页。 */
    function PlanTabs({ state, t, busy, onRefresh }) {
      const [sub, setSub] = React.useState('plan')
      const tabs = [
        ['plan', 'plan.subPlan'],
        ['calendar', 'tabCalendar'],
        ['data', 'tabData'],
      ]
      return h(
        'div',
        null,
        h(
          'div',
          { className: 'gk-tags', style: { marginBottom: 10, gap: 4 } },
          tabs.map(([id, key]) =>
            h(
              'button',
              {
                key: id,
                type: 'button',
                className: 'gk-tag',
                'data-hit': sub === id,
                onClick: () => setSub(id),
                style: {
                  border: 0,
                  cursor: 'pointer',
                  font: 'inherit',
                  fontSize: 12,
                  padding: '3px 10px',
                  background: sub === id ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-bg-layer-2)',
                  color: sub === id ? '#fff' : 'var(--dsw-alias-label-secondary)',
                },
              },
              t(key),
            ),
          ),
        ),
        sub === 'calendar'
          ? h(CalendarView, { state, t })
          : sub === 'data'
            ? h(DataView, { state, busy, onRefresh, t })
            : h(PlanView, { state, t }),
      )
    }

    function Page() {
      const ctx = React.useContext(Ctx)
      const { t } = useTranslate(ctx)
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [tab, setTabState] = React.useState(
        ['today', 'plan', 'errors', 'materials', 'exams'].includes(lastTab) ? lastTab : 'today',
      )
      const setTab = React.useCallback((next) => {
        lastTab = next
        setTabState(next)
      }, [])
      /** Open one article from another page (错题 → 来源文章). */
      const openMaterial = (id) => {
        lastOpenId = id
        lastEditing = true
        setTab('materials')
      }
      const [busy, setBusy] = React.useState(false)

      const load = React.useCallback(async () => {
        try {
          const payload = await call('GET', `${API}/state`)
          setState(payload)
          setError(null)
        } catch (caught) {
          setError(caught.code === 'network' ? t('error.network') : t('errorLoad'))
        }
      }, [t])

      React.useEffect(() => {
        load()
      }, [load])

      const applyState = React.useCallback((next) => {
        if (next) setState(next)
      }, [])

      const refresh = async () => {
        setBusy(true)
        await load()
        setBusy(false)
      }

      const header = h(
        'header',
        { className: 'gk-head', style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
        h('p', { className: 'gk-sub' }, state === null ? t('loading') : t('page.subtitle', { n: state.completion.total })),
        state === null
          ? null
          : h(
              'div',
              { className: 'gk-meters' },
              h('span', { className: `gk-chip ${state.streak.qualified ? 'gk-chip--on' : ''}` },
                t('streak', { n: state.streak.days })),
              h('span', { className: 'gk-chip' }, t('streakBest', { n: state.streak.best })),
              h('span', { className: 'gk-chip' }, t('lv', { n: state.xp.level })),
              h('span', { className: 'gk-chip' }, t('doneCount', { done: state.completion.done, total: state.completion.total })),
              h('span', { className: 'gk-chip' }, state.today),
              h('span', { className: 'gk-chip' }, BUILD),
            ),
      )

      if (state === null) {
        return h(
          'div',
          { className: 'gk-root' },
          h('style', null, CSS),
          header,
          h(
            'div',
            { className: 'gk-body' },
            error === null
              ? h('p', { className: 'gk-loading' }, t('loading'))
              : h('div', null,
                  h('p', { className: 'gk-error', role: 'alert' }, error),
                  h('button', { type: 'button', className: 'gk-btn', onClick: load }, t('retry')),
                ),
          ),
        )
      }

      const todayBody = h(
        'div',
        null,
        error === null ? null : h('p', { className: 'gk-error', role: 'alert' }, error),
        state.queue.overdue > 0
          ? h(
              'p',
              { className: 'gk-error', role: 'alert' },
              t('queue.overdue', { n: state.queue.overdue, date: state.queue.oldestOverdue ?? '' }),
            )
          : null,
        state.tasks.map((task, index) =>
          h(TaskCard, {
            key: task.id,
            task,
            index,
            state,
            t,
            onState: applyState,
            onGoErrors: () => setTab('errors'),
            onGoMaterials: () => setTab('materials'),
          }),
        ),
        h(
          'p',
          { className: 'gk-kv', style: { marginTop: 10 } },
          `${t('queue.label')}：` +
            (state.queue.total === 0
              ? t('queue.none')
              : t('queue.today', { n: state.queue.dueToday }) +
                (state.queue.nextDue ? ` · ${t('queue.next', { date: state.queue.nextDue })}` : '')),
        ),
      )

      return h(
        'div',
        { className: 'gk-root' },
        h('style', null, CSS),
        header,
        h(
          'div',
          { className: 'gk-tabs', role: 'tablist' },
          [
            ['today', 'tabToday'],
            ['plan', 'tabPlan'],
            ['errors', 'tabErrors'],
            ['materials', 'tabMaterials'],
            ['exams', 'tabExams'],
          ].map(([id, key]) =>
            h(
              'button',
              {
                key: id,
                type: 'button',
                role: 'tab',
                className: 'gk-tab',
                'aria-selected': tab === id,
                onClick: () => setTab(id),
              },
              t(key),
            ),
          ),
        ),
        h(
          'div',
          { className: 'gk-body' },
          tab === 'today'
            ? todayBody
            : tab === 'plan'
              ? h(PlanTabs, { state, t, busy, onRefresh: refresh })
              : tab === 'errors'
                ? h(ErrorsView, { state, onDone: applyState, t, onOpenMaterial: openMaterial })
                : tab === 'materials'
                  ? h(MaterialsView, { key: 'materials', state, onDone: applyState, t, kind: 'article' })
                  : tab === 'exams'
                    ? h(MaterialsView, { key: 'exams', state, onDone: applyState, t, kind: 'exam' })
                    : null,
        ),
      )
    }

    // 一个渲染错误不应该把整个 DSH 客户端带崩：包一层错误边界，只坏这个面板。
    class PanelBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }
      static getDerivedStateFromError(error) {
        return { error }
      }
      componentDidCatch(error) {
        console.error('focus-loop panel error:', error)
      }
      render() {
        if (this.state.error !== null) {
          return h(
            'div',
            { className: 'gk-root' },
            h('style', null, CSS),
            h(
              'p',
              { className: 'gk-error', role: 'alert' },
              '面板渲染出错：' + String(this.state.error?.message ?? this.state.error),
            ),
          )
        }
        return this.props.children
      }
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, DICTIONARIES))
      const translate = ctx.locale.bind(NS)

      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 6, label: () => translate('panel') },
          GkIcon,
        ),
      )

      ctx.slots.inject('main', () =>
        ctx.slots.register(
          { name: 'main', key: PANEL_ID },
          () => h(PanelBoundary, null, h(Ctx.Provider, { value: ctx }, h(Page))),
        ),
      )
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
