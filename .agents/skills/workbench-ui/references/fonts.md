# 字体

设计稿从 Google Fonts 载入 Inter / Public Sans / JetBrains Mono。插件在宿主页面内渲染、不载远端字体，因此 `tailwind.config.cjs` 的 `fontFamily` 保留设计稿的族名在首位，逐级回退到平台等价字体（`font-headline` 等 class 仍可逐字抄）。

**正文用衬线，界面用无衬线，两者不可互换。** 正文（`.dn-prose-edit`）走 `--dn-font-serif`，控件、标签、行内标记 chip 走 `--dn-font`。理由不是审美偏好：中文笔画横画密集，带笔锋的衬线体（宋体的横细竖粗、楷体的起收笔）撑开字内部空间，长段落才不糊成灰块；等重无衬线（苹方）在 17px 长行下会糊。同时这也是界面与稿件的区分——控件一律无衬线，读到一段衬线就知道那是正文。设计稿的正文本来写的就是 `font-serif`，实现早先误用了 `--dn-font`。

- **字体栈必须 CJK 优先**：`"LXGW WenKai Mono", "LXGW WenKai", "Source Han Serif SC", "Noto Serif SC", "Songti SC", STSong, SimSun, serif`。拉丁优先的栈会让汉字落到回退字体、而引号与数字出自另一款字，两者对不齐。
- **正文嫌粗时，先查这一族还有没有更细的档，不要只往下调数字。** 已实测：`Noto Serif SC` 可变字体的默认实例就是 200，`font-weight` 从 100 到 350 渲染出的像素完全相同——继续调数字既不生效也不报错。判据是 `CSS.getPlatformFontsForNode` 报出的 postScriptName 有没有变，不是 CSS 里写了什么。`霞鹜文楷` 只有 400/500，同理：`.dn-prose-edit` 上的 `font-weight: 300` 对它空转，只为回退到 Noto 的机器保留。
- **字体文件不进仓库，也不靠描边伪造更细的字重。** 落霞孤鹜随 `the host theme package` 打包、由宿主按主题自己的字体目录提供，插件只写族名。用 `-webkit-text-stroke` 描背景色削细笔画会让笔画边缘发灰，已评估并否掉。
- **`tailwind.config.cjs` 的 `serif` 必须指向同一套栈**：Tailwind 默认 `serif` 以 Georgia 开头、没有汉字，设计稿的 `font-serif` class 会落进浏览器自选的兜底。视图经 class 取字体、CSS 经 token 取字体，两处必须一致。
- 字体 token 只在浅色块声明一次，深色块不重复——字体不随配色方案变化，颜色才变。
- chip（`.dn-prose-anchor`）**保持无衬线**：它是插在句子里的批注，不是正文的一部分，字面差异正是它该有的区分。