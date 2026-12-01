import { expect, mock, test } from "claude-code/testing"
import type { TurnStepChunk } from "claude-code"
import { mountFreshDisplay } from "./display-fixtures"
import { MAX_DISPLAY_PENDING, MAX_DISPLAY_SOURCE_BYTES } from "../hooks/display-translation"

const step = { turnId: "display-only", index: 0, model: "claude-test", messageCount: 1 }
const stop: TurnStepChunk = { kind: "stop", stopReason: "end_turn", usage: null }

for (const backend of ["api", "codex-cli"]) {
  test(`${backend} retains the native original during missing-segment repair then assembles all local code`, { options: { output_trigger: "auto", backend } }, async ($, on) => {
    const clock = mock.clock(on)
    on("config.list", () => ({ value: [] }))
    on("env.get", () => ({ value: "example-token" }))
    let calls = 0
    const translate = async (input: string) => {
      calls++
      const rows = JSON.parse(input) as { id: number }[]
      if (calls === 1) return '[{"id":0,"text":"读取"}]'
      expect(rows.map(row => row.id)).toEqual([1])
      await clock.sleep(1000)
      return '[{"id":1,"text":"和"}]'
    }
    on("http.fetch", async (_, e) => ({ value: { ok: true, status: 200, headers: {}, text: JSON.stringify({ choices: [{ message: { content: await translate(JSON.parse(String(e.init?.body)).messages[1].content) } }] }) } }))
    on("process.run", async (_, e) => ({ value: { exitCode: 0, stdout: await translate(e.init?.stdin ?? ""), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }))
    on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
    const source = "Read `first.go` and `second.go`."
    const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: source, isFirstOfReply: true } })
    await clock.advance(300)
    expect(calls).toBe(2)
    expect(await ui.find({ type: "Markdown", text: source })).toBeDefined()
    await clock.advance(1000)
    expect(await ui.find({ type: "Markdown", text: "读取 `first.go` 和 `second.go`." })).toBeDefined()
    await ui.redraw({ text: source, isFirstOfReply: true })
    await clock.advance(300)
    expect(calls).toBe(2)
    await ui.unmount()
  })
}

for (const backend of ["api", "codex-cli"]) {
  test(`${backend} keeps the native original until its complete display translation is ready`, { options: { output_trigger: "auto", backend, claude_language: "fr" } }, async ($, on) => {
    const clock = mock.clock(on)
    on("config.list", () => ({ value: [] }))
    on("env.get", () => ({ value: "example-token" }))
    let calls = 0
    on("http.fetch", async () => {
      calls += 1
      await clock.sleep(1000)
      return { value: { ok: true, status: 200, headers: {}, text: JSON.stringify({ choices: [{ message: { content: "完整的中文译文。" } }] }) } }
    })
    on("process.run", async () => {
      calls += 1
      await clock.sleep(1000)
      return { value: { exitCode: 0, stdout: "完整的中文译文。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
    })
    on("ui.render", { component: "AssistantMessage" }, ($, e) => {
      expect(e.props.isSummary).toBe(true)
      expect(e.props.onScreen).toEqual({ first: 0, last: 1, of: 2 })
      return $.ui.resolve(e).Markdown({ text: e.props.text })
    })
    const props = { text: "Bonjour. Voici la réponse complète.", isFirstOfReply: true, isSummary: true as const, onScreen: { first: 0, last: 1, of: 2 } }
    const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props })
    expect((await ui.find({ type: "Markdown", text: props.text }))?.text).toBe(props.text)
    expect(calls).toBe(0)
    await clock.advance(300)
    expect(calls).toBe(1)
    expect((await ui.find({ type: "Markdown", text: props.text }))?.text).toBe(props.text)
    expect(await ui.find({ text: "完整的中文译文。" })).toBe(undefined)
    await clock.advance(1000)
    expect((await ui.find({ type: "Markdown", text: "完整的中文译文。" }))?.text).toBe("完整的中文译文。")
    expect(await ui.find({ type: "Markdown", text: props.text })).toBe(undefined)
    expect(props.text).toBe("Bonjour. Voici la réponse complète.")
    expect(calls).toBe(1)
    await ui.unmount()
  })
}

test("display-only leaves headless response chunks and result in the original language", { options: { output_trigger: "auto", backend: "codex-cli", output_mode: "display-only" } }, async ($, on) => {
  on("config.list", () => ({ value: [] }))
  let calls = 0
  on("process.run", () => {
    calls += 1
    return { value: { exitCode: 0, stdout: "你好。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("turn.step", async function* (_, e) {
    yield { kind: "text", index: 0, text: "Hello." }
    yield stop
    return { ...e, answer: "Hello.", toolUses: [], stopReason: "end_turn", usage: null }
  })
  const stream = $.turn.step(step)
  const chunks: TurnStepChunk[] = []
  let answer = ""
  while (true) {
    const item = await stream.next()
    if (item.done) { answer = item.value.answer; break }
    chunks.push(item.value)
  }
  expect(chunks).toEqual([{ kind: "text", index: 0, text: "Hello." }, stop])
  expect(answer).toBe("Hello.")
  expect(calls).toBe(0)
})

test("display-only translates a newly appended visible assistant row without rewriting its source", { options: { output_trigger: "auto", backend: "codex-cli", output_mode: "display-only" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("session.start", (_, e) => ({ cwd: e.cwd }))
  let calls = 0
  on("process.run", (_, e) => {
    calls += 1
    expect(e.init?.stdin).toBe("Hello.")
    return { value: { exitCode: 0, stdout: "你好。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  await $.session.start({ cwd: "/tmp/display-translation", surface: "terminal", isInteractive: true })
  const props = { text: "Hello.", isFirstOfReply: true }
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props })
  const band = await $.ui.mount({ plugin: "interaction-translator", surface: "terminal", component: "AbovePrompt", props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 6, bodyColumns: 100, scroll: { offset: 0, bodyRows: 6 }, view: {} } })
  await clock.advance(500)
  expect((await ui.find({ type: "Markdown", text: "你好。" }))?.text).toBe("你好。")
  await band.press({ key: "toggle-selected-output-view" })
  expect(await ui.find({ type: "Markdown", text: props.text })).toBeDefined()
  await ui.press({ key: "toggle-output-view" })
  expect(await ui.find({ type: "Markdown", text: "你好。" })).toBeDefined()
  expect(props.text).toBe("Hello.")
  expect(calls).toBe(1)
  await band.unmount()
  await ui.unmount()
})

test("repaints and resize do not repeat a completed visible translation", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  let calls = 0
  on("process.run", () => { calls += 1; return { value: { exitCode: 0, stdout: "你好。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } } })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const props = { text: "Hello.", isFirstOfReply: true }
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props })
  await clock.advance(500)
  await ui.redraw(props)
  await clock.advance(1000)
  expect((await ui.find({ type: "Markdown", text: "你好。" }))?.text).toBe("你好。")
  expect(calls).toBe(1)
  await ui.unmount()
})

test("source updates discard stale translation completions", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  const seen: string[] = []
  on("process.run", async (_, e) => {
    const text = e.init?.stdin ?? ""
    seen.push(text)
    if (text === "Old.") await clock.sleep(1000)
    else await clock.sleep(2000)
    return { value: { exitCode: 0, stdout: text === "Old." ? "旧译文。" : "新译文。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: "Old.", isFirstOfReply: true } })
  await clock.advance(200)
  await ui.redraw({ text: "New.", isFirstOfReply: true })
  expect((await ui.find({ type: "Markdown", text: "New." }))?.text).toBe("New.")
  await clock.advance(1500)
  expect((await ui.find({ type: "Markdown", text: "New." }))?.text).toBe("New.")
  expect(await ui.find({ text: "旧译文。" })).toBe(undefined)
  await clock.advance(1000)
  expect((await ui.find({ type: "Markdown", text: "新译文。" }))?.text).toBe("新译文。")
  expect(await ui.find({ text: "旧译文。" })).toBe(undefined)
  expect(seen).toEqual(["Old.", "New."])
  await ui.unmount()
})

test("summary translation uses only the exact visible summary and keeps readonly metadata", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("process.run", (_, e) => {
    expect(e.init?.stdin).toBe("Visible summary.")
    expect(e.init?.stdin?.includes("hidden")).toBe(false)
    return { value: { exitCode: 0, stdout: "可见摘要。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => {
    expect(e.props.isSummary).toBe(true)
    expect(e.props.isFirstOfReply).toBe(false)
    return $.ui.resolve(e).Markdown({ text: e.props.text })
  })
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: "Visible summary.", isFirstOfReply: false, isSummary: true } })
  await clock.advance(500)
  expect((await ui.find({ type: "Markdown", text: "可见摘要。" }))?.text).toBe("可见摘要。")
  await ui.unmount()
})

test("failure and retry retain the original until the retry succeeds", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  let calls = 0
  on("process.run", async () => {
    calls += 1
    if (calls > 1) await clock.sleep(1000)
    return { value: { exitCode: calls === 1 ? 1 : 0, stdout: calls === 1 ? "partial" : "你好。", stderr: "private diagnostics", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: "Hello.", isFirstOfReply: true } })
  await clock.advance(500)
  expect((await ui.find({ type: "Markdown", text: "Hello." }))?.text).toBe("Hello.")
  expect((await ui.find({ type: "Text", text: /输出翻译失败/ }))?.text).toContain("已保留原文")
  expect(await ui.find({ text: /private diagnostics|partial/ })).toBe(undefined)
  await ui.redraw()
  await clock.advance(1000)
  expect(calls).toBe(1)
  await ui.press({ key: "retry-output-translation" })
  expect((await ui.find({ type: "Markdown", text: "Hello." }))?.text).toBe("Hello.")
  await clock.advance(300)
  expect((await ui.find({ type: "Markdown", text: "Hello." }))?.text).toBe("Hello.")
  expect(await ui.find({ type: "Text", text: /输出翻译失败/ })).toBe(undefined)
  await clock.advance(1000)
  expect((await ui.find({ type: "Markdown", text: "你好。" }))?.text).toBe("你好。")
  expect(await ui.find({ type: "Markdown", text: "Hello." })).toBe(undefined)
  expect(calls).toBe(2)
  await ui.unmount()
})

test("offscreen rows and incomplete code units never start background translation", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  let calls = 0
  on("config.list", () => ({ value: [] }))
  on("process.run", () => { calls += 1; return { value: { exitCode: 0, stdout: "should not run", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } } })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  for (const props of [
    { text: "Offscreen.", isFirstOfReply: true, onScreen: null },
    { text: "See `/tmp/", isFirstOfReply: true },
    { text: "file.go` now", isFirstOfReply: false },
    { text: "fmt.Println(1)\n```", isFirstOfReply: false },
  ]) {
    const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props })
    await clock.advance(500)
    expect((await ui.find({ type: "Markdown", text: props.text }))?.text).toBe(props.text)
    await ui.unmount()
  }
  expect(calls).toBe(0)
})

test("code-only visible blocks are preserved without a translation request", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  let calls = 0
  on("process.run", () => { calls += 1; return { value: { exitCode: 0, stdout: "__GLM_KEEP_0__", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } } })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const text = '```go\nfmt.Println("hello")\n```'
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text, isFirstOfReply: true } })
  await clock.advance(500)
  expect((await ui.find({ type: "Markdown", text }))?.text).toBe(text)
  expect(calls).toBe(0)
  await ui.unmount()
})

test("visible display translation keeps the output progress card", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("session.start", (_, e) => ({ cwd: e.cwd }))
  on("process.run", async () => {
    await clock.sleep(1000)
    return { value: { exitCode: 0, stdout: "你好。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("ui.render", ($, e) => {
    const ui = $.ui.resolve(e)
    return e.component === "AssistantMessage" ? ui.Markdown({ text: e.props.text }) : ui.Box({ children: [] })
  })
  await $.session.start({ cwd: "/tmp/display-progress", surface: "terminal", isInteractive: true })
  const progress = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AbovePrompt", props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 6, bodyColumns: 80, scroll: { offset: 0, bodyRows: 6 }, view: {} } })
  const message = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: "Hello.", isFirstOfReply: true } })
  await clock.advance(300)
  expect((await progress.find({ type: "Text", text: /输出翻译中/ }))?.text).toContain("Codex CLI")
  await clock.advance(1000)
  expect((await progress.find({ type: "Text", text: /输出翻译完成/ }))?.text).toContain("1.0 秒")
  await message.unmount()
  await progress.unmount()
})

test("all active steps must settle before visible text translation starts", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  let calls = 0
  on("process.run", () => { calls += 1; return { value: { exitCode: 0, stdout: "完成。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } } })
  on("turn.step", async function* (_, e) {
    await clock.sleep(e.agentId ? 1000 : 300)
    yield { kind: "text", index: 0, text: "Complete." }
    yield stop
    return { ...e, answer: "Complete.", toolUses: [], stopReason: "end_turn", usage: null }
  })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const main = (async () => { for await (const _ of $.turn.step(step)) {} })()
  const child = (async () => { for await (const _ of $.turn.step({ ...step, turnId: "child", agentId: "child-agent" })) {} })()
  await clock.settle()
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: "Complete.", isFirstOfReply: true } })
  await clock.advance(500)
  await main
  expect(calls).toBe(0)
  expect((await ui.find({ type: "Markdown", text: "Complete." }))?.text).toBe("Complete.")
  await clock.advance(1000)
  await child
  expect(calls).toBe(1)
  expect((await ui.find({ type: "Markdown", text: "完成。" }))?.text).toBe("完成。")
  await ui.unmount()
})

test("queue pressure and oversized sources preserve native originals", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("session.end", (_, e) => ({ sessionId: e.sessionId }))
  let calls = 0
  on("process.run", async () => {
    calls += 1
    await clock.sleep(1000)
    return { value: { exitCode: 0, stdout: "完成。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const rows = []
  for (let index = 0; index <= MAX_DISPLAY_PENDING; index += 1) {
    const text = `Original ${index}.`
    const row = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text, isFirstOfReply: true } })
    rows.push(row)
    expect((await row.find({ type: "Markdown", text }))?.text).toBe(text)
  }
  // Exceed the byte limit without exceeding the host's 100,000-character tree limit.
  const text = "原".repeat(Math.floor(MAX_DISPLAY_SOURCE_BYTES / 3) + 1)
  const oversized = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text, isFirstOfReply: true } })
  expect((await oversized.find({ type: "Markdown" }))?.text === text).toBe(true)
  expect((await oversized.find({ type: "Text", text: /输出翻译失败/ }))?.text).toContain("已保留原文")
  expect(calls).toBe(0)
  for (const row of rows) await row.unmount()
  await oversized.unmount()
  await $.session.end({ reason: "clear", sessionId: "queue-test", resume: { id: "queue-test" } })
  await clock.advance(500)
  expect(calls).toBe(0)
})

test("display failure progress accurately reports the retained original", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("process.run", () => ({ value: { exitCode: 1, stdout: "", stderr: "private diagnostics", isStdoutTruncated: false, isStderrTruncated: false } }))
  on("ui.render", ($, e) => {
    const ui = $.ui.resolve(e)
    return e.component === "AssistantMessage" ? ui.Markdown({ text: e.props.text }) : ui.Box({ children: [] })
  })
  const progress = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AbovePrompt", props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 6, bodyColumns: 80, scroll: { offset: 0, bodyRows: 6 }, view: {} } })
  const message = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: "Original reply.", isFirstOfReply: true } })
  await clock.advance(500)
  expect((await message.find({ type: "Markdown", text: "Original reply." }))?.text).toBe("Original reply.")
  expect((await progress.find({ type: "Text", text: /× 输出翻译失败/ }))?.text).toContain("已保留原文")
  expect(await progress.find({ text: /未显示原文|private diagnostics/ })).toBe(undefined)
  await message.unmount()
  await progress.unmount()
})

test("source stream failures are not converted into translated answers or synthetic stops", async ($, on) => {
  let calls = 0
  on("turn.step", async function* () {
    calls += 1
    yield { kind: "text", index: 0, text: "Partial original." }
    throw new Error("original stream failure")
  })
  const chunks: TurnStepChunk[] = []
  let failed = false
  try { for await (const chunk of $.turn.step(step)) chunks.push(chunk) }
  catch { failed = true }
  expect(failed).toBe(true)
  expect(calls).toBe(1)
  expect(chunks).toEqual([{ kind: "text", index: 0, text: "Partial original." }])
})

test("display-only does not replace oversized source streams", async ($, on) => {
  const text = "Original. ".repeat(40000)
  on("turn.step", async function* (_, e) {
    yield { kind: "text", index: 0, text }
    yield stop
    return { ...e, answer: text, toolUses: [], stopReason: "end_turn", usage: null }
  })
  const chunks: TurnStepChunk[] = []
  for await (const chunk of $.turn.step(step)) chunks.push(chunk)
  expect(chunks).toEqual([{ kind: "text", index: 0, text }, stop])
})

test("leaving the viewport before scheduling cancels queued display work", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: "Hello.", isFirstOfReply: true } })
  await ui.redraw({ text: "Hello.", isFirstOfReply: true, onScreen: null })
  await clock.advance(1000)
  expect((await ui.find({ type: "Markdown", text: "Hello." }))?.text).toBe("Hello.")
  await ui.unmount()
})

test("clearing a visible row before scheduling cancels its obsolete translation", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  let calls = 0
  on("process.run", () => { calls += 1; return { value: { exitCode: 0, stdout: "旧译文。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } } })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: "Old.", isFirstOfReply: true } })
  await ui.redraw({ text: "  ", isFirstOfReply: true })
  await clock.advance(1000)
  expect(calls).toBe(0)
  expect(await ui.find({ text: "旧译文。" })).toBe(undefined)
  await ui.unmount()
})

test("an offscreen attached surface cannot cancel the terminal's visible translation", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  const sources: string[] = []
  on("process.run", (_, e) => {
    sources.push(e.init?.stdin ?? "")
    return { value: { exitCode: 0, stdout: "终端译文。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const props = { text: "Terminal text.", isFirstOfReply: true }
  const terminal = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", requestId: "shared-row", props })
  const desktop = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "desktop", component: "AssistantMessage", requestId: "shared-row", props: { ...props, onScreen: null } })
  await clock.advance(1000)
  expect(sources).toEqual(["Terminal text."])
  expect((await terminal.find({ type: "Markdown", text: "终端译文。" }))?.text).toBe("终端译文。")
  expect((await desktop.find({ type: "Markdown", text: "Terminal text." }))?.text).toBe("Terminal text.")
  await desktop.unmount()
  await terminal.unmount()
})

test("attached surfaces keep their exact visible text and translations independent", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  const sources: string[] = []
  on("process.run", (_, e) => {
    const source = e.init?.stdin ?? ""
    sources.push(source)
    return { value: { exitCode: 0, stdout: source === "Terminal text." ? "终端译文。" : "桌面译文。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const terminal = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", requestId: "shared-row", props: { text: "Terminal text.", isFirstOfReply: true } })
  const desktop = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "desktop", component: "AssistantMessage", requestId: "shared-row", props: { text: "Desktop text.", isFirstOfReply: true } })
  await clock.advance(1000)
  expect(sources).toEqual(["Terminal text.", "Desktop text."])
  expect((await terminal.find({ type: "Markdown", text: "终端译文。" }))?.text).toBe("终端译文。")
  expect((await desktop.find({ type: "Markdown", text: "桌面译文。" }))?.text).toBe("桌面译文。")
  await desktop.unmount()
  await terminal.unmount()
})

test("display translation runs at most two backend calls concurrently", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  let active = 0
  let maximum = 0
  let calls = 0
  on("process.run", async (_, e) => {
    calls += 1
    active += 1
    maximum = Math.max(maximum, active)
    await clock.sleep(1000)
    active -= 1
    return { value: { exitCode: 0, stdout: `译文 ${e.init?.stdin}`, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const rows = []
  for (let index = 0; index < 5; index += 1) rows.push(await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: `Reply ${index}.`, isFirstOfReply: true } }))
  await clock.advance(300)
  expect(calls).toBe(2)
  expect(active).toBe(2)
  await clock.advance(4000)
  expect(calls).toBe(5)
  expect(maximum).toBe(2)
  for (const [index, row] of rows.entries()) {
    expect((await row.find({ type: "Markdown", text: `译文 Reply ${index}.` }))?.text).toBe(`译文 Reply ${index}.`)
    await row.unmount()
  }
})

test("session clear drops queued work and ignores late results from the previous session", { options: { output_trigger: "auto", backend: "codex-cli" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("session.end", (_, e) => ({ sessionId: e.sessionId }))
  const sources: string[] = []
  on("process.run", async (_, e) => {
    const text = e.init?.stdin ?? ""
    sources.push(text)
    if (text === "Old.") await clock.sleep(1000)
    return { value: { exitCode: 0, stdout: text === "Old." ? "旧会话译文。" : "新会话译文。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const old = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", requestId: "row", props: { text: "Old.", isFirstOfReply: true } })
  await clock.advance(200)
  const queued = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: "Queued.", isFirstOfReply: true } })
  await old.unmount()
  await queued.unmount()
  await $.session.end({ reason: "clear", sessionId: "old-session", resume: { id: "old-session" } })
  const current = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", requestId: "row", props: { text: "New.", isFirstOfReply: true } })
  await clock.advance(2000)
  expect(sources).toEqual(["Old.", "New."])
  expect((await current.find({ type: "Markdown", text: "新会话译文。" }))?.text).toBe("新会话译文。")
  expect(await current.find({ text: "旧会话译文。" })).toBe(undefined)
  await current.unmount()
})
