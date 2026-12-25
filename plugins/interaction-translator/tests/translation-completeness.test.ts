import { expect, mock, test } from "claude-code/testing"
import { protectText } from "../hooks/protected-text"
import { assembleProtectedBatch, parseSegmentResponse, prepareProtectedBatch, segmentRequest } from "../hooks/protected-segments"
import { protectedTextFormat } from "../hooks/segmented-translation"
import { mountFreshDisplay } from "./display-fixtures"

// A public, synthetic outline with the same failure shape as the reported
// long reply. Never commit the user's transcript or provider response.
const outline = [
  "Reviewed the services. Most work belongs in `admin`.",
  "",
  "## Current services",
  "",
  "| Service | Role | Single account? |",
  "|---|---|---|",
  "| **collector** | Sends records to `scan_queue`. | No. |",
  "| **admin** | Submits `projects` and processes callbacks. | Yes. |",
  "",
  "## Proposed approach",
  "1. **Configure accounts.** Read `AccountId` from configuration.",
  "2. **Separate quotas.** Keep one `daily_count` per account.",
  "",
  "## Questions",
  "- Confirm the quota before enabling `account_2`.",
].join("\n")

function planFor(source: string) {
  const plan = prepareProtectedBatch([{ protectedText: protectText(source), field: "response" }])
  if (!plan) throw new Error("Missing translation plan")
  return plan
}

test("one surviving sentence cannot validate the loss of the rest of an outline", () => {
  const plan = planFor(outline)
  const rows = plan.segments.map((segment, index) => ({ id: segment.id, text: index === 0 ? "工作主要集中在管理服务。" : "" }))
  const parsed = parseSegmentResponse(JSON.stringify(rows), plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toBe(undefined)
  expect(parsed.validation.missing > 0).toBe(true)
})

test("large requests present independent fragments without full-answer context or source adjacency", () => {
  const plan = planFor(outline)
  const request = segmentRequest(plan)
  const rows = JSON.parse(request) as { id: number; field: string; text: string }[]
  expect(request).toBe(segmentRequest(plan))
  expect(rows.map(row => row.id)).not.toEqual(plan.segments.map(segment => segment.id))
  for (const row of rows) {
    expect(Object.keys(row).sort()).toEqual(["field", "id", "text"])
    expect(row.text).toBe(plan.segments[row.id]?.text)
  }
  const parsed = parseSegmentResponse(JSON.stringify(rows.map(row => ({ id: row.id, text: row.text }))), plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual([outline])
})

test("line breaks, table cells, emphasis and list boundaries stay in the local scaffold", () => {
  const source = "## Overview\r\n\r\n| Service | Role |\r\n|---|---|\r\n| **worker** | Reads `queue`. |\r\n\r\n1. **Next step:** Add accounts.\r\n- Keep quotas."
  const plan = planFor(source)
  const translations: Record<string, string> = {
    Overview: "概述", Service: "服务", Role: "职责", worker: "任务进程",
    Reads: "读取", "Next step:": "下一步：", "Add accounts.": "增加账号。", "Keep quotas.": "保留配额。",
  }
  const rows = plan.segments.map(segment => {
    expect(/[\r\n|*]/.test(segment.text)).toBe(false)
    expect(translations[segment.text]).toBeDefined()
    return { id: segment.id, text: translations[segment.text] }
  }).reverse()
  const parsed = parseSegmentResponse(JSON.stringify(rows), plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual(["## 概述\r\n\r\n| 服务 | 职责 |\r\n|---|---|\r\n| **任务进程** | 读取 `queue`. |\r\n\r\n1. **下一步：** 增加账号。\r\n- 保留配额。"])
})

for (const corrupt of ["", "。", "第一段\n第二段", "单元格 | 其他单元格", "**新增标题**", "1. 新增编号"]) {
  test(`rejects dropped prose or injected structure: ${JSON.stringify(corrupt)}`, () => {
    const plan = planFor("Read `queue` and keep every record.")
    const parsed = parseSegmentResponse(JSON.stringify(plan.segments.map(segment => ({ id: segment.id, text: segment.id === 0 ? "读取" : corrupt }))), plan)
    expect(assembleProtectedBatch(plan, parsed.values)).toBe(undefined)
  })
}

test("empty source gaps stay local instead of allowing prose to migrate around anchors", () => {
  const plan = planFor("`first` and `second`")
  const rows = JSON.parse(segmentRequest(plan)) as { id: number; text: string }[]
  expect(rows.map(row => row.text)).toEqual(["and"])
  const parsed = parseSegmentResponse(JSON.stringify(rows.map(row => ({ id: row.id, text: row.text ? "和" : "" }))), plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual(["`first` 和 `second`"])
})

test("one translated phrase cannot conceal a near-empty summary of a long span", () => {
  const plan = planFor("Collect every creative and preserve callbacks, counters, account ownership, history and import validation before submitting `projects`.")
  const parsed = parseSegmentResponse(JSON.stringify(plan.segments.map((segment, index) => ({ id: segment.id, text: index === 0 ? "提交" : "" }))), plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toBe(undefined)
})

test("CJK translations can contract heavily while retaining a complete span", () => {
  const plan = planFor("## Internationalization\nAdministration reads `configuration`.")
  const translations: Record<string, string> = { Internationalization: "国际化", "Administration reads": "管理端读取" }
  const parsed = parseSegmentResponse(JSON.stringify(plan.segments.map(segment => ({ id: segment.id, text: translations[segment.text] ?? "" }))), plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual(["## 国际化\n管理端读取 `configuration`."])
})

test("English articles separated from inline names cannot fail an otherwise complete CJK translation", () => {
  const source = "Read `entry`. The `records` table stores IDs."
  const fields = [{ protectedText: protectText(source), field: "prose" }]
  for (const target of ["cn", "jp"] as const) {
    const plan = prepareProtectedBatch(fields, { source: "en", target })
    if (!plan) throw new Error("Missing translation plan")
    const rows = JSON.parse(segmentRequest(plan)) as { id: number; text: string }[]
    expect(rows.map(row => row.text)).toEqual(["Read", "table stores IDs."])
    const translations = target === "cn" ? ["读取", "表存储 ID。"] : ["読み取る", "テーブルには ID が格納されます。"]
    const parsed = parseSegmentResponse(JSON.stringify(rows.map(row => ({ id: row.id, text: translations[row.id] }))), plan)
    expect(assembleProtectedBatch(plan, parsed.values)).toEqual([`${translations[0]} \`entry\`. \`records\` ${translations[1]}`])
  }
  const french = prepareProtectedBatch(fields, { source: "en", target: "fr" })
  expect(french?.segments.map(row => row.text)).toContain(". The")
  const unknownSource = prepareProtectedBatch(fields, { source: "auto", target: "cn" })
  expect(unknownSource?.segments.map(row => row.text)).toContain(". The")
})

test("Chinese questions put the question after an inline subject and its translated condition", () => {
  const source = "**What happens when `cache` is invalid** (details)\r\n> ## 2. What happens if `flag` is not enabled?"
  const plan = prepareProtectedBatch([{ protectedText: protectText(source), field: "prose" }], { source: "en", target: "cn" })
  if (!plan) throw new Error("Missing translation plan")
  expect(plan.segments.map(s => s.text)).toEqual(["is invalid", "(details)", "is not enabled"])
  const rows = ["无效", "（详情）", "未启用"].map((text, id) => ({ id, text }))
  const parsed = parseSegmentResponse(JSON.stringify(rows.reverse()), plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual(["**当 `cache` 无效时会发生什么** （详情）\r\n> ## 2. 如果 `flag` 未启用会发生什么？"])
  expect(assembleProtectedBatch(plan, new Map(), true)).toEqual([source])
  const short = parseSegmentResponse('[{"id":0,"text":"当"}]', plan, [0])
  expect(short.validation.rejected).toEqual({ short: 1 })
  parsed.values.delete(0)
  expect(assembleProtectedBatch(plan, parsed.values)).toBe(undefined)
  expect(assembleProtectedBatch(plan, parsed.values, true)).toEqual(["**What happens when `cache` is invalid** （详情）\r\n> ## 2. 如果 `flag` 未启用会发生什么？"])
})

test("inline question framing requires a complete condition in the same field and the right direction", () => {
  const plan = (source: string, target: "cn" | "jp" | "fr" = "cn", language: "auto" | "en" = "en") =>
    prepareProtectedBatch([{ protectedText: protectText(source), field: "prose" }], { source: language, target })
  const question = "What happens when `cache` is invalid?"
  for (const other of [plan(question, "jp"), plan(question, "fr"), plan(question, "cn", "auto")]) {
    expect(other?.segments.map(s => s.text)).toEqual(["What happens when", "is invalid?"])
  }
  for (const other of [
    "What happens when `cache` is invalid? Check the next job.",
    "What happens when `cache` is below `limit`?",
    "What happens when `cache` is not **available**?",
    "What happens when `cache` is set **to read-only**?",
    "What happens when `cache` is not",
    "What happens when `cache`\nis invalid",
    "What happens when `cache` | is invalid",
    "What happens when `cache`",
    "What happens when /tmp/cache is invalid",
  ]) expect(plan(other)?.segments[0]?.text).toBe("What happens when")
  const separate = prepareProtectedBatch(["What happens when `cache`", "is invalid"].map(text => ({
    protectedText: protectText(text), field: "prose",
  })), { source: "en", target: "cn" })
  expect(separate?.segments.map(s => s.text)).toEqual(["What happens when", "is invalid"])
})

test("the length guard still rejects loss of the subject before a protected name", () => {
  const plan = planFor("Here are all the records in the `archive`.")
  const parsed = parseSegmentResponse('[{"id":0,"text":"以下是"}]', plan)
  expect(parsed.validation.rejected).toEqual({ short: 1 })
  expect(assembleProtectedBatch(plan, parsed.values)).toBe(undefined)
})

test("a CJK enumeration comma can translate the final conjunction of an inline code list", () => {
  for (const target of ["cn", "jp"] as const) {
    for (const conjunction of ["and", ", and"]) {
      const source = `\`first\`, \`second\`${conjunction.startsWith(",") ? "" : " "}${conjunction} \`third\`.`
      const plan = prepareProtectedBatch([{ protectedText: protectText(source), field: "prose" }], { source: "en", target })
      if (!plan) throw new Error("Missing translation plan")
      const accepted = parseSegmentResponse('[{"id":0,"text":"、"}]', plan)
      expect(assembleProtectedBatch(plan, accepted.values)).toEqual([source.replace(conjunction, "、")])
      for (const invalid of ["", "。", "…", "、，"]) {
        expect(assembleProtectedBatch(plan, parseSegmentResponse(JSON.stringify([{ id: 0, text: invalid }]), plan).values)).toBe(undefined)
      }
    }
  }

  for (const [source, target] of [
    ["`first` and `second`", "cn"], ["`first`, `second` or `third`", "cn"],
    ["`first`, `second` and `third`", "fr"], ["`first`, `second`\nand `third`", "cn"],
    ["`first`, `second` and all of `third`", "cn"],
  ] as const) {
    const plan = prepareProtectedBatch([{ protectedText: protectText(source), field: "prose" }], { source: "en", target })
    if (!plan) throw new Error("Missing translation plan")
    expect(parseSegmentResponse('[{"id":0,"text":"、"}]', plan).validation.rejected).toEqual({ short: 1 })
  }
})

test("counts and timestamps in structured replies remain verbatim outside the request", () => {
  const source = "| Time | Count |\r\n| --- | --- |\r\n| 14:11:00 | 1,200.5 |\r\n| 14:13:00 | −7.25% |\r\n- **324 `worker` tasks failed.**\r\n- At 15:30 UTC, keep `limit`."
  const plan = planFor(source)
  expect(plan.segments.map(row => row.text)).toEqual(["Time", "Count", "tasks failed.", "At 15:30 UTC, keep"])
  const translations = ["时间", "数量", "项任务失败。", "在 15:30 UTC 保留"]
  const parsed = parseSegmentResponse(JSON.stringify(translations.map((text, id) => ({ id, text }))), plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual([source.replace("Time", "时间").replace("Count", "数量").replace("tasks failed.", "项任务失败。").replace("At 15:30 UTC, keep", "在 15:30 UTC 保留")])
})

test("authored HTML line breaks in Markdown remain local to the translation scaffold", () => {
  const source = "| Rule | Example |\n| --- | --- |\n| Check | `alpha`<br>`beta`<BR />Keep `gamma` |"
  const plan = planFor(source)
  expect(plan.segments.map(row => row.text)).toEqual(["Rule", "Example", "Check", "Keep"])
  const translations = ["规则", "示例", "检查", "保留"]
  const parsed = parseSegmentResponse(JSON.stringify(translations.map((text, id) => ({ id, text }))), plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual(["| 规则 | 示例 |\n| --- | --- |\n| 检查 | `alpha`<br>`beta`<BR />保留 `gamma` |"])
})

test("CJK inline article handling preserves headings, emphasis, table cells and meaningful words", () => {
  const source = "- **The `trace` type stays available.**\n> 1. The `reader` remains optional.\n| The `field` exists. | No `clock` needed. |\n**The** `literal`\nThe summary stays available."
  const fields = [{ protectedText: protectText(source), field: "prose" }]
  const sourceSpans = ["type stays available.", "remains optional.", "exists.", "No", "needed.", "The", "The summary stays available."]
  for (const target of ["cn", "jp"] as const) {
    const plan = prepareProtectedBatch(fields, { source: "en", target })
    if (!plan) throw new Error("Missing translation plan")
    expect(plan.segments.map(row => row.text)).toEqual(sourceSpans)
    const values = new Map(sourceSpans.map((text, id) => [id, text]))
    expect(assembleProtectedBatch(plan, values)).toEqual([source.replaceAll("The `", "`")])
  }
  for (const direction of [{ source: "en", target: "fr" }, { source: "auto", target: "cn" }] as const) {
    const plan = prepareProtectedBatch(fields, direction)
    expect(plan?.segments.filter(row => row.text === "The").length).toBe(4)
  }
})

test("prose validation rejects invented ellipses and allows a source ellipsis in another style", () => {
  const plan = planFor("Reason . . . then check `name`.")
  const parse = (text: string) => parseSegmentResponse(JSON.stringify([{ id: 0, text }]), plan)
  expect(assembleProtectedBatch(plan, parse("原因……然后检查").values)).toEqual(["原因……然后检查 `name`."])
  for (const second of ["...", "⋯", "．．．", "。。。", ". . ."]) {
    const result = parse(`原因……然后检查${second}`)
    expect(result.validation.rejected).toEqual({ ellipsis: 1 })
    expect(assembleProtectedBatch(plan, result.values)).toBe(undefined)
  }
})

test("Codex output repairs only invented ellipses beside protected identifiers", { options: { backend: "codex-cli", output_trigger: "auto", output_language: "cn", claude_language: "en" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const source = "- `sample_id` is in `archive` → keep it.\n- `record_id` starts with `test_`."
  let calls = 0
  on("process.run", (_, e) => {
    calls++
    const rows = JSON.parse(e.init?.stdin ?? "") as { id: number; text: string }[]
    const instructions = e.argv.find(argument => argument.startsWith("developer_instructions="))
    if (calls === 1) {
      expect(rows.map(row => row.text)).toEqual(["is in", "→ keep it.", "starts with"])
    } else {
      expect(rows.map(row => row.text)).toEqual(["is in", "starts with"])
      expect(instructions).toContain("remove added ellipses")
    }
    const texts = calls === 1 ? ["位于……中", "→ 保留。", "以...开头"] : ["位于", "", "前缀为"]
    return { value: { exitCode: 0, stdout: JSON.stringify(rows.map(({ id }) => ({ id, text: texts[id] }))), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: source, isFirstOfReply: true } })
  await clock.advance(300)
  expect(calls).toBe(2)
  expect(await ui.find({ type: "Markdown", text: "- `sample_id` 位于 `archive` → 保留。\n- `record_id` 前缀为 `test_`." })).toBeDefined()
  await ui.unmount()
})

test("Codex recovers two repeated edge ellipses in a 50-span output", { options: { backend: "codex-cli", output_trigger: "auto", output_language: "cn", claude_language: "en" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const leadingLines = Array.from({ length: 48 }, (_, index) => `- Check \`item_${index}\`.`)
  const source = [...leadingLines, "- `sample_record` record to `ready`.", "- `sample_result` comes from a local check."].join("\n")
  let calls = 0
  on("process.run", (_, e) => {
    calls++
    const input = e.init?.stdin ?? ""
    const rows = JSON.parse(input) as { id: number; text: string }[]
    expect(rows).toHaveLength(calls === 1 ? 50 : 2)
    if (calls === 2) {
      expect(rows.map(row => row.id)).toEqual([48, 49])
      const instructions = e.argv.find(argument => argument.startsWith("developer_instructions=")) ?? ""
      expect(instructions).toContain("Inline code will be restored immediately before these IDs: 48, 49.")
      expect(instructions).toContain("Inline code will be restored immediately after these IDs: 48.")
      expect(input + instructions).not.toContain("sample_record")
      expect(input + instructions).not.toContain("sample_result")
    }
    const translations = new Map([["record to", "记录设为……"], ["comes from a local check.", ". . . 来自本地检查。"]])
    const result = rows.map(row => ({ id: row.id, text: translations.get(row.text) ?? "检查" }))
    return { value: { exitCode: 0, stdout: JSON.stringify(result), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: source, isFirstOfReply: true } })
  await clock.advance(300)
  expect(calls).toBe(2)
  const translated = [...leadingLines.map(line => line.replace("Check", "检查")), "- `sample_record` 记录设为 `ready`.", "- `sample_result` 来自本地检查。"].join("\n")
  expect(await ui.find({ type: "Markdown", text: translated })).toBeDefined()
  await ui.unmount()
})

test("edge ellipsis recovery still requires a matching inline boundary and valid prose", () => {
  const cases = [
    ["Check all accounts in `archive`.", "检查……中所有账号", "ellipsis"],
    ["Check every archived record in `archive`.", "看……", "ellipsis"],
    ["Check `archive`.", "……", "ellipsis"],
    ["Check `archive`.", "……检查", "ellipsis"],
    ["Check. `archive`", "检查……", "ellipsis"],
    ["Check\n`archive`.", "检查……", "ellipsis"],
    ["Check | `archive`", "检查……", "ellipsis"],
    ["Check **`archive`**.", "检查……", "ellipsis"],
    ["Check ... then read `archive`.", "查看……然后读取……", "ellipsis"],
    ["Check `archive`.", "检查\u0000……", "control"],
    ["Check `archive`.", "**检查**……", "structure"],
    ["`archive` is available.", "……1. 可用", "ellipsis"],
  ] as const
  for (const [source, text, reason] of cases) {
    const plan = planFor(source)
    const parsed = parseSegmentResponse(JSON.stringify([{ id: 0, text }]), plan, [0], new Set([0]))
    expect(parsed.validation.rejected).toEqual({ [reason]: 1 })
    expect(assembleProtectedBatch(plan, parsed.values)).toBe(undefined)
  }
})

test("Codex display translation keeps a stranded article out of the requested prose", { options: { backend: "codex-cli", output_trigger: "auto", output_language: "cn", claude_language: "en" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const source = "Read `entry`. The `records` table stores IDs."
  let calls = 0
  on("process.run", (_, e) => {
    calls++
    const rows = JSON.parse(e.init?.stdin ?? "") as { id: number; text: string }[]
    expect(rows.map(row => row.text)).toEqual(["Read", "table stores IDs."])
    return { value: { exitCode: 0, stdout: '[{"id":0,"text":"读取"},{"id":1,"text":"表存储 ID。"}]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: source, isFirstOfReply: true } })
  await clock.advance(300)
  expect(calls).toBe(1)
  expect(await ui.find({ type: "Markdown", text: "读取 `entry`. `records` 表存储 ID。" })).toBeDefined()
  await ui.unmount()
})

test("an isolated article cannot turn a 163-span reply into a short translation failure", { options: { backend: "codex-cli", output_trigger: "auto", output_language: "cn", claude_language: "en" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const lines = Array.from({ length: 161 }, (_, index) => `- Inspect \`entry_${index}\`.`)
  const source = [...lines, "- **The `clock` remains optional.**"].join("\n")
  const requestSizes: number[] = []
  on("process.run", (_, e) => {
    const rows = JSON.parse(e.init?.stdin ?? "") as { id: number; text: string }[]
    requestSizes.push(rows.length)
    const translations = new Map([["Inspect", "检查"], ["The", "。"], ["remains optional.", "仍为可选项。"]])
    const stdout = JSON.stringify(rows.map(({ id, text }) => ({ id, text: translations.get(text) })))
    return { value: { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: source, isFirstOfReply: true } })
  await clock.advance(300)
  expect(requestSizes).toEqual([162])
  const translated = [...lines.map(line => line.replace("Inspect", "检查")), "- **`clock` 仍为可选项。**"].join("\n")
  expect(await ui.find({ type: "Markdown", text: translated })).toBeDefined()
  await ui.unmount()
})

test("93 of 94 validated spans are viewable without replacing the default original", { options: { backend: "codex-cli", output_trigger: "auto", output_language: "cn", claude_language: "en" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  on("ui.render", { component: "AbovePrompt" }, ($, e) => $.ui.resolve(e).Box({ children: [] }))
  let report = ""
  on("ui.copy", (_, e) => { report = e.text; return { value: { isCopied: true } } })
  on("ui.toast", () => ({ value: undefined }))
  const lines = Array.from({ length: 93 }, (_, index) => `- Inspect \`entry_${index}\`.`)
  const fragment = "Confirm that the worker validates the response and records each missing identifier before returning"
  const finalLine = `- ${fragment} \`sample_status\`.`
  const source = [...lines, finalLine].join("\n")
  const partial = [...lines.map(line => line.replace("Inspect", "检查")), finalLine].join("\n")
  const calls: number[] = []
  let fixed = false
  on("process.run", (_, e) => {
    const input = e.init?.stdin ?? ""
    const rows = input === fragment ? undefined : JSON.parse(input) as { id: number }[]
    calls.push(rows?.length ?? 1)
    const translate = (id: number) => id !== 93 ? "检查" : fixed ? "校验响应并记录每个缺失的编号后，返回" : "X"
    const stdout = rows ? JSON.stringify(rows.map(({ id }) => ({ id, text: translate(id) }))) : translate(93)
    return { value: { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const row = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: source, isFirstOfReply: true } })
  const band = await $.ui.mount({ plugin: "interaction-translator", surface: "terminal", component: "AbovePrompt", props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 6, bodyColumns: 100, scroll: { offset: 0, bodyRows: 6 }, view: {} } })
  await clock.advance(300)
  expect(calls).toEqual([94, 1, 1])
  expect(await row.find({ type: "Markdown", text: source })).toBeDefined()
  expect(await row.find({ type: "Markdown", text: partial })).toBe(undefined)
  await row.press({ key: "toggle-partial-output" })
  expect(await row.find({ type: "Markdown", text: partial })).toBeDefined()
  expect(await row.find({ type: "Text", text: /部分译文.*93\/94/ })).toBeDefined()
  await row.press({ key: "copy-output-error" })
  expect(JSON.parse(report).sourceText).toBe(source)
  expect(JSON.parse(report).segmentUnresolvedIds).toEqual([93])
  expect(JSON.parse(report).rejectedText).toBe("X")
  await band.press({ key: "copy-selected-error" })
  expect(JSON.parse(report).sourceText).toBe(source)
  expect(JSON.parse(report).rejectedText).toBe("X")
  await band.press({ key: "toggle-selected-partial" })
  expect(await row.find({ type: "Markdown", text: source })).toBeDefined()
  expect(calls).toEqual([94, 1, 1])

  fixed = true
  await row.press({ key: "retry-output-translation" })
  expect(await row.find({ type: "Button", key: "toggle-partial-output" })).toBe(undefined)
  await clock.advance(300)
  expect(calls).toEqual([94, 1, 1, 94])
  expect(await row.find({ type: "Markdown", text: partial.replace(fragment, "校验响应并记录每个缺失的编号后，返回") })).toBeDefined()
  await band.unmount()
  await row.unmount()
})

test("numbered bold headings, nested lists, escaped pipes and tabs stay local", () => {
  const source = "**1. Configure accounts.**\n    - Read `config`.\n| A \\| B | C |\n\tNext."
  const plan = planFor(source)
  const translations: Record<string, string> = { "Configure accounts.": "配置账号。", Read: "读取", A: "甲", B: "乙", C: "丙", "Next.": "下一步。" }
  const parsed = parseSegmentResponse(JSON.stringify(plan.segments.map(segment => ({ id: segment.id, text: translations[segment.text] }))), plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual(["**1. 配置账号。**\n    - 读取 `config`.\n| 甲 \\| 乙 | 丙 |\n\t下一步。"])
})

test("numbered Markdown headings and quoted lists keep all consecutive prefixes local", () => {
  const source = "## 1. Setup\n## 2. Request\n## 3. Validation\n## 4. Rotation\n## 5. Limits\n> > ### 12) Notes\n> - Use version 1.2."
  const plan = planFor(source)
  const rows = JSON.parse(segmentRequest(plan)) as { id: number; text: string }[]
  expect(rows.map(row => row.text)).toEqual(["Setup", "Request", "Validation", "Rotation", "Limits", "Notes", "Use version 1.2."])
  const translations = ["设置", "请求", "校验", "轮换", "限制", "说明", "使用 1.2 版。"]
  const parsed = parseSegmentResponse(JSON.stringify(rows.map(({ id }) => ({ id, text: translations[id] }))), plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual(["## 1. 设置\n## 2. 请求\n## 3. 校验\n## 4. 轮换\n## 5. 限制\n> > ### 12) 说明\n> - 使用 1.2 版。"])
})

test("compact CJK numbering stays local without consuming decimals or dotted versions", () => {
  const source = "> ## 1.检查链接。\r\n2)設定を確認する。\r\n1.2秒后继续。\r\n1.2.3版本可用。"
  const fields = [{ protectedText: protectText(source), field: "prose" }]
  const plan = prepareProtectedBatch(fields, { source: "auto", target: "en" })
  if (!plan) throw new Error("Missing translation plan")
  expect(protectedTextFormat(protectText("1.检查链接。"))).toBe("segments")
  expect(protectedTextFormat(protectText("1.2秒后继续。"))).toBe("text")
  expect(plan.segments.map(row => row.text)).toEqual(["检查链接。", "設定を確認する。", "1.2秒后继续。", "1.2.3版本可用。"])
  const translations = ["Check the links.", "Check the settings.", "Continue after 1.2 seconds.", "Version 1.2.3 is available."]
  const rows = translations.map((text, id) => ({ id, text }))
  const parsed = parseSegmentResponse(JSON.stringify(rows), plan)
  const translated = "> ## 1. Check the links.\r\n2) Check the settings.\r\nContinue after 1.2 seconds.\r\nVersion 1.2.3 is available."
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual([translated])
  const partial = parseSegmentResponse(JSON.stringify(rows.slice(1)), plan)
  expect(assembleProtectedBatch(plan, partial.values, true)).toEqual([translated.replace("1. Check the links.", "1.检查链接。")])

  for (const text of ["1. Added number.", "1.新增编号"]) {
    const injected = parseSegmentResponse(JSON.stringify([{ id: 0, text }]), plan, [0])
    expect(injected.validation.rejected).toEqual({ structure: 1 })
  }
})

test("enumeration comma markers support compact Latin identifiers, CJK prose and original fallback", () => {
  const source = "\u00a0> ## 10、检查链接。\r\n11、API 参数是什么？\r\n12、\u3000检查设置。"
  const fields = [{ protectedText: protectText(source), field: "prose" }]
  expect(protectedTextFormat(protectText("1、API 参数是什么？"))).toBe("segments")
  for (const target of ["en", "fr", "jp"] as const) {
    const plan = prepareProtectedBatch(fields, { source: "cn", target })
    if (!plan) throw new Error("Missing translation plan")
    expect(plan.segments.map(row => row.text)).toEqual(["检查链接。", "API 参数是什么？", "检查设置。"])
    const space = target === "jp" ? "" : " "
    const values = new Map([[0, "Links"], [1, "Parameters"], [2, "Settings"]])
    expect(assembleProtectedBatch(plan, values)).toEqual([`\u00a0> ## 10、${space}Links\r\n11、${space}Parameters\r\n12、\u3000Settings`])
    values.delete(1)
    expect(assembleProtectedBatch(plan, values, true)).toEqual([`\u00a0> ## 10、${space}Links\r\n11、API 参数是什么？\r\n12、\u3000Settings`])
  }
})

test("enumeration comma validation rejects invented numbering and permits ordinary numeric series", () => {
  const plan = planFor("请检查链接。")
  for (const text of ["1、Check links.", "1、检查链接。", "  1、 Check links.", "1. Check links."]) {
    const parsed = parseSegmentResponse(JSON.stringify([{ id: 0, text }]), plan)
    expect(parsed.validation.rejected).toEqual({ structure: 1 })
  }
  const series = ["1、2、3 分别是什么？", "请选择 1、2 或 3。", "1.2.3版本可用。"]
  expect(planFor(series.join("\n")).segments.map(row => row.text)).toEqual(series)
})

test("Unicode space separators stay with stacked prefixes and cannot hide injected numbering", () => {
  for (const space of ["\u00a0", "\u202f", "\u3000"]) {
    const heading = `${space}>${space}##${space}1.`
    const listItem = `${space}2)${space}`
    const source = `${heading}检查链接。\r\n${listItem}检查设置。\r\n${space}1.2秒后继续。`
    const plan = prepareProtectedBatch([{ protectedText: protectText(source), field: "prose" }], { source: "cn", target: "en" })
    if (!plan) throw new Error("Missing translation plan")
    expect(protectedTextFormat(protectText(`${space}1.检查链接。`))).toBe("segments")
    expect(plan.segments.map(row => row.text)).toEqual(["检查链接。", "检查设置。", "1.2秒后继续。"])
    const rows = ["Check the links.", "Check the settings.", "Continue after 1.2 seconds."].map((text, id) => ({ id, text }))
    const parsed = parseSegmentResponse(JSON.stringify(rows), plan)
    expect(assembleProtectedBatch(plan, parsed.values)).toEqual([`${heading} Check the links.\r\n${listItem}Check the settings.\r\n${space}Continue after 1.2 seconds.`])
    const injected = parseSegmentResponse(JSON.stringify([{ id: 0, text: `1.${space}Added number.` }]), plan, [0])
    expect(injected.validation.rejected).toEqual({ structure: 1 })
  }
})

for (const backend of ["api", "codex-cli"]) {
  test(`${backend} retains the complete original when a backend returns mostly empty gaps`, { options: { backend, output_trigger: "auto" } }, async ($, on) => {
    const clock = mock.clock(on)
    on("config.list", () => ({ value: [] }))
    on("env.get", () => ({ value: "test-token" }))
    let calls = 0
    let last = ""
    const corrupt = (input: string) => {
      calls++
      const rows = JSON.parse(input) as { id: number }[]
      last = JSON.stringify(rows.map(row => ({ id: row.id, text: row.id === 0 ? "工作主要集中在管理服务。" : "" })))
      return last
    }
    on("http.fetch", (_, e) => ({ value: { ok: true, status: 200, headers: {}, text: JSON.stringify({ choices: [{ message: { content: corrupt(JSON.parse(String(e.init?.body)).messages[1].content) } }] }) } }))
    on("process.run", (_, e) => ({ value: { exitCode: 0, stdout: corrupt(e.init?.stdin ?? ""), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }))
    on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
    on("ui.render", { component: "AbovePrompt" }, ($, e) => $.ui.resolve(e).Box({ children: [] }))
    let report = ""
    on("ui.copy", (_, e) => { report = e.text; return { value: { isCopied: true } } })
    on("ui.toast", () => ({ value: undefined }))
    const row = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: outline, isFirstOfReply: true } })
    const band = await $.ui.mount({ plugin: "interaction-translator", surface: "terminal", component: "AbovePrompt", props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 6, bodyColumns: 100, scroll: { offset: 0, bodyRows: 6 }, view: {} } })
    await clock.advance(300)
    expect(calls).toBe(2)
    expect(await row.find({ type: "Markdown", text: outline })).toBeDefined()
    expect(await row.find({ type: "Text", text: /TR_SEGMENT_INVALID/ })).toBeDefined()
    expect(await row.find({ type: "Button", key: "toggle-partial-output" })).toBe(undefined)
    expect(report).toBe("")
    await band.press({ key: "copy-translation-error" })
    expect(JSON.parse(report).sourceText).toBe(outline)
    expect(JSON.parse(report).rejectedText).toBe(last)
    await row.redraw({ text: outline, isFirstOfReply: true })
    await clock.advance(300)
    expect(calls).toBe(2)
    await band.unmount()
    await row.unmount()
  })
}
