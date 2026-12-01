import type { EngineInterface, On, PluginOptions, TurnStepChunk, TurnStepResult } from "claude-code"
import { LANGUAGES, languageSettings, outputFailure, translationPrompt } from "./languages"
import { protectText } from "./protected-text"
import { chunkBytes, failedOutputChunk, MAX_OUTPUT_BYTES, MAX_OUTPUT_CHUNKS, prepareOutput, rewriteOutput } from "./output-stream"
import { clearFeedback, startFeedback, finishFeedback } from "./translation-feedback"
import type { Feedback, FeedbackState } from "./translation-feedback"
import { DEFAULT_API_MODEL } from "./configuration"
import { configurationTarget, initializeConfiguration } from "./configuration-runtime"
import type { ConfigurationState } from "./configuration-runtime"
import { TRANSLATION_FAILURE as FAILURE, translationFailure } from "./translation-client"
import { protectedTextFormat, translateProtectedText } from "./segmented-translation"
import { translationFailureHint } from "./translation-errors"
import type { TranslationFailure } from "./translation-errors"
import { copyTranslationDiagnostic, createTranslationDiagnostic, diagnosticSummary, rejectedTranslation } from "./translation-diagnostics"
import type { RejectedTranslation } from "./translation-diagnostics"
import { assistantDisplayAllowed, automaticQuestionDisplay, cancelFinalDisplay, canRequestDisplay, canToggleDisplay, clearDisplay, closeQuestionDisplay, copyDisplayDiagnostic, createDisplayState, displayCodeOnly, displayEntry, displayFailure, displayOnly, displayQueueFailure, displaySourceAllowed, displayToggleLabel, finalDisplay, hideDisplay, incompleteCode, leaveDisplayViewport, manualDisplay, manualDisplayChoices, manualDisplayTarget, partialDisplayStatus, recordFreshResponse, requestDisplay, retryDisplay, scheduleDisplay, selectManualDisplay, showingDisplayTranslation, toggleDisplayView } from "./display-translation"
import { parseQuestions, questionSource, questionTranslationLoading } from "./question-translation"
import { clearPreparedInputs, discardPreparedInput, hasPendingPreparedInputs, prepareInput, submittedInputText, takePreparedInput } from "./input-history"
import type { PreparedInput } from "../types"
import { canSkipInputTranslation, hasUntranslatedCjkInput, isChineseSettingQuestion, preservesSettingQuestion } from "./input-language"
import { beginFinalStep, beginFinalSubmission, clearFinalOutput, completeFinalOutput, createFinalOutputState, finishFinalStep, finishFinalSubmission, recordFinalResponse, recordFinalStart, refreshFinalOutput, takeFinalDisplay } from "./final-output"
import type { FinalOutputState, FinalStep } from "./final-output"
import { queuedInput } from "./queued-input"
import { bilingualInputEcho, clearInputEcho, createInputEchoState, recordInputEcho } from "./input-echo"

export { LANGUAGES, languageCode, translationPrompt } from "./languages"
export { protectText, restoreText } from "./protected-text"

const BYPASS = /^\s*(?:[!/#]\S*|\/(?:translate|locale)\b)/i
const IMAGE_CHIP = /\[Image #\d+\]/g
const MODEL = DEFAULT_API_MODEL
const INPUT_UNAVAILABLE = "Input translation is unavailable. Do not act on this request or its attachments. Ask the user to retry their prompt."
export { envToken, translatedText } from "./translation-client"

export function register(on: On, options: PluginOptions) {
  const useCodex = options.backend === "codex-cli"
  const languages = languageSettings(options)
  const code = languages.prompt
  const feedback: FeedbackState = { interactive: false }
  const configuration: ConfigurationState = {}
  const display = createDisplayState(feedback)
  const finalOutput = createFinalOutputState()
  const interruptedDrains = new Set<string>()
  const inputEcho = createInputEchoState()

  on("command.run", { command: /^(?:plugin|config)$/ }, async ($, e, next) => {
    const target = configurationTarget(e.command, e.args, $.plugin.name)
    if (target === undefined) return next(e)
    let warning: string | undefined
    try { await initializeConfiguration($, configuration, target) }
    catch { warning = "无法初始化翻译配置。请检查当前安装来源的配置后重试；旧值未被清空。" }
    const result = await next(e)
    return warning ? { ...result, text: [warning, result.text].filter(Boolean).join("\n") } : result
  })

  on("session.start", async ($, e, next) => {
    clearInputEcho(inputEcho)
    clearDisplay(display)
    clearFinalOutput(finalOutput)
    feedback.interactive = e.isInteractive
    if (!e.isInteractive && feedback.current) clearFeedback($, feedback)
    const result = await next(e)
    // Native resume may mount history before raising session.start. Replace
    // those pre-clear button closures with current entries after the reset.
    if (manualDisplay(options) && e.isInteractive) {
      try { $.ui.invalidate("ui.render") } catch { /* A later attachment will draw its own current controls. */ }
    }
    return result
  })

  on("command.run", { command: "resume" }, ($, e, next) => {
    clearInputEcho(inputEcho)
    clearDisplay(display)
    clearFinalOutput(finalOutput)
    return next(e)
  })

  on("session.append", { door: "response" }, async ($, e, next) => {
    const epoch = display.epoch
    const step = !e.agentId && finalDisplay(options) ? finalOutput.lastStep : undefined
    const stored = await next(e)
    if (!displayOnly(options) || epoch !== display.epoch || !stored.uuid || stored.message?.type !== "assistant") return stored
    recordFreshResponse(display, stored.uuid, stored.message.content.length)
    recordFinalResponse(finalOutput, step, stored.uuid, stored.message.content)
    // A surface can draw the original before the row is stored. Redraw once
    // its identity is known; never infer freshness from rendered wording.
    if (feedback.interactive) {
      try { $.ui.invalidate("ui.render") } catch { /* A detached UI does not affect the stored response. */ }
    }
    return stored
  })

  on("session.end", async ($, e, next) => {
    clearInputEcho(inputEcho)
    clearDisplay(display)
    clearFinalOutput(finalOutput)
    if (feedback.current) clearFeedback($, feedback)
    await clearPreparedInputs($)
    return next(e)
  })

  on("turn.start", (_, e, next) => {
    if (finalDisplay(options) && !e.agentId) recordFinalStart(finalOutput, e.turnId)
    return next(e)
  })

  on("turn.complete", async ($, e, next) => {
    const step = finalDisplay(options) && !e.agentId ? finalOutput.steps.get(e.turnId) : undefined
    const result = await next(e)
    if (!step || !feedback.interactive || next.signal.aborted) return result
    // Observe completion before an asynchronous queue read, allowing a failed
    // concurrent submission to release this same candidate without a race.
    completeFinalOutput(finalOutput, step, e, true)
    await refreshFinalDisplay($, finalOutput, step)
    return result
  })

  on("session.append", { door: "prompt" }, async ($, e, next) => {
    if (e.origin.kind !== "composer" || e.agentId || e.message.type !== "user" || e.message.isMeta) return next(e)
    const echoEpoch = inputEcho.epoch
    const texts = e.message.content.flatMap(block => block.type === "text" && typeof block.text === "string" ? [block.text] : [])
    const joined = texts.join("\n").trim()
    if (!joined || BYPASS.test(joined)) return next(e)
    const counts = new Map<string, number>()
    for (const text of texts) counts.set(text, (counts.get(text) ?? 0) + 1)
    const unique = texts.filter(text => counts.get(text) === 1)
    let prepared: PreparedInput | undefined
    try { prepared = await takePreparedInput($, [...unique, joined], e.uuid) }
    catch { /* A state failure must not forward untranslated source text. */ }
    if (!prepared) {
      try {
        const current = await startFeedback($, feedback, "input", languages.input, code, next.signal)
        await finishFeedback($, feedback, current, false, "无法匹配输入正文，原文未发送。请重新提交；若持续出现，请重启会话。")
      } catch { /* Progress UI is optional; the model-side guard is not. */ }
    }
    const submitted = prepared && submittedInputText(prepared)
    const exact = submitted !== undefined && unique.includes(submitted)
    const replacement = prepared?.translated ?? INPUT_UNAVAILABLE
    let replaced = false
    const content = prepared?.translatedAtSubmit ? e.message.content : e.message.content.map(block => {
      if (block.type !== "text" || (exact && block.text !== submitted)) return block
      const text = replaced ? "" : replacement
      replaced = true
      return { ...block, text }
    })
    const stored = await next({ ...e, message: { ...e.message, content } })
    if (prepared) {
      const expected = content.flatMap(block => block.type === "text" && typeof block.text === "string" && block.text ? [block.text] : [])
      const actual = stored.message?.content.flatMap(block => block.type === "text" && typeof block.text === "string" && block.text ? [block.text] : [])
      const confirmed = stored.uuid === e.uuid && actual?.length === expected.length && expected.every((text, index) => text === actual[index])
      const translatedBlocks = stored.message?.content.flatMap((block, index) => block.type === "text" && block.text === prepared.translated ? [index] : [])
      if (echoEpoch === inputEcho.epoch && confirmed && translatedBlocks?.length === 1 && recordInputEcho(inputEcho, e.uuid, prepared.source, prepared.translated, translatedBlocks[0])) {
        try { $.ui.invalidate("ui.render") } catch { /* The next draw can use the recorded presentation. */ }
      }
      try { await discardPreparedInput($, prepared.id) }
      catch { /* Keep the bounded claim if cleanup is unavailable. */ }
    }
    return stored
  })

  on("session.append", { door: "delivery" }, async ($, e, next) => {
    if (e.origin.kind !== "composer" || e.agentId || e.message.type !== "attachment" || e.message.name !== "queued_command" || e.message.isMeta) return next(e)
    const echoEpoch = inputEcho.epoch
    const frames = e.message.content.flatMap((block, index) => {
      if (block.type !== "text" || typeof block.text !== "string") return []
      const frame = queuedInput(block.text)
      return frame ? [{ index, ...frame }] : []
    })
    const frame = frames.length === 1 ? frames[0] : undefined
    // Literal commands can also be delivered in this envelope. Apply the
    // normal bypass to its body, keeping native framing and command handling.
    if (frame && (!frame.source.trim() || BYPASS.test(frame.source))) return next(e)
    if (!e.message.content.some(block => block.type === "text" && typeof block.text === "string" && block.text.trim())) return next(e)
    let prepared: PreparedInput | undefined
    if (frame) {
      try { prepared = await takePreparedInput($, [frame.source], e.uuid) }
      catch { /* Unknown handoff state must not expose the untranslated body. */ }
    }
    if (!prepared) {
      try {
        const current = await startFeedback($, feedback, "input", languages.input, code, next.signal)
        await finishFeedback($, feedback, current, false, "无法匹配追问正文，原文未发送。请重新提交；若持续出现，请重启会话。")
      } catch { /* Native progress can be hidden while the tool gap is active. */ }
    }
    let replaced = false
    const content = prepared?.translatedAtSubmit ? e.message.content : e.message.content.map((block, index) => {
      if (prepared && frame) return index === frame.index ? { ...block, text: frame.prefix + prepared.translated + frame.suffix } : block
      if (block.type !== "text") return block
      const text = replaced ? "" : INPUT_UNAVAILABLE
      replaced = true
      return { ...block, text }
    })
    const stored = await next({ ...e, message: { ...e.message, content } })
    const expected = content.flatMap(block => block.type === "text" && typeof block.text === "string" && block.text ? [block.text] : [])
    const actual = stored.message?.content.flatMap(block => block.type === "text" && typeof block.text === "string" && block.text ? [block.text] : [])
    const confirmed = stored.uuid === e.uuid && actual?.length === expected.length && expected.every((text, index) => text === actual[index])
    if (confirmed && prepared) {
      if (echoEpoch === inputEcho.epoch && recordInputEcho(inputEcho, e.uuid, prepared.source, prepared.translated)) {
        try { $.ui.invalidate("ui.render") } catch { /* The next draw can use the recorded presentation. */ }
      }
      try { await discardPreparedInput($, prepared.id) }
      catch { /* Keep the claim until the session can safely release it. */ }
    } else if (!confirmed) {
      try {
        const current = await startFeedback($, feedback, "input", languages.input, code, next.signal)
        if (current) current.deliveryUnconfirmed = true
        await finishFeedback($, feedback, current, false, "宿主未采用追问译文或重试提示。请等待本轮结束后重新提交；若持续出现，请重启会话。")
      } catch { /* Preserve the claim even when feedback is unavailable. */ }
    }
    return stored
  })

  on("ui.render", { component: "UserMessage" }, (_, e, next) => {
    if (e.props.origin.kind !== "composer") return next(e)
    const text = bilingualInputEcho(inputEcho, e.requestId, e.props.text)
    return text === undefined ? next(e) : next({ ...e, props: { ...e.props, text } })
  })

  on("tool.call", { tool: "AskUserQuestion" }, async (_, e, next) => {
    const epoch = display.epoch
    const close = () => closeQuestionDisplay(display, e.tool_use_id, epoch)
    if (next.signal.aborted) close()
    next.signal.addEventListener("abort", close, { once: true })
    try { return await next(e) }
    finally {
      next.signal.removeEventListener("abort", close)
      close()
    }
  })

  on("ui.render", { component: "AskUserQuestion" }, async ($, e, next) => {
    if (e.props.tool !== "AskUserQuestion" || languages.reply === languages.output || display.closedQuestions.has(e.requestId)) return next(e)
    const source = questionSource(e.props.questions)
    if (source === undefined || !displaySourceAllowed(source)) return next(e)
    feedback.interactive = true
    const entry = automaticQuestionDisplay($, options, configuration, display, e.surface, e.requestId, source, languages.reply, languages.output)
    if (entry?.phase === "ready" && entry.translated !== undefined) {
      const questions = parseQuestions(entry.translated)
      if (questions) return next({ ...e, props: { ...e.props, questions } })
    }
    if (!entry) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    if (entry.phase === "pending" || entry.phase === "loading") return Box({ flexDirection: "column", children: [
      Text({ dimColor: true, wrap: "truncate-end", children: [questionTranslationLoading(languages.output)] }),
      await next(e),
    ] })
    if (entry.phase !== "error") return next(e)
    const classic = e.surface === "terminal" && e.viewport?.isFullscreen === false
    return Box({ flexDirection: "column", children: [
      Text({ color: "red", wrap: "truncate-end", children: [entry.failure === "queue" ? displayQueueFailure(languages.output) : displayFailure(languages.output, entry.translationFailure)] }),
      ...(entry.diagnostic ? [
        Text({ dimColor: true, wrap: "truncate-end", children: [diagnosticSummary(entry.diagnostic)] }),
        ...(!classic ? [Button({ key: "copy-question-error", label: "复制错误信息 / Copy error", onPress: () => copyDisplayDiagnostic($, display, entry) })] : []),
      ] : []),
      ...(!classic ? [Button({ key: "retry-question-translation", label: "重试翻译 / Retry",
        onPress: () => requestDisplay($, options, configuration, display, entry, languages.reply, languages.output) })] : []),
      await next(e),
    ] })
  })

  on("ui.render", { component: "AssistantMessage" }, async ($, e, next) => {
    if (!displayOnly(options) || languages.reply === languages.output) return next(e)
    const manual = manualDisplay(options)
    if (!manual && !assistantDisplayAllowed(display, e.surface, e.requestId, Boolean(e.props.isSummary), languages.output)) return next(e)
    if (!e.props.text.trim() || (displaySourceAllowed(e.props.text) && (incompleteCode(e.props.text) || displayCodeOnly(e.props.text)))) {
      hideDisplay(display, e.surface, e.requestId, Boolean(e.props.isSummary), languages.output)
      return next(e)
    }
    if (e.props.onScreen === null) {
      leaveDisplayViewport(display, e.surface, e.requestId, e.props.text, Boolean(e.props.isSummary), languages.output)
      return next(e)
    }
    feedback.interactive = true
    const entry = displayEntry(display, e.surface, e.requestId, e.props.text, Boolean(e.props.isSummary), languages.output, "assistant", !manual)
    if (entry && !display.activeSteps && takeFinalDisplay(finalOutput, options, e.surface, e.requestId, Boolean(e.props.isSummary)) && entry.phase === "idle") {
      requestDisplay($, options, configuration, display, entry, languages.reply, languages.output, true)
    }
    const classic = e.surface === "terminal" && e.viewport?.isFullscreen === false
    if (entry?.phase === "ready" && entry.translated !== undefined) {
      const response = showingDisplayTranslation(entry) ? { ...e, props: { ...e.props, text: entry.translated } } : e
      if (classic || !canToggleDisplay(entry)) return next(response)
      const { Box, Button } = $.ui.resolve(e)
      const toggle = Button({ key: "toggle-output-view", label: displayToggleLabel(languages.output, entry),
        onPress: () => toggleDisplayView($, display, entry) })
      return Box({ flexDirection: "column", children: [await next(response), toggle] })
    }
    scheduleDisplay($, options, configuration, display, languages.reply, languages.output)
    if (entry?.phase === "idle") {
      if (display.activeSteps || classic) return next(e)
      const { Box, Button } = $.ui.resolve(e)
      return Box({ flexDirection: "column", children: [await next(e), Button({ key: "translate-output", label: "翻译 / Translate",
        onPress: () => requestDisplay($, options, configuration, display, entry, languages.reply, languages.output) })] })
    }
    if (manual && !entry) return next(e)
    const failed = entry?.phase === "error" || !displaySourceAllowed(e.props.text) || (!entry && !display.pending.size && !display.running.size)
    // Keep the native source drawing on failure until the user asks for a partial view.
    if (!failed) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const failure = entry?.translationFailure ?? { kind: entry ? "unknown" : "capacity" } as const
    const diagnostic = entry?.diagnostic ?? createTranslationDiagnostic(options, "output", failure)
    const partial = entry && showingDisplayTranslation(entry) ? entry.partial : undefined
    const children = partial ? [Text({ color: "yellow", children: [partialDisplayStatus(languages.output, partial)] }),
      await next({ ...e, props: { ...e.props, text: partial.text } })] : [await next(e),
      Text({ color: "red", children: [entry?.failure === "queue" ? displayQueueFailure(languages.output) : displayFailure(languages.output, failure)] })]
    children.push(Text({ dimColor: true, children: [diagnosticSummary(diagnostic)] }), Button({ key: "copy-output-error", label: "复制错误信息 / Copy error",
      onPress: () => entry ? copyDisplayDiagnostic($, display, entry, diagnostic) : copyTranslationDiagnostic($, e.surface, diagnostic, e.props.text) }))
    if (entry?.partial) children.push(Button({ key: "toggle-partial-output", label: displayToggleLabel(languages.output, entry),
      onPress: () => toggleDisplayView($, display, entry) }))
    if (entry?.phase === "error") {
      children.push(Button({
        key: "retry-output-translation", label: languages.output === "cn" ? "重试翻译" : "Retry translation",
        onPress: () => retryDisplay($, options, configuration, display, entry, languages.reply, languages.output),
      }))
    }
    return Box({ flexDirection: "column", children })
  })

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    // A reload can happen after session.start; a shown prompt is also evidence.
    feedback.interactive = true
    const current = feedback.current
    if (e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const comparisonsOnly = !manualDisplay(options)
    const entry = manualDisplayTarget(display, e.surface, comparisonsOnly)
    const copyingInput = current?.phase === "error" && current.stage === "input" && Boolean(current.diagnostic)
    const controls = entry ? Box({ flexDirection: "column", children: [
      ...(e.props.maxRows >= 3 ? [Text({ dimColor: true, wrap: "truncate-end", children: [(entry.kind === "question" ? parseQuestions(entry.source)?.[0]?.question ?? entry.source : entry.source).replace(/\s+/g, " ").slice(0, 100)] })] : []),
      Box({ children: [
        ...(entry.kind === "assistant" && manualDisplayChoices(display, e.surface, comparisonsOnly).filter(candidate => candidate.kind === "assistant").length > 1 ? [
          Button({ key: "previous-output", label: "上一条", hotkey: "p", onPress: () => selectManualDisplay($, display, e.surface, -1, comparisonsOnly) }),
          Button({ key: "next-output", label: "下一条", hotkey: "n", onPress: () => selectManualDisplay($, display, e.surface, 1, comparisonsOnly) }),
        ] : []),
        ...(canRequestDisplay(display, entry) ? [Button({ key: "translate-output", label: entry.phase === "error" ? "重试翻译 / Retry" : entry.kind === "question" ? "翻译问题 / Translate" : "翻译回复 / Translate", hotkey: "t",
          onPress: () => requestDisplay($, options, configuration, display, entry, languages.reply, languages.output) })] : []),
        ...(canToggleDisplay(entry) ? [Button({ key: entry.phase === "ready" ? "toggle-selected-output-view" : "toggle-selected-partial", label: displayToggleLabel(languages.output, entry), hotkey: "v",
          onPress: () => toggleDisplayView($, display, entry) })] : []),
        ...(entry.phase === "error" && entry.diagnostic && !copyingInput ? [Button({ key: "copy-selected-error", label: "复制错误信息 / Copy error", hotkey: "c",
          onPress: () => copyDisplayDiagnostic($, display, entry) })] : []),
      ] }),
    ] }) : undefined
    if (!current) return controls ? Box({ flexDirection: "column", children: [await next(e), controls] }) : next(e)
    const feedbackRows = e.props.maxRows - (controls ? e.props.maxRows >= 3 ? 2 : 1 : 0)
    if (feedbackRows < 1 && controls) return Box({ flexDirection: "column", children: [await next(e), controls] })
    const stage = current.stage === "input" ? "输入翻译" : "输出翻译"
    const target = LANGUAGES[current.target]
    const color = current.phase === "error" ? "red" : current.phase === "done" ? "green" : "cyan"
    const translatorLabel = useCodex ? "Codex CLI" : configuration.resolved?.model ?? MODEL
    const failureDetail = current.stage === "input" ? current.deliveryUnconfirmed ? "交付未确认" : "原文未发送" : displayOnly(options) ? "已保留原文" : "未显示原文"
    const title = current.phase === "loading"
      ? `${stage}中${[".", "..", "..."][current.frame % 3]}  ${current.elapsed.toFixed(1)} 秒 · ${target.label} (${current.target}) · ${translatorLabel}`
      : current.phase === "done" ? `✓ ${stage}完成 · ${target.label} (${current.target}) · ${current.elapsed.toFixed(1)} 秒`
        : `× ${stage}失败 · ${failureDetail}${current.diagnostic ? ` · ${current.diagnostic.code}` : ""}`
    const compact = e.props.bodyColumns < 32 || feedbackRows < 3 || (current.phase === "error" && feedbackRows < 5)
    const contentRows = Math.max(1, feedbackRows - (compact ? 0 : 2))
    const content = [Text({ color, children: [title], wrap: "truncate-end" })]
    if (current.detail && (current.phase === "error" ? contentRows >= 3 : feedbackRows >= 4 && contentRows >= 2)) content.push(Text({ dimColor: true, children: [current.detail], wrap: "truncate-end" }))
    if (current.phase === "error" && current.diagnostic && contentRows >= 4) content.push(Text({ dimColor: true, children: [diagnosticSummary(current.diagnostic)], wrap: "truncate-end" }))
    if (current.phase === "error" && current.diagnostic && contentRows >= 2 && (!entry?.diagnostic || copyingInput)) content.push(Button({ key: "copy-translation-error", label: "复制错误信息 / Copy error", hotkey: "c",
      onPress: () => feedback.current === current && current.diagnostic ? copyTranslationDiagnostic($, e.surface, current.diagnostic, current.diagnosticSource, current.diagnosticRejected) : undefined }))
    return Box({
      flexDirection: "column",
      children: [
        await next(e),
        Box({ flexDirection: "column", borderStyle: compact ? undefined : "round", borderColor: color, paddingX: compact ? 0 : 1, children: content }),
        ...(controls ? [controls] : []),
      ],
    })
  })

  on("prompt.submit", async ($, e, next) => {
    if (e.origin.kind === "composer") {
      feedback.interactive = true
      clearFeedback($, feedback)
    }
    if (
      (e.origin.kind !== "composer" && e.origin.kind !== "sdk") ||
      (e.origin.kind === "composer" && (e.isMeta || e.command)) ||
      !e.text.trim() ||
      BYPASS.test(e.text)
    ) return next(e)

    const leadingTag = /^[A-Z][A-Z0-9_-]{2,}:[ \t]*/.exec(e.text)?.[0] ?? ""
    const source = e.text.slice(leadingTag.length)
    const queuedMedia = e.origin.kind === "composer" && Boolean(e.turnId && e.attachments?.length)
    const queuedImages = queuedMedia && e.attachments?.every(item => item.type === "image")
    const prose = queuedImages ? source.replace(IMAGE_CHIP, "") : source
    const skipTranslation = Boolean(queuedImages && !prose.trim()) || canSkipInputTranslation(prose, code)
    const translateBeforeQueue = Boolean(queuedImages && !skipTranslation)
    // A queued image's recorded rendering cannot be rewritten at delivery.
    // Translate before enqueueing, leaving the engine's image handles intact.
    if (queuedMedia && !queuedImages && !skipTranslation) {
      try {
        const current = await startFeedback($, feedback, "input", languages.input, code, next.signal)
        await finishFeedback($, feedback, current, false, "运行中带文档或音频的追问暂不支持翻译。请等待本轮任务结束后重新发送。")
      } catch { /* The submission must still be rejected if its UI is unavailable. */ }
      return { drop: "Please resend this message with attachments after the current turn finishes; its queued text cannot be translated safely." }
    }

    const finalSubmission = finalDisplay(options) && e.origin.kind === "composer" ? beginFinalSubmission(finalOutput) : undefined
    if (finalDisplay(options) && e.origin.kind === "composer") cancelFinalDisplay(display)

    let translated: string | undefined
    let preparedId: number | undefined
    let inputAccepted = false
    const chips = translateBeforeQueue ? [...new Set(source.match(IMAGE_CHIP) ?? [])] : []
    const protectedText = protectText(source, chips)
    const questionTarget = (code === "en" || code === "fr") && isChineseSettingQuestion(source) ? code : undefined
    const questionInstructions = questionTarget
      ? "\nTranslate this input as one standalone question. End the translation with a question mark."
      : ""
    let errorHint = "请检查网络后重试。"
    let inputFailure: TranslationFailure | undefined
    let rejected: RejectedTranslation | undefined
    let current: Feedback | undefined
    try {
      if (!skipTranslation && e.origin.kind === "composer") current = await startFeedback($, feedback, "input", languages.input, code, next.signal)
      if (next.signal.aborted) return { drop: "Translation cancelled; this prompt was not sent." }
      const result = skipTranslation ? { text: source }
        : await translateProtectedText($, options, configuration,
          translationPrompt(code, languages.input, "instructions", protectedTextFormat(protectedText)) + questionInstructions,
          protectedText, 1024, next.signal, { source: languages.input, target: code })
      if ("drop" in result) {
        inputFailure = result.failure ?? { kind: "unknown" }
        rejected = result.rejected
        errorHint = result.hint ?? (useCodex ? "请检查 Codex CLI 路径、登录状态和配置。" : errorHint)
        return { drop: result.drop }
      }
      translated = result.text
      if (next.signal.aborted) {
        errorHint = "翻译已取消。"
        translated = undefined
        return { drop: "Translation cancelled; this prompt was not sent." }
      }
      if (!translated) return { drop: FAILURE }
      const introducedPrefix = /^[!/#]\S*/.exec(translated)?.[0]
      const originalAtStart = protectedText.values.some(value => translated?.startsWith(value))
      if (introducedPrefix && !e.text.includes(introducedPrefix) && !originalAtStart) {
        inputFailure = { kind: "command-prefix" }
        errorHint = "译文出现额外命令前缀，请重试。"
        rejected = rejectedTranslation(translated)
        translated = undefined
        return { drop: "The translation introduced a command prefix. This prompt was not sent; retry." }
      }
      const invalidQuestion = questionTarget && !preservesSettingQuestion(translated, questionTarget)
      if (invalidQuestion || (!skipTranslation && hasUntranslatedCjkInput(translated, code))) {
        inputFailure = { kind: invalidQuestion ? "input-question" : "input-language" }
        const failure = translationFailure(inputFailure)
        errorHint = failure.hint ?? errorHint
        rejected = rejectedTranslation(translated)
        translated = undefined
        return { drop: failure.drop }
      }
      translated = leadingTag + translated

      if (e.origin.kind === "composer") {
        const prepared = await prepareInput($, e.text, translated, code, translateBeforeQueue)
        if (!prepared || next.signal.aborted) {
          inputFailure = { kind: "input-handoff" }
          if (prepared) await discardPreparedInput($, prepared.id)
          translated = undefined
          errorHint = "输入等待队列已满、目标语言冲突或翻译已取消，请稍后重试。"
          return { drop: "Translation handoff unavailable; this prompt was not sent. Retry after pending prompts are processed." }
        }
        preparedId = prepared.id
        translated = prepared.translated
      }

      const accepted = await next({
        ...e,
        text: e.origin.kind === "composer" && !translateBeforeQueue ? e.text : translated,
        context: [...(e.context ?? []), `Reply in natural ${LANGUAGES[languages.reply].name}. Keep commands, paths, URLs, identifiers, and product names unchanged.`],
      })
      inputAccepted = accepted.drop === undefined
      if (accepted.drop && preparedId !== undefined) await discardPreparedInput($, preparedId)
      return accepted
    } catch {
      if (preparedId !== undefined) {
        try { await discardPreparedInput($, preparedId) } catch { /* The session owns the bounded pending state. */ }
      }
      translated = undefined
      return { drop: FAILURE }
    } finally {
      const released = finishFinalSubmission(finalOutput, finalSubmission, inputAccepted)
      const deferred = finalOutput.lastStep
      if (released && !inputAccepted && deferred?.complete && feedback.interactive && !next.signal.aborted) await refreshFinalDisplay($, finalOutput, deferred)
      await finishFeedback($, feedback, current, Boolean(translated), translated ?? errorHint,
        translated ? undefined : createTranslationDiagnostic(options, "input", inputFailure ?? { kind: "unknown" }), e.text, rejected)
    }
  }).catch((_, e, next) => {
    return next.called ? next(e) : { drop: FAILURE }
  })

  on("turn.step", async function* ($, e, next) {
    if (displayOnly(options)) {
      const step = finalDisplay(options) ? beginFinalStep(finalOutput, e) : undefined
      if (finalDisplay(options) && !e.agentId) cancelFinalDisplay(display)
      display.activeSteps += 1
      try {
        const result = yield* next(e)
        finishFinalStep(finalOutput, step, result)
        return result
      }
      finally {
        display.activeSteps -= 1
        // Retained requested work may have no mounted visible row to wake it.
        try { scheduleDisplay($, options, configuration, display, languages.reply, languages.output) } catch { /* A detached timer must not change the response stream. */ }
        if (feedback.interactive) {
          try { $.ui.invalidate("ui.render") } catch { /* Display notification is optional after generation. */ }
        }
      }
    }
    if (e.agentId || languages.reply === languages.output) return yield* next(e)
    const stream = next(e)
    const chunks: TurnStepChunk[] = []
    const error = outputFailure(languages.output)
    const failure = { shown: false }
    let bytes = 0
    let overflow = false
    let overflowErrors = 0
    let separated = false
    let result: TurnStepResult
    try {
      for await (const chunk of stream) {
        if (next.signal.aborted) continue
        if (overflow) {
          if (chunk.kind !== "text") {
            separated = true
            yield chunk
            continue
          }
          // An opaque boundary may withdraw the previous attempt. Keep an error
          // visible in a later text run too, without retaining its source text.
          if (separated) failure.shown = false
          const replacement = failedOutputChunk(chunk, error, failure)
          if (replacement.kind === "text" && replacement.text) overflowErrors += 1
          yield replacement
          separated = false
          continue
        }
        chunks.push(chunk)
        bytes += chunkBytes(chunk)
        if (bytes > MAX_OUTPUT_BYTES || chunks.length > MAX_OUTPUT_CHUNKS) {
          overflow = true
          const lastText = chunks.findLastIndex(held => held.kind === "text")
          for (const [position, held] of chunks.entries()) {
            yield held.kind === "text" && position !== lastText ? { ...held, text: "" } : failedOutputChunk(held, error, failure)
          }
          overflowErrors = failure.shown ? 1 : 0
          separated = chunks.at(-1)?.kind !== "text"
          chunks.length = 0
        }
      }
      result = await stream.result
    } catch (cause) {
      if (overflow) interruptedDrains.add(JSON.stringify([e.agentId, e.turnId, e.index]))
      throw cause
    }
    if (next.signal.aborted) return { ...result, answer: "" }
    if (overflow) return { ...result, answer: error.repeat(overflowErrors) }
    const plan = prepareOutput(chunks, result.answer)
    if (plan.kind === "empty") {
      for (const chunk of chunks) yield chunk
      return result
    }
    let rewritten: TurnStepChunk[] | undefined
    if (plan.kind === "text") {
      const protectedText = protectText(plan.text, plan.markers)
      if (next.signal.aborted) return { ...result, answer: "" }
      const current = await startFeedback($, feedback, "output", languages.reply, languages.output, next.signal)
      let failureDetail = error
      let outputFailureReason: TranslationFailure = { kind: "unknown" }
      let rejected: RejectedTranslation | undefined
      try {
        const translated = await translateProtectedText($, options, configuration,
          translationPrompt(languages.output, languages.reply, "response", protectedTextFormat(protectedText)), protectedText, 8192, next.signal, { source: languages.reply, target: languages.output })
        if (next.signal.aborted) return { ...result, answer: "" }
        if ("text" in translated) {
          rewritten = rewriteOutput(chunks, plan, translated.text)
          if (!rewritten) {
            outputFailureReason = { kind: "markers" }
            rejected = rejectedTranslation(translated.text)
          }
        } else {
          if (translated.failure) outputFailureReason = translated.failure
          rejected = translated.rejected
        }
        if (!rewritten) failureDetail = translationFailureHint(outputFailureReason, languages.output)
      } finally {
        await finishFeedback($, feedback, current, rewritten !== undefined, rewritten ? undefined : failureDetail,
          rewritten ? undefined : createTranslationDiagnostic(options, "output", outputFailureReason),
          current && !rewritten ? plan.runs.slice(plan.start).map(run => run.parts.join("")).join("") : undefined, rejected)
      }
    }
    const lastText = chunks.findLastIndex(chunk => chunk.kind === "text")
    const output = rewritten ?? chunks.map((chunk, position) => chunk.kind === "text"
      ? { ...chunk, text: position === lastText ? error : "" } : chunk)
    for (const chunk of output) {
      if (next.signal.aborted) return { ...result, answer: "" }
      yield chunk
    }
    return { ...result, answer: output.filter(chunk => chunk.kind === "text").map(chunk => chunk.text).join("") }
  }).catch(async function* (_, e, next) {
    if (displayOnly(options)) throw new Error(next.error.message ?? "Claude response interrupted during display-only passthrough.")
    if (e.agentId || languages.reply === languages.output) {
      throw new Error("Claude response interrupted during output passthrough.")
    }
    if (interruptedDrains.delete(JSON.stringify([e.agentId, e.turnId, e.index]))) {
      // Protocol chunks already left during bounded draining. Preserve failure;
      // inventing a normal stop here could complete an unfinished tool call.
      throw new Error("Claude response interrupted after the output buffer limit.")
    }
    // Replaying a rejected host stream can call the model again. No partial
    // chunks left the normal buffering path, so replace it with an error only.
    const text = next.signal.aborted ? "" : outputFailure(languages.output)
    if (text) {
      yield { kind: "text", index: 0, text }
      yield { kind: "stop", stopReason: "end_turn", usage: null }
    }
    return { turnId: e.turnId, index: e.index, answer: text, toolUses: [], stopReason: "end_turn", usage: null }
  })
}

async function refreshFinalDisplay($: EngineInterface, state: FinalOutputState, step: FinalStep) {
  let queued = true
  try { queued = await hasPendingPreparedInputs($) } catch { /* Unknown queue state retains manual controls. */ }
  refreshFinalOutput(state, step, queued)
  if (state.selected?.step === step) {
    try { $.ui.invalidate("ui.render") } catch { /* A later render can use the same current completion admission. */ }
  }
}
