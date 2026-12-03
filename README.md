# focus-loop

DSH 侧边栏里的个人学习面板。打开就是**今日 3 件事**：到期复习、定向练习、费曼输出。每一件的完成都由产出决定，不是点一下勾。

## 能做什么

- **今日 3 件事**：按顺序排列，每件 ≤ 15 分钟，可断点续做；做完两件就算当天打卡。
- **到期复习**：录知识点卡（标题 + 关键词 + 要点），第二天进队列；闭卷先写 → 对照 → **关掉要点重答一次**，第二次才计入。
- **错题归因**：录错题时必须归到某一个微技能（"粗心"不是选项）；系统只从你录的题里出题。
- **定向限时练习**：每天只练最弱的那个微技能，2–4 题，单题有红线（常识 30s / 言语 45s / 数量 90s / 判断 60s / 资料 90s），超时算错。
- **节奏判断**：同时记录限时与不限时（错题复盘）正确率，差值 ≥ 8 个百分点就提示"明天主攻节奏"。
- **真实统计**：经验值、等级、连续打卡、7 日完成率、首次即过率，全部从事件日志算出来。
- **素材与真题**：录入文章（粘贴、上传 txt/md/docx/pdf，或从人民日报版面抓取），按主题拆解；可从第三方 GitHub 镜像导入国考真题 PDF。

## 安装

需要带插件系统的 DSH（`dsh web` 或 DSH Desktop），版本见 `package.json` 的 `engines.dsh`。

从 npm 安装（发布后）：

```sh
dsh plugin --profile web add @zhangxij/dsh-focus-loop
```

从本地源码安装（开发时）：

```sh
dsh plugin --profile web add file:D:\path\to\focus-loop\plugin
```

装完重启或刷新 DSH，左侧栏出现 **focus-loop** 入口。旧包名 `@local/focus-loop` 装的版本要先在插件管理里移除再装，否则两份会同时存在。

## 数据在哪

按顺序取第一个可用的目录：

1. 插件配置 `config.dataRoot`（`cordis.patch.yml` 里的 `config.dataRoot`）；
2. 环境变量 `DSH_FOCUS_LOOP_DATA`；
3. 仓库内 `data/`——**仅开发时**：插件目录不在 `node_modules` 里、且该目录已存在；
4. 用户目录 `~/.focus-loop`（Windows 上是 `C:\Users\<你的用户名>\.focus-loop`）。

任何一步解析到 `node_modules` 里，都会退回 `~/.focus-loop`。安装后的包不会往自己的安装目录写数据。

目录结构：

| 路径 | 作用 |
| --- | --- |
| `events/YYYY-MM.jsonl` | 追加式事件日志，一行一个动作，永不改写 |
| `state/snapshot.json` | 派生缓存，可删，下次请求会从事件重建 |
| `state/sources.json` | 抓取源设置 |
| `materials/` | 上传或抓取到的原文附件 |

- 备份：关掉 DSH，复制整个数据目录。
- 重置：关掉 DSH，删掉数据目录。
- 从旧版升级：旧版把数据写在插件目录以外的固定路径。想接着用旧记录，把 `DSH_FOCUS_LOOP_DATA` 指向那个目录再启动；或者把旧目录里的 `events/`、`materials/` 复制到新数据目录。
- 卸载插件不会删除数据目录，需要手动清理。

## 隐私与权限

- **默认不联网**：打开面板、复习、练习、看统计都不会发出外部请求；没有遥测、没有统计上报、没有第三方 API Key。
- **只有你主动点才联网**：抓取人民日报评论会请求 `paper.people.com.cn`；导入国考真题会请求 `api.github.com`（第三方整理镜像）。失败只报错，不重试风暴，不走代理、不伪装 UA、不抓需要登录的内容。
- **HTTP 路由**：只注册同源前缀 `/focus-loop/*`（`state` / `action` / `models` / `exams` / `upload` / `material`），不监听独立端口。每个请求先做 `Origin` 与 `Host` 同源校验（跨站 403），再调用 `ctx.connection.requestRejection(req)` 做 DSH 访问检查（无有效 DSH 凭据 401，跨站 403），都发生在任何路由逻辑之前；连接服务不可用时返回 503 失败关闭。请求体上限 256 KiB，上传上限 32 MiB，只接受 `application/json`（上传除外）。
- **客户端请求走 DSH 连接**：浏览器端优先用承载方暴露的 `__DSH_TRANSPORT__.fetch`，否则用同源 `fetch` 带上 DSH 的 `dsh-auth-*` 会话凭据；不存在裸发到别处的请求。
- **文件访问**：只读写上面那个数据目录；不扫描其他目录、不写 `node_modules`、不读取其他插件的数据。
- **模型**：文章拆解和申论评分通过 DSH 当前配置的模型服务完成，插件不直连任何模型 API，也不保存对话记录。
- **图片**：上传的图片只作为申论扫描件保存，本机不做 OCR。

## 已知限制

- 只支持 Web 端（`dsh.client.platform` 为 `web`）。
- docx / pdf 的文字抽取依赖本机 Python 与 `pypdf`（可用 `DSH_FOCUS_LOOP_PYTHON` 指定解释器）。缺失时文件仍会保存，但正文为空并给出提示；txt / md 不需要 Python。
- 人民日报版面页和 GitHub 镜像都是第三方内容，对方改版、删库或限流时会导入失败（错误码会显示在界面上）。
- 费曼检查是**形式检查**（关键词 + 字数），不判断你讲得对不对。
- 数据是本机单机存储，不跨设备同步，也不含多人协作。
- 不跑后台进程、不做系统定时推送；DSH 不开它就不工作。

## 开发

```sh
npm run check            # node --check index.js / client.js / seed.js
npm pack --dry-run       # 检查发布文件清单
node seed.js             # 往插件目录 data/ 写一份演示事件（不会碰 ~/.focus-loop）
node seed.js --dir D:\tmp\focus-loop-demo --force
```

`seed.js` 只给本地开发和截图用：它默认写 `data/`，从不写用户目录。演示数据与运行时格式完全一致（`events/*.jsonl`），重启 DSH 就能直接看到。

## 许可

MIT，见 [LICENSE](LICENSE)。
