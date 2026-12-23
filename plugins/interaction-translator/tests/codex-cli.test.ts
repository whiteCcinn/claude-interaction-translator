import { expect, mock, test } from "claude-code/testing"
import type { EngineInterface } from "claude-code"
import { segmentResponse } from "./segmented-fixtures"
import { requestTranslation } from "../hooks/translation-client"

const cli = { backend: "codex-cli" }

test("translates through Codex stdin without reading an API key or calling HTTP", { options: cli }, async ($, on) => {
  on("config.list", () => ({ value: [] }))
  on("process.run", (_, e) => {
    expect(e.argv[0]).toBe("codex")
    expect(e.argv[1]).toBe("exec")
    expect(e.argv).toContain("--ephemeral")
    expect(e.argv).toContain("read-only")
    expect(e.argv[e.argv.length - 1]).toBe("-")
    expect(e.argv.join(" ")).toContain("natural English")
    expect(JSON.parse(e.init?.stdin ?? "").map((row: { text: string }) => row.text)).toEqual(["修改按钮。保留"])
    expect(e.init?.stdin?.includes("/tmp/demo.txt")).toBe(false)
    expect(e.init?.timeoutMs).toBe(120000)
    return { value: { exitCode: 0, stdout: segmentResponse(e.init?.stdin, "Change the button. Keep __GLM_KEEP_0__."), stderr: "progress only", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("prompt.submit", (_, e) => ({ text: e.text, context: e.context, origin: e.origin }))
  const result = await $.prompt.submit({ text: "修改按钮。保留 /tmp/demo.txt。", origin: { kind: "sdk" }, wait: false })
  expect(result.text).toBe("Change the button. Keep /tmp/demo.txt。")
  expect(result.context?.[0]).toContain("Reply in natural English")
  expect(result.origin?.kind).toBe("sdk")
})

test("preserves custom executable paths and keeps shell syntax exclusively in stdin", { options: { ...cli, codex_path_selection: "手动输入", codex_path: "/opt/My Tools/codex", language: "fr" } }, async ($, on) => {
  on("config.list", () => ({ value: [] }))
  const source = "请翻译：$(touch SHOULD_NOT_RUN)\n第二行"
  on("process.run", (_, e) => {
    expect(e.argv[0]).toBe("/opt/My Tools/codex")
    expect(e.argv.join(" ")).toContain("natural French")
    expect(e.argv.join(" ").includes("SHOULD_NOT_RUN")).toBe(false)
    expect(JSON.parse(e.init?.stdin ?? "").map((row: { text: string }) => row.text)).toEqual(source.split("\n"))
    return { value: { exitCode: 0, stdout: '[{"id":0,"text":"Veuillez traduire : $(touch SHOULD_NOT_RUN)"},{"id":1,"text":"Deuxième ligne"}]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("prompt.submit", (_, e) => ({ text: e.text, context: e.context }))
  const result = await $.prompt.submit({ text: source, origin: { kind: "sdk" }, wait: false })
  expect(result.text).toContain("Deuxième ligne")
  expect(result.context?.[0]).toContain("Reply in natural French")
})

test("native pasted content tags stay byte-for-byte intact while only their prose is translated", { options: cli }, async ($, on) => {
  on("config.list", () => ({ value: [] }))
  mock.clock(on)
  on("ui.render", ($, e) => $.ui.resolve(e).Box({ children: [] }))
  const source = '\n\n<pasted_content id="1dbc">\n请检查回调。\n</pasted_content id="1dbc">\n'
  const translated = source.replace("请检查回调。", "Please check the callback.")
  on("process.run", (_, e) => {
    expect(JSON.parse(e.init?.stdin ?? "")).toEqual([{ id: 0, field: "prose", text: "请检查回调。" }])
    return { value: { exitCode: 0, stdout: '[{"id":0,"text":"Please check the callback."}]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("prompt.submit", (_, e) => ({ text: e.text, context: e.context, origin: e.origin }))
  const accepted = await $.prompt.submit({ text: source, origin: { kind: "composer" }, wait: false })
  expect(accepted.drop).toBe(undefined)
  expect(accepted.text).toBe(source)
  const ui = await $.ui.mount({ plugin: "interaction-translator", surface: "terminal", component: "AbovePrompt", props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 6, bodyColumns: 80, scroll: { offset: 0, bodyRows: 6 }, view: {} } })
  expect((await ui.find({ type: "Text", text: /Please check the callback/ }))?.text?.trim()).toBe("Please check the callback.")
  await ui.unmount()
  const stored = await $.session.append({ door: "prompt", origin: { kind: "composer" }, uuid: "native-paste", message: { type: "user", content: [{ type: "text", text: source }] } })
  expect(stored.message?.content).toEqual([{ type: "text", text: translated }])
})

for (const { indent, description } of [{ indent: "", description: "at the start of input" }, { indent: "\u00a0", description: "after a nonbreaking space" }]) {
  test(`Codex keeps compact CJK list numbers local ${description}`, { options: { ...cli, language: "en" } }, async ($, on) => {
    on("config.list", () => ({ value: [] }))
    mock.clock(on)
    on("ui.invalidate", () => ({ value: undefined }))
    const source = `${indent}1.在测试服务中检查 Primary/Secondary。之前有写入吗？\n\n  2. 是否给链接添加 \`https://\` 前缀？`
    const translated = `${indent}1. In the test service, check Primary/Secondary. Did anything write to it before?\n\n  2. Do links get the \`https://\` prefix?`
    const prose = ["In the test service, check Primary", ". Did anything write to it before?", "Do links get the", "prefix?"]
    const requests: string[][] = []
    on("process.run", (_, e) => {
      const rows = JSON.parse(e.init?.stdin ?? "") as { id: number; text: string }[]
      requests.push(rows.map(row => row.text))
      const stdout = JSON.stringify(rows.map(({ id, text }) => ({ id, text: text.startsWith("1.") ? `1. ${prose[id]}` : prose[id] })))
      return { value: { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
    })
    on("prompt.submit", (_, e) => ({ text: e.text, context: e.context, origin: e.origin }))
    const result = await $.prompt.submit({ text: source, origin: { kind: "composer" }, wait: false })
    expect(result.drop).toBe(undefined)
    expect(requests).toEqual([["在测试服务中检查 Primary", "。之前有写入吗？", "是否给链接添加", "前缀？"]])
    expect(result.text).toBe(source)
    const row = await $.session.append({ door: "prompt", origin: { kind: "composer" }, uuid: "compact-list", message: { type: "user", content: [{ type: "text", text: source }] } })
    expect(row.message?.content).toEqual([{ type: "text", text: translated }])
  })
}

test("pasted questions with enumeration commas keep numbering local across a data example", { options: { ...cli, language: "en" } }, async ($, on) => {
  on("config.list", () => ({ value: [] }))
  mock.clock(on)
  on("ui.invalidate", () => ({ value: undefined }))
  const example = '"items":[{"id":3,\n"types":["file/one","file/two","file/three"]}]'
  const paste = (lines: string[]) => '\n\n<pasted_content id="0abc">\n' + lines.join("\n") + '\n</pasted_content id="0abc">\n'
  const source = paste(["1、文件多大？", "2、mode=1 是什么意思？", "3、支持哪些格式？例如", example, "4、能下载吗？"])
  const expected = paste(["1、 How large is the file?", "2、 What does mode=1 mean?", "3、 Which formats are supported? For example", example, "4、 Can I download it?"])
  const translations = new Map([
    ["文件多大？", "How large is the file?"],
    ["mode=1 是什么意思？", "What does mode=1 mean?"],
    ["支持哪些格式？例如", "Which formats are supported? For example"],
    ["能下载吗？", "Can I download it?"],
  ])
  const requests: string[][] = []
  on("process.run", (_, e) => {
    const rows = JSON.parse(e.init?.stdin ?? "") as { id: number; text: string }[]
    requests.push(rows.filter(row => row.text.includes("？")).map(row => row.text).sort())
    // A translator may turn a visible enumeration comma into a Markdown list.
    const stdout = JSON.stringify(rows.map(({ id, text }) => ({
      id, text: translations.get(text) ?? text.replace(/^(\d+)、/u, "$1. "),
    })))
    return { value: { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("prompt.submit", (_, e) => ({ text: e.text, context: e.context, origin: e.origin }))
  const result = await $.prompt.submit({ text: source, origin: { kind: "composer" }, wait: false })
  expect(requests).toEqual([[...translations.keys()].sort()])
  expect(result.drop).toBe(undefined)
  expect(result.text).toBe(source)
  const stored = await $.session.append({ door: "prompt", origin: { kind: "composer" }, uuid: "pasted-questions", message: { type: "user", content: [{ type: "text", text: source }] } })
  expect(stored.message?.content).toEqual([{ type: "text", text: expected }])
})

test("stops on a nonzero Codex exit without using stderr or falling back to API", { options: cli }, async ($, on) => {
  on("config.list", () => ({ value: [] }))
  on("process.run", () => ({ value: { exitCode: 1, stdout: "partial translation", stderr: "private diagnostics", isStdoutTruncated: false, isStderrTruncated: false } }))
  const result = await $.prompt.submit({ text: "你好", origin: { kind: "sdk" }, wait: false })
  expect(result.drop).toContain("Codex CLI")
  expect(result.drop?.includes("private diagnostics")).toBe(false)
  expect(result.text).toBe(undefined)
})

test("stops when Codex cannot start or times out", { options: cli }, async ($, on) => {
  on("config.list", () => ({ value: [] }))
  on("process.run", () => { throw new Error("private process error") })
  const result = await $.prompt.submit({ text: "你好", origin: { kind: "sdk" }, wait: false })
  expect(result.drop).toContain("Codex CLI")
  expect(result.drop?.includes("private process error")).toBe(false)
})

for (const { name, executable, cwdExists, launchCode, recovered } of [
  { name: "recovers after the session directory is removed", executable: "codex", cwdExists: false, launchCode: "ENOENT", recovered: true },
  { name: "recovers an absolute executable after the session directory is removed", executable: "/bin/codex", cwdExists: false, launchCode: "ENOENT", recovered: true },
  { name: "does not retry a missing executable from an existing session directory", executable: "codex", cwdExists: true, launchCode: "ENOENT", recovered: false },
  { name: "does not reinterpret a relative executable from another directory", executable: "./codex", cwdExists: false, launchCode: "ENOENT", recovered: false },
  { name: "does not retry other process failures after a directory is removed", executable: "codex", cwdExists: false, launchCode: "EACCES", recovered: false },
]) {
  test(`Codex ${name}`, async () => {
    const root = "/tmp/fixture/plugin"
    const cwd = "/tmp/fixture/worktree"
    let now = 0
    const calls: Parameters<EngineInterface["process"]["run"]>[] = []
    const $ = {
      plugin: { name: "interaction-translator", root },
      config: { list: async () => [] },
      clock: { now: async () => now },
      session: { cwd: async () => cwd },
      fs: { exists: async (path: string) => { expect(path).toBe(cwd); return cwdExists } },
      process: { run: async (...args: Parameters<EngineInterface["process"]["run"]>) => {
        calls.push(args)
        if (calls.length === 1) {
          now += 13
          throw new Error(`interaction-translator: $.process.run(${executable}) failed to start: ${launchCode}: private launch detail`)
        }
        return { exitCode: 0, stdout: "你好。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
      } },
    } as unknown as EngineInterface
    const result = await requestTranslation($, { ...cli, codex_path_selection: "手动输入", codex_path: executable, codex_timeout_seconds: 300 }, {},
      "Translate into Chinese.", "Hello.", 2048, new AbortController().signal)
    const first = calls[0]
    expect(first?.[0][0]).toBe(executable)
    expect(first?.[1]).toEqual({ stdin: "Hello.", timeoutMs: 300_000 })
    expect(calls.length).toBe(recovered ? 2 : 1)
    if (recovered) {
      expect(calls[1]).toEqual([first?.[0], { stdin: "Hello.", timeoutMs: 299_987, cwd: root }])
      expect(result).toEqual({ text: "你好。" })
    } else {
      expect("drop" in result && result.drop).toContain("TR_CLI_PROCESS")
      expect(JSON.stringify(result)).not.toContain("private launch detail")
    }
  })
}

for (const output of ["", "   "]) {
  test(`rejects empty Codex stdout ${JSON.stringify(output)}`, { options: cli }, async ($, on) => {
  on("config.list", () => ({ value: [] }))
    on("process.run", () => ({ value: { exitCode: 0, stdout: output, stderr: "Hello.", isStdoutTruncated: false, isStderrTruncated: false } }))
    const result = await $.prompt.submit({ text: "你好", origin: { kind: "sdk" }, wait: false })
    expect(result.drop).toContain("Codex CLI")
    expect(result.text).toBe(undefined)
  })
}

test("rejects truncated Codex stdout", { options: cli }, async ($, on) => {
  on("config.list", () => ({ value: [] }))
  on("process.run", () => ({ value: { exitCode: 0, stdout: "partial", stderr: "", isStdoutTruncated: true, isStderrTruncated: false } }))
  const result = await $.prompt.submit({ text: "你好", origin: { kind: "sdk" }, wait: false })
  expect(result.drop).toContain("Codex CLI")
  expect(result.text).toBe(undefined)
})

for (const output of ["Keep the path.", "Keep __GLM_KEEP_0__ and __GLM_KEEP_0__."]) {
  test(`rejects malformed Codex structured translations: ${output}`, { options: cli }, async ($, on) => {
  on("config.list", () => ({ value: [] }))
    on("process.run", () => ({ value: { exitCode: 0, stdout: output, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }))
    const result = await $.prompt.submit({ text: "保留 /tmp/demo.txt", origin: { kind: "sdk" }, wait: false })
    expect(result.drop).toContain("TR_SEGMENT_INVALID")
  })
}

test("bypasses commands and empty inputs in Codex mode", { options: cli }, async ($, on) => {
  on("config.list", () => ({ value: [] }))
  on("ui.invalidate", () => ({ value: undefined }))
  on("prompt.submit", (_, e) => ({ text: e.text }))
  for (const text of ["/help 中文", "!echo 中文", "#记忆", "", "   "]) {
    const result = await $.prompt.submit({ text, origin: { kind: "composer" }, wait: false })
    expect(result.text).toBe(text)
  }
})

test("shows Codex CLI in interactive translation feedback", { options: cli }, async ($, on) => {
  on("config.list", () => ({ value: [] }))
  const clock = mock.clock(on)
  on("ui.render", ($, e) => $.ui.resolve(e).Box({ children: [] }))
  on("process.run", async () => {
    await clock.sleep(500)
    return { value: { exitCode: 0, stdout: "Hello.", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on("prompt.submit", (_, e) => ({ text: e.text }))
  const submission = $.prompt.submit({ text: "你好", origin: { kind: "composer" }, wait: false })
  await clock.settle()
  const ui = await $.ui.mount({ plugin: "interaction-translator", surface: "terminal", component: "AbovePrompt", props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 6, bodyColumns: 80, scroll: { offset: 0, bodyRows: 6 }, view: {} } })
  expect((await ui.find({ type: "Text", text: /翻译中/ }))?.text).toContain("Codex CLI")
  await clock.advance(500)
  expect((await submission).text).toBe("你好")
  const row = await $.session.append({ door: "prompt", origin: { kind: "composer" }, uuid: "codex-prompt", message: { type: "user", content: [{ type: "text", text: "你好" }] } })
  expect(row.message?.content).toEqual([{ type: "text", text: "Hello." }])
  await ui.unmount()
})
