# Claude Interaction Translator

[English](README.en.md) · 简体中文

由 [whiteCcinn](https://github.com/whiteCcinn) 维护的 Claude Code 交互翻译插件。分别配置输入语言、交给 Claude 的语言、Claude 回复语言和最终显示语言，翻译后端可选本地 Codex CLI 或 OpenAI 兼容 API。

项目仓库：[whiteCcinn/claude-interaction-translator](https://github.com/whiteCcinn/claude-interaction-translator)。安装时使用以下标识：

| 标识 | 名称 |
| --- | --- |
| 项目 / marketplace | `claude-interaction-translator` |
| 插件名 | `interaction-translator` |
| 完整安装 ID | `interaction-translator@claude-interaction-translator` |

```text
中文输入 → 英文提示词 → Claude 英文回复 → 中文界面
                         └→ 模型历史保留原始英文回复
```

四段语言均可修改；支持中文、英文、日文、法文，输入还支持自动识别。默认保留输出原文，点击按钮才翻译；`display-only` 的译文只在界面显示，不写回模型历史。

## 1. 准备环境

- 安装并登录 Claude Code。当前验证基线为 **Claude Code 2.1.325**；后续版本需兼容其原生 Mods API。
- 使用 Codex CLI 翻译时，在运行 Claude Code 的同一环境中安装并登录 Codex。当前调用方式在 Codex CLI 0.166.0 上验证。
- 使用 API 翻译时，准备翻译服务的接口地址、模型 ID 和 API Key。Claude 自己的登录与模型配置继续按原来的方式使用。

## 2. 安装：先选择一种翻译后端

下面的命令在系统终端执行。先添加 marketplace：

```bash
claude plugin marketplace add whiteCcinn/claude-interaction-translator
```

然后选择下面一种安装方式。默认安装到用户范围；需要项目范围时追加 `--scope project`。

### 方式 A：本地 Codex CLI

检查 Codex 状态；尚未登录时先运行 `codex login`：

```bash
codex --version
codex login status
claude plugin install interaction-translator@claude-interaction-translator \
  --config backend=codex-cli
```

该模式通过 `codex exec` 复用本地 Codex 的认证和服务配置，不需要填写翻译 API Key。CLI 仍会访问其配置的模型服务，本地 CLI 模式不等于离线推理。

### 方式 B：翻译 API

```bash
claude plugin install interaction-translator@claude-interaction-translator \
  --config backend=api
```

随后按下一节配置接口和密钥。不指定 `backend` 时，插件默认使用 `api`。

安装完成后运行 `claude`。已有会话可输入 `/reload-plugins` 加载插件。查看安装状态：

```bash
claude plugin list
```

## 3. 首次配置和后续修改

在 **Claude Code 会话内**输入：

```text
/plugin configure interaction-translator@claude-interaction-translator
```

也可以通过 `/plugin` → Installed → 本插件 → Configure options，或 `/config` 修改。选择后端、语言和对应字段，最后保存。保存后按提示重新加载；在会话外修改配置时，重新启动 Claude 或运行 `/reload-plugins`。

### 通用语言配置

| 配置项 | 配置键 | 默认值 / 用途 |
| --- | --- | --- |
| Input language | `input_language` | `cn`；输入语言，也可选 `auto` |
| Claude prompt language | `language` | `en`；输入翻译后交给 Claude 的语言 |
| Claude reply language | `claude_language` | `same-as-prompt`；默认要求英文回复 |
| Output language | `output_language` | `cn`；你在界面读到的语言 |
| Output translation mode | `output_mode` | `display-only`；界面译文与模型历史分离 |
| Display translation trigger | `output_trigger` | 仅控制助手回复：`manual` 点击翻译（默认）；`final` 只自动翻译本轮最后答复；`auto` 自动翻译新回复。选择面板始终独立自动翻译；仅 `display-only` 生效 |

语言代码：`cn` 简体中文、`en` 英文、`jp` 日文、`fr` 法文。例如中文输入、日文输出，只需把 Output language 改为 `jp`。选择 `same-as-claude`，或将回复语言和输出语言设为相同值，可跳过输出翻译。

### Codex CLI 配置

将 Translation backend 设为 `codex-cli`：

| 配置项 | 选择方式 |
| --- | --- |
| Codex executable | 默认“跟随本地配置”，使用 `PATH` 中的 `codex`；也可手动指定可执行文件绝对路径 |
| Codex translation model | 默认“跟随本地配置”；也可选模型预设或“手动输入” |
| Codex reasoning effort | 默认“跟随本地配置”；可选 `low / medium / high / xhigh / max` 或手动值 |
| Codex Fast mode | 默认“跟随本地配置”；`on` 请求 Fast，`off` 关闭本次翻译的 Fast |
| Codex translation timeout (seconds) | `codex_timeout_seconds`，默认 `120`；填写 `1–600` 的整数，单位为秒；长回复可设为 `300` 或 `600` |

选择“手动输入”后，在紧邻的“手动值”行填写内容。可执行文件只填路径，不加引号或参数；手动值行在未启用时可以留空。

当前模型预设为 `gpt-6.1-sol / gpt-6.1-terra / gpt-6-astra / gpt-6-luna`。模型、推理等级和 Fast 的支持情况取决于你的账号、模型和服务；手动输入可使用其他模型 ID。Fast 可能增加用量，不保证实际提速。

例如在安装时为翻译单独指定较低推理等级：

```bash
claude plugin install interaction-translator@claude-interaction-translator \
  --config backend=codex-cli \
  --config codex_reasoning_effort=low
```

这些选项同时作用于输入、输出和选择面板翻译，不修改本地 Codex 配置文件，也不修改 Claude 的主模型。每次 CLI 翻译使用临时会话，默认最多等待 120 秒；失败不会回退到 API。

长回复等待不足时，在 `/plugin configure interaction-translator@claude-interaction-translator` 中将 **Codex translation timeout (seconds)** 改为 `300` 或 `600`，保存后运行 `/reload-plugins` 或重启 Claude。也可在安装时传入 `--config codex_timeout_seconds=300`。这是一次翻译及其补译共用的 CLI 等待预算，补译只使用剩余时间，宿主单次调用上限为 600 秒；API 后端不使用此设置。

输出失败会区分等待超时（显示实际秒数）、CLI 退出码、空译文、输出截断和路径／代码或选择面板校验失败。超时以本次调用报错且已达到等待时限为依据；旧版本的通用失败提示无法事后确定是否超时。增加等待时间只能改善等待不足，其他失败需要按具体原因处理。

### API 配置

将 Translation backend 设为 `api`：

| 配置项 | 选择方式 |
| --- | --- |
| API URL | 默认 GLM 地址，或选择“手动输入”并填写完整 `chat/completions` URL |
| Translation model | 默认 `glm-5.3-flash`，或手动填写模型 ID |
| API Key source | 默认“自动读取凭据”；手动模式只使用原生安全输入框中的 Key |
| API Key | 填写翻译服务的 Key，使用原生遮罩与安全存储 |
| Reasoning effort | 仅 API 使用，默认 `low`；`default` 表示不发送该字段 |

内置 API 地址：`https://open.bigmodel.cn/api/coding/paas/v4/chat/completions`。更换服务时，URL 和模型都选择“手动输入”，再填写各自的手动值。接口需兼容 OpenAI Chat Completions，并返回 `choices[0].message.content`。

自动凭据来源依次为安全配置、`TRANSLATOR_API_KEY` 环境变量、插件目录的 `.env`。推荐使用原生安全输入框，避免把密钥写入仓库。更多接入方式见[模型接入说明](docs/integration.md)。

## 4. 日常使用和显示模式

完成安装和配置后，日常直接运行 `claude`，正常发送问题即可。例如“请用两句话解释 HTTP”。输入框上方会显示输入翻译进度，随后 Claude 生成回复。默认 **不自动翻译助手回复**，原文直接显示，只有点击“翻译”才调用翻译后端；原生选择面板会独立自动翻译。等待和翻译期间仍可阅读原文，完整译文通过校验后再替换对应正文。

全屏界面可以直接点击回复旁的“翻译”。普通终端使用输入框上方的“翻译回复”：按 `Ctrl+X` 后按 `Tab` 聚焦按钮，再按 `t`；有多条待译回复时，用“上一条 / 下一条”（`p / n`）选择，上方短句显示本次目标。插件不会翻译整段聊天记录。需要恢复自动翻译时，在配置里将 **Display translation trigger** 改为 `auto`。

在 `display-only` 模式下，翻译完成后可点击「查看原文」核对该条回复，再点「查看译文」切回。普通终端可聚焦输入框上方的控件后按 `v` 切换，也可用“上一条 / 下一条”选择要核对的回复。切换复用已有译文，无需重新翻译。

选择 **`final`** 可以在本轮任务正常结束时，只自动翻译最后一条助手答复，过程输出仍手动翻译；选择面板独立自动翻译。运行中继续追问时，只要追问还在翻译、排队或等待交付，就先不自动翻译中间答复；等追问都处理完，再翻译最新的最终答复。依照原生结束事件判断，不以停顿或超时猜测。中断、报错、截断、子代理结束、恢复的历史不会触发这项自动翻译。

新追问会撤销旧答复尚未完成的自动翻译；已经发给后端的请求可能继续运行，但过期结果不会替换正文。因此，若追问发生在翻译已经启动后，后端可能收到两次请求。宿主没有逐条通知排队消息被取消的接口；取消后若交付状态仍有遗留，插件会保守保留手动入口，需先处理排队内容或重启会话。

翻译期间可以滚动查看其他内容：已请求的翻译不会因回复移出屏幕而取消，完成后暂存在显示缓存中，滚回时直接显示译文。未请求、尚未开始的普通自动翻译可在离屏时撤销，避免翻译无人查看的内容。缓存有容量上限；浏览历史时会优先回收未翻译的空闲条目。

输入框中按 ↑ / ↓ 回看历史时，会保留你输入时的原文；Claude 收到的正文仍是译文。排队输入和正常插件热重载也保留这一行为。之前已经存成译文的历史不会自动恢复。

新输入翻译并成功交付后，聊天记录中的输入回显会显示两部分：上方“原文”，下方“译文”。请求正文仍只使用译文，双语回显不写入模型上下文，也不改变 ↑ / ↓ 的原文历史。原文与译文完全相同时不重复显示，命令仍保持原样。尚未交付的队列预览继续显示原文。

双语回显复用本次已完成的输入翻译，不增加翻译请求。显示缓存最多保留 128 条、2 MiB；缓存回收、插件重载或恢复会话后按原生方式显示，不会为了补齐旧回显而重新翻译。超长或无法精确对应的输入同样保留原生显示。

任务运行中可以直接发送文字或带截图的追问。截图追问的正文先翻译再进 Claude 的原生队列，图片随消息交付。发送后的聊天回显可显示原文和译文，队列预览和 ↑ 调出的输入历史使用译文。纯文字追问的队列预览和输入历史仍使用原文。带文档或音频的追问若需要翻译，请等本轮任务结束再发。

输入翻译前会在本地检查正文语言。能明确判断输入已是目标提示词语言时，直接保留原文，不调用翻译 API 或 Codex，也不显示输入翻译进度。例如目标为英文时，英文输入可以直接发送；Claude 的回复语言仍按配置执行。代码、路径和 URL 不参与语言判断；混合语言、判断不确定或超过本地检测范围的输入继续走正常翻译。

目标提示词语言为英文或法文时，如果普通输入的译文仍明显是中文或日文正文，插件会用原文自动补译一次。Codex CLI 补译只使用剩余的超时预算。能通过校验的译文才会提交，仍未通过语言校验时会提示 `TR_INPUT_LANGUAGE`。代码、路径和 URL 不参与语言判断。

| 模式 | 交互界面 | 模型历史 | `claude -p` |
| --- | --- | --- | --- |
| `display-only`（默认） | 助手回复按 `manual / final / auto`；选择面板始终自动翻译 | 保留 Claude 原始回复，默认英文 | 输出原始回复，不调用输出翻译 |
| `conversation` | 显示译文 | 写入译文，后续模型会读到译文 | 输出译文 |

回复语言通过指令引导；保留原始回复并不保证模型生成的每个字符都是英文。显示翻译不改写已保存的会话内容，验证显示模式时建议使用新会话。

输入翻译失败会停止本次提交；显示翻译失败会保留原文并提示错误，可按按钮重试，重试期间也保留原文。代码、路径和 URL 会保护并还原；纯代码或代码边界不完整的可见块保留原文。命令、空输入和以 `! / #` 开头的输入直接放行。

助手有时会用 Markdown 代码块对齐流程步骤。对于已闭合、未标语言或标为 `text`、`txt`、`plaintext` 的块，插件会识别从 1 开始连续编号的多步说明，翻译步骤和缩进的补充说明，保留编号、缩进和箭头。流程图、字段格式、程序代码和无法确定的块仍保留原文。这项识别仅用于助手回复，适用于 `display-only` 和 `conversation`。

显示模式下，若只有一个片段未通过校验且已有通过的片段，可点击「查看部分译文」。部分译文会显示通过段数，并在未通过片段的位置显示原文。点击「查看原文」可切回整条原文。普通终端可聚焦输入框上方的控件后按 `v` 切换。

仅显示模式的终端译文会把 Markdown 表格里的 `<br>` 展开为同一列的续行。复制诊断或读取会话历史时，原始 Markdown 仍完整保留。

失败提示会显示具体原因和固定错误码，例如 `TR_CLI_TIMEOUT`（CLI 等待超时）、`TR_CLI_EXIT`（CLI 异常退出）、`TR_API_HTTP`（接口 HTTP 错误）、`TR_API_REQUEST`（请求未能完成）、`TR_API_RESPONSE`（响应无效或为空）、`TR_SEGMENT_INVALID`（正文块补译后仍不完整）、`TR_TEXT_INVALID`（选择面板或响应边界校验失败）。HTTP 错误会显示状态码，CLI 异常会显示退出码。

路径、URL、行内代码、程序代码和响应边界由程序留在本地；换行、表格分隔符、标题／列表前缀和加粗等分隔符也由本地保留，只把含正文的编号片段送去翻译。独立数字、时间、标点和符号留在本地，完成后按原位置拼回。每个片段都必须返回非空译文，也不能把文字移到其他编号。中译和日译时，前文已有逗号分隔的行内代码列表可以用顿号翻译末尾的 `and`。模型无需返回保护标记。输入、回复和选择面板共用此机制；只有代码或路径的字段直接保留原文。

英译中时，对于 **What happens when `cache` is empty** 这类由行内代码隔开的简短问句，插件只发送条件部分 `is empty` 翻译，再在本地拼成“当 `cache` 为空时会发生什么”。如果条件翻译失败，部分译文中会显示完整的原问句。

分段翻译结果如果误用全角逗号 `，` 作为 JSON 分隔符，插件会在本地修正后重新解析，不会为此额外调用翻译服务。译文字符串内的标点保持原样，所有片段仍需通过校验。

若模型漏返正文编号、清空正文、异常缩短内容、改动结构、在正文中新增省略号或返回冲突内容，插件会补译一次，只请求尚未解决的正文块，已通过的译文保持不变。补译新增省略号时，插件会提示行内代码将拼回的位置。若补译仍在紧邻该位置的片段边缘添加占位省略号，插件会在确认原片段无省略号后移除它，并重新校验正文。若 Codex CLI 普通补译后，剩余片段全部因新增省略号被拒绝，且这些原片段无省略号，插件会在同一超时预算内用禁止省略号的结构化输出再补译一次。若普通补译后剩余片段都因译文过短被拒，Codex CLI 会在同一预算内再补译一次。单段使用纯文本，多段使用结构化输出，只发送仍未通过的片段，并按原规则校验。如果纯文本补译为无省略号的原片段新增了省略号，还会在同一预算内尝试一次禁止省略号的结构化补译。一次翻译最多处理 512 个正文块。补译后仍不完整会保留整条原文，并提示 `TR_SEGMENT_INVALID` 及预期、有效、未解决的数量。复制报告使用 `reportVersion: 2`，包含 `segmentExpected / segmentObserved / segmentMissing / segmentDuplicate / segmentUnexpected`，以及最后一次响应的分类计数 `segmentRejected`（如 `empty`、`short`、`structure`、`ellipsis`）。`segmentUnresolvedIds` 列出仍未通过的片段编号，编号从 0 开始。这些校验可拦截片段清空和结构错乱，不能保证模型对自然语言没有语义漏译或误译；网络、进程和服务错误仍按原规则提示，不自动重试。

需要反馈时，点击失败提示旁的 **复制错误信息 / Copy error**。JSON 中的 `sourceText` 保留原文、换行和 Markdown。可取得译文候选时，`rejectedText` 会带上最后一次未通过的译文，可能是单段补译或分段 JSON。译文被截断时会附带 `rejectedTextTruncated`。普通终端可按 `Ctrl+X`、`Tab` 聚焦输入框上方的按钮，再按 `c`，有多条失败回复时先用“上一条 / 下一条”选中目标。信息只在当前会话内保留，点击时才写入剪贴板。重试会清除旧错误。

普通终端的原生选择面板自动翻译，无需操作按钮；失败时可手动复制面板上方的错误码和诊断摘要，全屏界面可使用重试／复制按钮。反馈时还可补充插件版本、Claude Code 版本及复现步骤。

如果宿主改变输入结构，导致已准备的译文无法对应正文，插件会显示错误，并向 Claude 交付英文重试提示，原始正文不会被发送。取消大量排队消息后若提示等待队列已满，请先处理剩余队列；仍无法发送时可重启会话。

若宿主拒绝采用追问译文，插件会提示“交付未确认”并保留待交付状态；这时无法保证宿主没有发送原文，请等本轮结束后重发，持续出现时重启会话。

显示缓存仅在内存中保留，重绘复用缓存。手动模式每次只翻译选中的可见文本块；恢复的历史也可主动点击翻译，滚动、展开、重绘均不会触发翻译。缓存最多保留 128 个条目和 4 MiB；手动模式容量满时回收旧条目，之后再次查看可能显示原文，须重新点击翻译。`auto` 模式只自动翻译本次新追加的回复，resume 或插件重载后的已有历史仍保持原样。CLAUDE.md、Skill、工具结果和图片不会自动翻译，具体范围见[上下文语言边界](docs/context-language-boundaries.md)。

原生选择面板（`AskUserQuestion`）通过专用事件识别，在普通终端和全屏界面中都自动翻译，与 `output_trigger=manual / final / auto` 独立；无需为了翻译选项改动最终答复设置。面板上方会显示“正在翻译问题和选项”，完成后替换问题正文、页签标题和选项说明。原始选项名称会保留，中文译名显示在说明中；有右侧预览时，问题下方会补充带序号的选项译文，代码预览保持原样。提交的选择不变。新译的页签标题最多 12 个字符。原有的长标题可以原样保留，其中超过上限的下划线标识符会直接在本地保留。翻译失败保留原面板和错误提示，不会因重绘反复调用后端。如果你已经开始选择或输入，Claude Code 可能固定本次面板内容，以保护当前选择；需要先看译文时，请等待翻译完成再操作。`Submit` 等原生控件文字不属于翻译范围，宿主自身的确认面板也不改写。

### 确认 display-only 已生效

1. 确认提示词和 Claude 回复语言为英文，输出语言为中文，模式为 `display-only`。
2. 在新会话发送一句普通问题，点击“翻译回复”，等界面显示中文译文。
3. 在 Claude 会话中输入 `/export /tmp/interaction-translator-check.txt`，查看导出文本中对应的助手回复。

**界面中文、导出的同一条回复仍为英文，说明这条回复的显示与历史已分离。** 两种模式都有进度框，单看进度框无法区分。

## 5. 更新、临时停用和重新启用

更新，在系统终端执行：

```bash
claude plugin marketplace update claude-interaction-translator
claude plugin update interaction-translator@claude-interaction-translator
```

更新后，请完整退出并重新启动 Claude Code，确保当前进程加载新版代码。恢复旧会话后，手动点击要重新翻译的回复。

临时停用 / 重新启用，在终端分别执行：

```bash
claude plugin disable interaction-translator@claude-interaction-translator
claude plugin enable interaction-translator@claude-interaction-translator
```

在 Claude 会话中也可打开 `/plugin` → Installed → 本插件，选择 Disable / Enable，再按提示重新加载。停用会停止后续翻译，不会改写已有历史。

## 6. 卸载

在终端执行：

```bash
claude plugin uninstall interaction-translator@claude-interaction-translator
```

需要保留原生插件持久化数据目录时追加 `--keep-data`。项目或本地范围安装需使用对应的 `--scope project` 或 `--scope local`，并在对应项目目录执行。卸载后重新加载插件或重启 Claude。

若不再使用这个 marketplace，可另外移除它：

```bash
claude plugin marketplace remove claude-interaction-translator
```

## 7. 从本地源码加载或安装

```bash
git clone https://github.com/whiteCcinn/claude-interaction-translator.git
cd claude-interaction-translator
claude --plugin-dir ./plugins/interaction-translator
```

这是仅当前运行加载的开发方式。会话内配置 ID 为：

```text
/plugin configure interaction-translator@inline
```

长期从本地目录安装，可在仓库根目录运行 `claude plugin marketplace add ./`，再按上面的完整 marketplace 插件 ID 安装。同名 marketplace 的本地源与 GitHub 源选择其一；用 `claude plugin marketplace list` 检查来源，避免重复加载已安装版和开发版。

开发检查与 CI 说明见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 8. 常见问题

| 现象 | 处理 |
| --- | --- |
| Claude 中找不到 Codex | 检查启动环境的 `PATH`，或在 Codex executable 的手动值中填写绝对路径 |
| 删除临时 worktree 后出现 `TR_CLI_PROCESS` | 从仍存在的仓库目录恢复 Claude 会话。插件检测到会话目录已删除时，会对 PATH 中的命令或绝对可执行路径从插件目录重试启动 |
| 翻译耗时较长 | 检查 CLI 继承的模型和推理等级；可指定翻译专用模型及 `low / medium`，再比较耗时 |
| Codex 翻译等待超时 | 将 `codex_timeout_seconds` 从默认 `120` 调高为 `300` 或 `600`，保存后重新加载；上限 600 秒 |
| 配置变化没有体现 | 确认使用正确的完整插件 ID，保存后重新加载或重启 Claude |
| 出现两次翻译 | 检查已安装版和 `--plugin-dir` 开发版是否同时启用 |
| `claude -p` 没有输出译文 | 默认 `display-only` 保留原文；需要无界面译文时显式选择 `conversation` |

## 许可和维护

维护者：[whiteCcinn](https://github.com/whiteCcinn)。使用 [MIT License](LICENSE)。

参考：[Claude Code 插件安装](https://code.claude.com/docs/en/plugins/install) · [Mods API](https://code.claude.com/docs/en/plugins/mods/api) · [Codex 非交互模式](https://developers.openai.com/codex/noninteractive)
