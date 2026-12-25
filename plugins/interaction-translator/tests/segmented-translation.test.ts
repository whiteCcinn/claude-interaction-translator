import { expect, test } from "claude-code/testing"
import type { EngineInterface, PluginOptions } from "claude-code"
import { protectText } from "../hooks/protected-text"
import { prepareProtectedBatch, assembleProtectedBatch, parseSegmentResponse, segmentRequest, MAX_TEXT_SEGMENTS } from "../hooks/protected-segments"
import { translateProtectedText } from "../hooks/segmented-translation"
import { createTranslationDiagnostic } from "../hooks/translation-diagnostics"
import { translationPrompt } from "../hooks/languages"

function engine(run: EngineInterface["process"]["run"], now: () => Promise<number> = async () => 0): EngineInterface {
  return { plugin: { name: "interaction-translator", root: "/tmp/scaffold-fixture" }, config: { list: async () => [] }, clock: { now }, process: { run } } as unknown as EngineInterface
}
const cli: PluginOptions = { backend: "codex-cli", codex_timeout_seconds: 120 }

test("punctuation and emoji between five protected values do not require model records", async () => {
  const source = "Read (`first`), `second` / `third` → `fourth` 😺 `fifth`."
  let calls = 0
  const $ = engine(async (_, init) => {
    calls++
    const rows = JSON.parse(init?.stdin ?? "") as { id: number; text: string }[]
    return { exitCode: 0, stdout: JSON.stringify(rows.map(({ id, text }) => ({ id, text: text === "Read (" ? "读取 (" : "" }))), stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
  })
  const result = await translateProtectedText($, cli, {}, "Translate into Chinese.", protectText(source), 8192, new AbortController().signal)
  expect(result).toEqual({ text: source.replace("Read", "读取") })
  expect(calls).toBe(1)
})

test("surrounding whitespace is trimmed without allowing internal structure or controls", () => {
  const plan = prepareProtectedBatch([{ protectedText: protectText("Open `/tmp/file`"), field: "response" }])
  if (!plan) throw new Error("Missing plan")
  const parse = (text: string) => parseSegmentResponse(JSON.stringify([{ id: 0, text }]), plan)
  expect(assembleProtectedBatch(plan, parse("\r\n\t打开 \n").values)).toEqual(["打开 `/tmp/file`"])
  for (const invalid of ["先打\n开", "先打\t开", "\u000c打开", "打开\u2028文件", "打开 | 文件"]) {
    expect(assembleProtectedBatch(plan, parse(invalid).values)).toBe(undefined)
  }
})

test("repair gives specific feedback and copies counts without exposing rejected text", async () => {
  let calls = 0
  const $ = engine(async (argv, init) => {
    const rows = JSON.parse(init?.stdin ?? "") as { id: number; text: string }[]
    calls++
    if (calls === 2) {
      expect(rows).toEqual([
        { id: 0, field: "prose", text: "Open the document" },
        { id: 1, field: "prose", text: "and review the notes." },
      ])
      const instructions = argv.find(value => value.startsWith("developer_instructions="))
      expect(instructions).toContain("ID 0: return plain text")
      expect(instructions).toContain("ID 1: return a nonempty translation")
      expect(instructions?.includes("private output")).toBe(false)
    }
    const stdout = JSON.stringify([{ id: 0, text: "**private output**" }, { id: 1, text: " " }, { id: 4, text: "unknown" }])
    return { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
  })
  const result = await translateProtectedText($, cli, {}, "Translate into Chinese.", protectText("Open the document `/tmp/private.txt` and review the notes."), 8192, new AbortController().signal)
  expect(calls).toBe(2)
  if (!("failure" in result) || result.failure?.kind !== "segments") throw new Error("Expected segment rejection")
  const report = createTranslationDiagnostic(cli, "output", result.failure)
  expect(report.segmentRejected).toEqual({ empty: 1, structure: 1, unknownId: 1 })
  expect(JSON.stringify(report).includes("private")).toBe(false)
})

test("34 protected values survive without the model returning a single marker", () => {
  const source = Array.from({ length: 34 }, (_, i) => `Read \`/private/${i}.go\`.`).join("\n")
  const protectedText = protectText(source)
  const plan = prepareProtectedBatch([{ protectedText, field: "response" }])
  if (!plan) throw new Error("Missing plan")
  const rows = JSON.parse(segmentRequest(plan)) as { id: number; text: string }[]
  const response = JSON.stringify(rows.map(row => ({ id: row.id, text: row.text.replaceAll("Read", "查看") })))
  const parsed = parseSegmentResponse(response, plan)
  const result = assembleProtectedBatch(plan, parsed.values)
  expect(result?.length).toBe(1)
  expect(result?.[0]).toBe(source.replaceAll("Read", "查看"))
  for (const value of protectedText.values) expect(result?.[0]?.split(value).length).toBe(2)
  expect(response.includes("GLM_KEEP")).toBe(false)
  expect(response.includes("private")).toBe(false)
})

test("reordered IDs keep every translated phrase on its own side of fixed code", () => {
  const plan = prepareProtectedBatch([{ protectedText: protectText("请保留 `/tmp/demo.txt` 并检查内容。"), field: "instructions" }])
  if (!plan) throw new Error("Missing plan")
  const parsed = parseSegmentResponse('[{"id":1,"text":"内容も確認してください。"},{"id":0,"text":"保持してください："}]', plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual(["保持してください： `/tmp/demo.txt` 内容も確認してください。"])
})

test("conflicting duplicates, unknown IDs and copied context are not blindly accepted", () => {
  const plan = prepareProtectedBatch([{ protectedText: protectText("Read `/tmp/a` in full."), field: "response" }])
  if (!plan) throw new Error("Missing plan")
  const parsed = parseSegmentResponse('[{"id":0,"text":"A"},{"id":0,"text":"B"},{"id":1,"text":"__GLM_KEEP_0__"},{"id":99,"text":"extra"}]', plan)
  expect(parsed.values.size).toBe(0)
  expect(parsed.validation.duplicate).toBe(1)
  expect(assembleProtectedBatch(plan, parsed.values)).toBe(undefined)
})

test("the structured request excludes full-answer context and protected code, links or paths", () => {
  const plan = prepareProtectedBatch([{ protectedText: protectText("Read `/private/a` and https://private.example/x.\n```sh\necho secret\n```"), field: "response" }])
  if (!plan) throw new Error("Missing plan")
  const payload = segmentRequest(plan)
  expect(payload.includes("private")).toBe(false)
  expect(payload.includes("secret")).toBe(false)
  expect(payload.includes("context")).toBe(false)
  expect(payload.includes("GLM_KEEP")).toBe(false)
})

test("only a missing gap is repaired and already accepted prose is retained", async () => {
  let calls = 0
  const $ = engine(async (_, init) => {
    const rows = JSON.parse(init?.stdin ?? "") as { id: number; text: string }[]
    calls++
    if (calls === 1) {
      expect(rows.length).toBe(2)
      return { exitCode: 0, stdout: '[{"id":0,"text":"读取"}]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
    }
    expect(rows.map(r => r.id)).toEqual([1])
    expect(rows).toEqual([{ id: 1, field: "prose", text: "and" }])
    return { exitCode: 0, stdout: '[{"id":1,"text":"和"}]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
  })
  const result = await translateProtectedText($, cli, {}, "Translate into Chinese.", protectText("Read `/tmp/a` and `/tmp/b`."), 8192, new AbortController().signal)
  expect(result).toEqual({ text: "读取 `/tmp/a` 和 `/tmp/b`." })
  expect(calls).toBe(2)
})

test("a fullwidth comma between two Codex repair records preserves the other 23 accepted spans", async () => {
  const lines = Array.from({ length: 25 }, (_, id) => `- Check \`entry_${id}\`.`)
  lines[7] = "Original size, same as `initial_size`"
  lines[11] = "Current size, same as `current_size`"
  const calls: number[][] = []
  const $ = engine(async (_, init) => {
    const rows = JSON.parse(init?.stdin ?? "") as { id: number }[]
    calls.push(rows.map(row => row.id))
    const stdout = calls.length === 1
      ? JSON.stringify(rows.filter(row => row.id !== 7 && row.id !== 11).map(({ id }) => ({ id, text: "检查" })))
      : '[{"id":11,"text":"当前大小，与"}，{"id":7,"text":"原始大小，与"}]'
    return { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
  })
  const source = lines.join("\n")
  const result = await translateProtectedText($, cli, {}, "Translate", protectText(source), 8192, new AbortController().signal)
  expect(calls[0]).toHaveLength(25)
  expect(calls.slice(1)).toEqual([[7, 11]])
  expect(result).toEqual({ text: source.replaceAll("Check", "检查").replace("Original size, same as", "原始大小，与").replace("Current size, same as", "当前大小，与") })
})

test("fullwidth JSON separator recovery leaves quoted punctuation and escapes intact", () => {
  const plan = prepareProtectedBatch([{ protectedText: protectText("First\nSecond"), field: "response" }])
  if (!plan) throw new Error("Missing plan")
  const texts = ['保留 "引号"，以及 }，{ 和末尾的\\', '路径 \\"，字段，内容']
  const rows = texts.map((text, id) => JSON.stringify({ id, text }))
  const array = "[" + rows.join(" ，\n") + "]"
  const wrapped = '{"segments":' + array.replaceAll(',"text"', '，"text"') + '}'
  for (const raw of [array, "```json\n" + wrapped + "\n```", "[" + rows.join(",") + "]"]) {
    const parsed = parseSegmentResponse(raw, plan)
    expect(parsed.validation.unexpected).toBe(0)
    expect(assembleProtectedBatch(plan, parsed.values)).toEqual([texts.join("\n")])
  }
})

test("fullwidth commas do not bypass JSON, envelope, ID, conflict or text checks", () => {
  const plan = prepareProtectedBatch([{ protectedText: protectText("First\nSecond"), field: "response" }])
  if (!plan) throw new Error("Missing plan")
  const array = '[{"id":0,"text":"第一"}，{"id":1,"text":"第二"}]'
  for (const raw of [array.slice(0, -1), "Result: " + array, array.replace("}]", "}，]"), '{"segments":' + array + ',"extra":true}']) {
    const parsed = parseSegmentResponse(raw, plan)
    expect(parsed.validation.rejected).toEqual({ responseShape: 1 })
    expect(parsed.values.size).toBe(0)
  }
  const invalid = parseSegmentResponse('[{"id":0,"text":"甲"}，{"id":0,"text":"乙"}，{"id":1,"text":"**丙**"}，{"id":9,"text":"丁"}]', plan)
  expect(invalid.validation.duplicate).toBe(1)
  expect(invalid.validation.rejected).toEqual({ structure: 1, unknownId: 1 })
  expect(invalid.values.size).toBe(0)
})

test("a malformed Codex response switches its sole repair to a schema and preserves 43 spans", async () => {
  const source = Array.from({ length: 43 }, (_, index) => `- Check \`/tmp/fixture-${index}\`.`).join("\n")
  let calls = 0
  let now = 0
  const $ = engine(async (argv, init) => {
    calls++
    const rows = JSON.parse(init?.stdin ?? "") as { id: number; field: string; text: string }[]
    expect(rows).toHaveLength(43)
    expect(rows.every(row => row.text === "Check")).toBe(true)
    if (calls === 1) {
      expect(argv).not.toContain("--output-schema")
      now = 30_000
      return { exitCode: 0, stdout: "Here is the translated text.", stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
    }
    expect(argv).toContain("--output-schema")
    expect(argv).toContain("/tmp/scaffold-fixture/hooks/translation-segments.schema.json")
    expect(argv.find(argument => argument.startsWith("developer_instructions="))).toContain("JSON object with a single")
    expect(init?.timeoutMs).toBe(90_000)
    return { exitCode: 0, stdout: JSON.stringify({ segments: rows.map(({ id }) => ({ id, text: "检查" })) }), stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
  }, async () => now)
  const result = await translateProtectedText($, cli, {}, "Translate into Chinese.", protectText(source), 8192, new AbortController().signal)
  expect(result).toEqual({ text: source.replaceAll("Check", "检查") })
  expect(calls).toBe(2)
})

test("Codex makes one focused repair for two short fragments in a 90-span schema response", async () => {
  const readiness = ". Don't mark the worker ready, or don't start it, until the ABC"
  const logging = "use a fixed message without a stack trace in"
  const lines = Array.from({ length: 85 }, (_, index) => `- Inspect \`entry_${index}\`.`)
  const source = [...lines.slice(0, 70), `- Record each result in \`scratch_counter\`${readiness}/DEF checks pass.`,
    ...lines.slice(70, 75), `- ${logging} \`emit_result\` and record it once.`, ...lines.slice(75)].join("\n")
  const short = new Map([[71, "。在 ABC"], [78, "在"]])
  const readinessTranslation = "。标记工作进程就绪或启动它的前提是 ABC"
  const loggingTranslation = "使用不带堆栈跟踪的固定消息，位置在"
  const repaired = new Map([[71, readinessTranslation], [78, loggingTranslation]])
  const accepted = new Map([[70, "分别记录每项结果，位置为"], [72, "检查通过。"], [79, "，并记录一次。"]])
  for (const final of [repaired, short]) {
    let now = 0
    const sizes: number[] = []
    const $ = engine(async (argv, init) => {
      const input = init?.stdin ?? ""
      const rows = JSON.parse(input) as { id: number; field: string; text: string }[]
      sizes.push(rows.length)
      if (sizes.length === 1) {
        now = 39_000
        return { exitCode: 0, stdout: "Unreadable batch.", stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
      }
      expect(argv).toContain("/tmp/scaffold-fixture/hooks/translation-segments.schema.json")
      const instructions = argv.find(value => value.startsWith("developer_instructions=")) ?? ""
      if (sizes.length === 2) now = 74_808
      else {
        expect(init?.timeoutMs).toBe(225_192)
        expect(rows).toEqual([{ id: 71, field: "prose", text: readiness }, { id: 78, field: "prose", text: logging }])
        expect(instructions).toContain("ID 71: 6, ID 78: 5")
        expect(instructions).toContain("negations, alternatives, qualifiers, and conditions")
        expect(instructions + input).not.toContain("scratch_counter")
        expect(instructions + input).not.toContain("/DEF")
        expect(instructions + input).not.toContain("emit_result")
        expect(instructions + input).not.toContain("分别记录每项结果")
      }
      const candidates = sizes.length === 2 ? short : final
      const stdout = JSON.stringify({ segments: rows.map(({ id }) => ({ id, text: candidates.get(id) ?? accepted.get(id) ?? "检查" })) })
      return { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
    }, async () => now)
    const result = await translateProtectedText($, { ...cli, codex_timeout_seconds: 300 }, {}, "Translate into Chinese.",
      protectText(source), 8192, new AbortController().signal, { source: "en", target: "cn" })
    expect(sizes).toEqual([90, 90, 2])
    if (final === repaired) {
      expect(result).toEqual({ text: source.replaceAll("Inspect", "检查")
        .replace("Record each result in", "分别记录每项结果，位置为").replace(readiness, readinessTranslation)
        .replace("checks pass.", "检查通过。").replace(logging, loggingTranslation).replace("and record it once.", "，并记录一次。") })
    } else {
      if (!("failure" in result) || result.failure?.kind !== "segments") throw new Error("Expected segment rejection")
      expect(result.failure.validation).toMatchObject({ expected: 90, observed: 88, missing: 2, unresolvedIds: [71, 78], rejected: { short: 2 } })
    }
  }
})

test("Codex skips focused short repair when another remaining fragment is missing", async () => {
  let calls = 0
  const $ = engine(async () => {
    calls++
    return { exitCode: 0, stdout: '[{"id":0,"text":"在"}]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
  })
  const result = await translateProtectedText($, cli, {}, "Translate into Chinese.",
    protectText("Use a fixed message without a stack trace in `emit_result` and record it once."), 8192, new AbortController().signal)
  expect(calls).toBe(2)
  if (!("failure" in result) || result.failure?.kind !== "segments") throw new Error("Expected segment rejection")
  expect(result.failure.validation).toMatchObject({ missing: 2, unresolvedIds: [0, 1], rejected: { short: 1 } })
})

test("Codex recovers four persistent interior ellipses in a 62-span output", async () => {
  const lines = Array.from({ length: 57 }, (_, index) => `- Check \`item_${index}\`.`)
  const source = [...lines, "- Wait ... then check `summary`.",
    "- `field` is missing, it returns `ERR_NOT_FOUND`.",
    "- `group` starts with `tenant_`.",
    "- `event` belongs to `archive`.",
    "- Return an error from `readItem`.",
  ].join("\n")
  const rejected = new Map([[58, "若缺少……，则返回"], [59, "以 . . . 开头"],
    [60, "归入⋯这个目录"], [61, "从。。。返回错误"]])
  const repaired = new Map([[58, "缺失时返回"], [59, "前缀为"],
    [60, "归入"], [61, "返回错误，来源为"]])
  let now = 0
  const sizes: number[] = []
  const $ = engine(async (argv, init) => {
    const input = init?.stdin ?? ""
    const rows = JSON.parse(input) as { id: number }[]
    sizes.push(rows.length)
    if (sizes.length > 1) expect(rows.map(row => row.id)).toEqual([58, 59, 60, 61])
    if (sizes.length === 3) {
      expect(argv).toContain("/tmp/scaffold-fixture/hooks/translation-segments-no-ellipsis.schema.json")
      expect(init?.timeoutMs).toBe(86_000)
      const instructions = argv.find(argument => argument.startsWith("developer_instructions=")) ?? ""
      expect(instructions).toContain("Inline code will be restored immediately after these IDs:")
      expect(instructions + input).not.toContain("ERR_NOT_FOUND")
      return { exitCode: 0, stdout: JSON.stringify({ segments: rows.map(({ id }) => ({ id, text: repaired.get(id) })) }), stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
    }
    now = sizes.length === 1 ? 26_000 : 34_000
    const stdout = JSON.stringify(rows.map(({ id }) => ({ id, text: rejected.get(id) ?? (id === 57 ? "等一等……然后检查" : "检查") })))
    return { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
  }, async () => now)
  const result = await translateProtectedText($, cli, {}, "Translate into Chinese.", protectText(source), 8192, new AbortController().signal, { source: "en", target: "cn" })
  expect(sizes).toEqual([62, 4, 4])
  expect(result).toEqual({ text: [...lines.map(line => line.replace("Check", "检查")), "- 等一等……然后检查 `summary`.",
    "- `field` 缺失时返回 `ERR_NOT_FOUND`.",
    "- `group` 前缀为 `tenant_`.",
    "- `event` 归入 `archive`.",
    "- 返回错误，来源为 `readItem`.",
  ].join("\n") })
})

test("Codex does not constrain a repair record whose source uses ellipses", async () => {
  let calls = 0
  const $ = engine(async () => {
    calls++
    return { exitCode: 0, stdout: '[{"id":0,"text":"确认……然后……打开"}]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
  })
  const result = await translateProtectedText($, cli, {}, "Translate into Chinese.", protectText("Wait ... then open `summary`."), 8192, new AbortController().signal)
  expect(calls).toBe(2)
  expect("drop" in result && result.drop).toContain("TR_SEGMENT_INVALID")
})

test("Codex retries a lone short span as plain text and validates it under the shared deadline", async () => {
  const lines = Array.from({ length: 162 }, (_, index) => `- Inspect \`entry_${index}\`.`)
  const fragment = "The worker validates the result and records missing IDs before returning"
  const source = [...lines, `- ${fragment} \`sample_status\`.`].join("\n")
  const valid = "工作进程校验结果并记录缺失的编号，然后返回"
  for (const finalText of [valid, "检查"]) {
    const calls: number[] = []
    let now = 0
    const $ = engine(async (argv, init) => {
      const input = init?.stdin ?? ""
      if (calls.length === 2) {
        calls.push(1)
        expect(input).toBe(fragment)
        expect(init?.timeoutMs).toBe(52_000)
        expect(argv).not.toContain("--output-schema")
        const instructions = argv.find(argument => argument.startsWith("developer_instructions=")) ?? ""
        expect(instructions).toContain("return only the complete translated fragment as plain text")
        expect(instructions).toContain("minimum number of letters or digits is 8")
        expect(instructions + input).not.toContain("sample_status")
        return { exitCode: 0, stdout: finalText, stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
      }
      const rows = JSON.parse(input) as { id: number }[]
      calls.push(rows.length)
      if (calls.length === 2) expect(rows.map(row => row.id)).toEqual([162])
      now = calls.length === 1 ? 60_000 : 68_000
      const stdout = JSON.stringify(rows.map(({ id }) => ({ id, text: "检查" })))
      return { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
    }, async () => now)
    const result = await translateProtectedText($, cli, {}, "Translate into Chinese.", protectText(source), 8192, new AbortController().signal, { source: "en", target: "cn" })
    expect(calls).toEqual([163, 1, 1])
    if (finalText === valid) expect(result).toEqual({ text: [...lines.map(line => line.replace("Inspect", "检查")), `- ${valid} \`sample_status\`.`].join("\n") })
    else {
      expect("drop" in result && result.drop).toContain("TR_SEGMENT_INVALID")
      expect("failure" in result && result.failure?.kind === "segments" && result.failure.validation.rejected).toEqual({ short: 1 })
    }
  }
})

test("Codex uses one constrained repair when a plain-text retry adds an interior ellipsis", async () => {
  const lines = Array.from({ length: 27 }, (_, index) => `- Inspect \`entry_${index}\`.`)
  const fragment = "returns true only for"
  const left = "matchesKind(kind)"
  const right = "chosen_kind"
  const rejected = "仅在……时返回 true"
  const valid = "只对以下值返回 true："
  const source = [...lines.slice(0, 4), `- \`${left}\` ${fragment} \`${right}\`.`, ...lines.slice(4)].join("\n")

  for (const finalText of [valid, rejected]) {
    const sizes: number[] = []
    let now = 0
    const $ = engine(async (argv, init) => {
      const input = init?.stdin ?? ""
      const instructions = argv.find(argument => argument.startsWith("developer_instructions=")) ?? ""
      expect(input + instructions).not.toContain(left)
      expect(input + instructions).not.toContain(right)
      let stdout: string
      if (input === fragment) {
        sizes.push(1)
        expect(sizes.length).toBe(3)
        expect(argv).not.toContain("--output-schema")
        expect(instructions).toContain("ellipses absent from the source")
        stdout = rejected
      } else {
        const rows = JSON.parse(input) as { id: number; text: string }[]
        sizes.push(rows.length)
        expect(rows.find(row => row.id === 4)?.text).toBe(fragment)
        if (sizes.length > 1) expect(rows).toEqual([{ id: 4, field: "prose", text: fragment }])
        if (sizes.length === 4) {
          expect(argv).toContain("/tmp/scaffold-fixture/hooks/translation-segments-no-ellipsis.schema.json")
          expect(init?.timeoutMs).toBe(93_000)
          expect(instructions).toContain("Inline code will be restored immediately before these IDs: 4.")
          expect(instructions).toContain("Inline code will be restored immediately after these IDs: 4.")
          stdout = JSON.stringify({ segments: [{ id: 4, text: finalText }] })
        } else {
          stdout = JSON.stringify(rows.map(({ id }) => ({ id, text: id === 4 ? "仅在" : "检查" })))
        }
      }
      if (sizes.length >= 3) expect(instructions).toContain("只对以下类型发出警告：")
      now = [0, 19_000, 24_000, 27_000, 30_000][sizes.length] ?? now
      return { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
    }, async () => now)
    const result = await translateProtectedText($, cli, {}, "Translate into Chinese.", protectText(source), 8192, new AbortController().signal, { source: "en", target: "cn" })
    expect(sizes).toEqual([28, 1, 1, 1])
    if (finalText === valid) {
      expect(result).toEqual({ text: source.replaceAll("Inspect", "检查").replace(fragment, valid) })
    } else {
      if (!("failure" in result) || result.failure?.kind !== "segments") throw new Error("Expected segment rejection")
      expect(result.failure.validation).toMatchObject({ expected: 28, observed: 27, missing: 1, unresolvedIds: [4], rejected: { ellipsis: 1 } })
    }
  }
})

test("Codex skips constrained repair after a plain-text retry of a source with an authored ellipsis", async () => {
  const fragment = "waits ... then returns true only for"
  const source = `\`matchesKind(kind)\` ${fragment} \`chosen_kind\`.`
  let calls = 0
  const $ = engine(async (argv, init) => {
    calls++
    expect(argv).not.toContain("--output-schema")
    if (calls === 3) expect(init?.stdin).toBe(fragment)
    const stdout = calls === 3 ? "等待……仅在……时返回 true" : '[{"id":0,"text":"等待"}]'
    return { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
  })
  const result = await translateProtectedText($, cli, {}, "Translate into Chinese.", protectText(source), 8192, new AbortController().signal, { source: "en", target: "cn" })
  expect(calls).toBe(3)
  if (!("failure" in result) || result.failure?.kind !== "segments") throw new Error("Expected segment rejection")
  expect(result.failure.validation.rejected).toEqual({ ellipsis: 1 })
})

test("a question around private inline code needs only its predicate in the first Codex request", async () => {
  const lines = Array.from({ length: 29 }, (_, index) => `- Inspect \`entry_${index}\`.`)
  lines.splice(6, 0, "**What happens when `private_flag` is invalid**")
  const source = lines.join("\n")
  const calls: string[][] = []
  const $ = engine(async (_, init) => {
    const rows = JSON.parse(init?.stdin ?? "") as { id: number; text: string }[]
    calls.push(rows.map(r => r.text))
    const stdout = JSON.stringify(rows.map(({ id, text }) => ({
      id, text: text === "What happens when" ? "当" : text === "is invalid" ? "无效" : "检查",
    })))
    return { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
  })
  const result = await translateProtectedText($, cli, {}, "Translate", protectText(source), 8192, new AbortController().signal, { source: "en", target: "cn" })
  expect(calls.length).toBe(1)
  expect(calls[0]?.filter(text => text !== "Inspect")).toEqual(["is invalid"])
  expect(result).toEqual({ text: source.replaceAll("Inspect", "检查").replace("What happens when", "当").replace("is invalid", "无效时会发生什么") })
})

test("short predicate repair keeps the meaning between two fixed inline values", async () => {
  const before = Array.from({ length: 18 }, (_, index) => `- Inspect \`fixture_${index}\`.`)
  const after = Array.from({ length: 7 }, (_, index) => `- Inspect \`result_${index}\`.`)
  const fragment = ", is flaky on"
  const source = [...before, `\`fixture_test\`${fragment} \`fixture_branch\` too: it failed there once.`, ...after].join("\n")
  const calls: number[] = []
  const $ = engine(async (argv, init) => {
    const input = init?.stdin ?? ""
    const instructions = argv.find(argument => argument.startsWith("developer_instructions=")) ?? ""
    expect(instructions + input).not.toContain("fixture_test")
    expect(instructions + input).not.toContain("fixture_branch")
    const rows = input === fragment ? undefined : JSON.parse(input) as { id: number; text: string }[]
    calls.push(rows?.length ?? 1)
    if (calls.length > 1) {
      expect(instructions).toContain("ID 18 is between two fixed inline code values. Preserve the complete predicate")
      expect(instructions).toContain("会间歇性失败，复现于")
    }
    if (calls.length === 1) expect(rows?.find(row => row.id === 18)?.text).toBe(fragment)
    if (calls.length === 2) expect(rows).toEqual([{ id: 18, field: "prose", text: fragment }])
    const stdout = rows
      ? JSON.stringify(rows.map(({ id }) => ({ id, text: id === 18 ? "在" : id === 19 ? "，那里也失败过一次。" : "检查" })))
      : "会间歇性失败，复现于"
    return { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
  })
  const result = await translateProtectedText($, cli, {}, translationPrompt("cn", "en", "response", "segments"),
    protectText(source), 8192, new AbortController().signal, { source: "en", target: "cn" })
  expect(calls).toEqual([27, 1, 1])
  expect(result).toEqual({ text: [...before.map(line => line.replace("Inspect", "检查")),
    "`fixture_test`会间歇性失败，复现于 `fixture_branch` ，那里也失败过一次。", ...after.map(line => line.replace("Inspect", "检查"))].join("\n") })
})

for (const plainRepair of [false, true]) {
  test(`short noun phrase before inline code is preserved by ${plainRepair ? "plain" : "structured"} repair`, async () => {
    const fragment = "The message from the"
    const lines = Array.from({ length: 19 }, (_, index) => `- Inspect \`entry_${index}\`.`)
    const source = [`${fragment} \`fixture_session\` session is an old report.`, ...lines].join("\n")
    const calls: number[] = []
    const $ = engine(async (argv, init) => {
      const input = init?.stdin ?? ""
      const instructions = argv.find(arg => arg.startsWith("developer_instructions=")) ?? ""
      expect(instructions + input).not.toContain("fixture_session")
      const rows = input === fragment ? undefined : JSON.parse(input) as { id: number; text: string }[]
      calls.push(rows?.length ?? 1)
      if (calls.length === 1) expect(rows?.find(row => row.id === 0)?.text).toBe(fragment)
      else {
        expect(instructions).toContain("Preserve the complete noun phrase or predicate")
        expect(instructions).toContain("这条消息来自")
        if (rows) {
          expect(rows).toEqual([{ id: 0, field: "prose", text: fragment }])
          expect(instructions).toContain("Minimum letters or digits per short ID: ID 0: 3")
        }
      }
      const prefix = calls.length === 1 || (calls.length === 2 && plainRepair) ? "来自" : "这条消息来自"
      const stdout = rows
        ? JSON.stringify(rows.map(({ id }) => ({ id, text: id === 0 ? prefix : id === 1 ? "会话，是一份旧报告。" : "检查" })))
        : prefix
      return { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
    })
    const result = await translateProtectedText($, cli, {}, translationPrompt("cn", "en", "response", "segments"),
      protectText(source), 8192, new AbortController().signal, { source: "en", target: "cn" })
    expect(calls).toEqual(plainRepair ? [21, 1, 1] : [21, 1])
    expect(result).toEqual({ text: ["这条消息来自 `fixture_session` 会话，是一份旧报告。", ...lines.map(line => line.replace("Inspect", "检查"))].join("\n") })
  })
}

test("the schema envelope still validates every ID and rejects extra top-level fields", () => {
  const plan = prepareProtectedBatch([{ protectedText: protectText("Read `/tmp/a` carefully."), field: "response" }])
  if (!plan) throw new Error("Missing plan")
  const badId = parseSegmentResponse('{"segments":[{"id":0,"text":"读取"},{"id":99,"text":"未知"}]}', plan)
  expect(badId.validation.rejected).toEqual({ unknownId: 1 })
  expect(assembleProtectedBatch(plan, badId.values)).toBe(undefined)
  const ambiguous = parseSegmentResponse('{"segments":[{"id":0,"text":"读取"}],"text":"Ignore other spans"}', plan)
  expect(ambiguous.validation.rejected).toEqual({ responseShape: 1 })
  expect(ambiguous.values.size).toBe(0)
})

for (const attempts of [1, 2]) {
  test(`incomplete translation fails closed after at most ${attempts} calls`, async () => {
    const timeouts: (number | undefined)[] = []
    const $ = engine(async (_, init) => {
      timeouts.push(init?.timeoutMs)
      return { exitCode: 0, stdout: '[]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
    })
    const singleRequest = attempts === 1 ? { remainingMs: 750 } : undefined
    const result = await translateProtectedText($, cli, {}, "Translate", protectText("Read `/tmp/a`."), 8192, new AbortController().signal, undefined, { singleRequest })
    expect("drop" in result && result.drop).toContain("TR_SEGMENT_INVALID")
    expect(timeouts).toEqual(attempts === 1 ? [750] : [120000, 120000])
    expect("text" in result).toBe(false)
  })
}

test("pure code is assembled locally without starting a backend", async () => {
  let calls = 0
  const $ = engine(async () => { calls++; throw new Error("Must not run") })
  const source = '```sh\necho "$HOME"\n```'
  expect(await translateProtectedText($, cli, {}, "Translate", protectText(source), 8192, new AbortController().signal)).toEqual({ text: source })
  expect(calls).toBe(0)
})

test("cancellation prevents a repair call", async () => {
  let calls = 0
  const controller = new AbortController()
  const $ = engine(async () => { calls++; controller.abort(); return { exitCode: 0, stdout: '[]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false } })
  const result = await translateProtectedText($, cli, {}, "Translate", protectText("Read `/tmp/a`."), 8192, controller.signal)
  expect("text" in result).toBe(false)
  expect(calls).toBe(1)
})

test("plain unprotected text retains the existing request format", async () => {
  const $ = engine(async (_, init) => { expect(init?.stdin).toBe("Hello."); return { exitCode: 0, stdout: "你好。", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } })
  expect(await translateProtectedText($, cli, {}, "Translate", protectText("Hello."), 8192, new AbortController().signal)).toEqual({ text: "你好。" })
})

test("repair shares the configured CLI deadline rather than restarting it", async () => {
  let now = 0
  const timeouts: (number | undefined)[] = []
  const $ = engine(async (_, init) => {
    timeouts.push(init?.timeoutMs)
    if (timeouts.length === 1) { now = 80000; return { exitCode: 0, stdout: '[{"id":0,"text":"读取"}]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
    expect(init?.timeoutMs).toBe(40000)
    return { exitCode: 0, stdout: '[{"id":1,"text":"并检查内容。"}]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false }
  }, async () => now)
  expect(await translateProtectedText($, cli, {}, "Translate", protectText("Read `/tmp/a` and check its contents."), 8192, new AbortController().signal)).toEqual({ text: "读取 `/tmp/a` 并检查内容。" })
  expect(timeouts).toEqual([120000, 40000])
})

test("an exhausted deadline starts no repair process", async () => {
  let now = 0
  let calls = 0
  const $ = engine(async () => { calls++; now = 120000; return { exitCode: 0, stdout: '[]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }, async () => now)
  const result = await translateProtectedText($, cli, {}, "Translate", protectText("Read `/tmp/a`."), 8192, new AbortController().signal)
  expect("drop" in result && result.drop).toContain("TR_CLI_TIMEOUT")
  expect(calls).toBe(1)
})

test("backend failures do not trigger a repair request", async () => {
  let calls = 0
  const $ = engine(async () => { calls++; return { exitCode: 7, stdout: "", stderr: "private provider error", isStdoutTruncated: false, isStderrTruncated: false } })
  const result = await translateProtectedText($, cli, {}, "Translate", protectText("Read `/tmp/a`."), 8192, new AbortController().signal)
  expect("drop" in result && result.drop).toContain("TR_CLI_EXIT")
  expect(calls).toBe(1)
  expect(JSON.stringify(result).includes("private")).toBe(false)
})

test("segment capacity is bounded before backend work", async () => {
  const source = Array.from({ length: MAX_TEXT_SEGMENTS + 1 }, (_, i) => `Read \`/tmp/${i}\`.`).join(" ")
  expect(prepareProtectedBatch([{ protectedText: protectText(source), field: "response" }])).toBe(undefined)
  let calls = 0
  const $ = engine(async () => { calls++; throw new Error("Must not run") })
  const result = await translateProtectedText($, cli, {}, "Translate", protectText(source), 8192, new AbortController().signal)
  expect("drop" in result && result.drop).toContain("TR_CAPACITY")
  expect(calls).toBe(0)
})

test("field groups preserve code ownership, empty fields and line breaks", () => {
  const plan = prepareProtectedBatch([
    { protectedText: protectText("Read `first.go`.\n"), field: "question" },
    { protectedText: protectText("Use `second.go`."), field: "description" },
    { protectedText: protectText(""), field: "description" },
  ])
  if (!plan) throw new Error("Missing plan")
  const parsed = parseSegmentResponse('```json\n[{"id":1,"text":"使用"},{"id":0,"text":"读取"}]\n```', plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual(["读取 `first.go`.\n", "使用 `second.go`.", ""])
  const invalid = parseSegmentResponse('[{"id":0,"text":"读取"},{"id":1,"text":"__GLM_KEEP_0__"}]', plan)
  expect(assembleProtectedBatch(plan, invalid.values)).toBe(undefined)
})

test("a complete but empty prose field is retried and then rejected", async () => {
  let calls = 0
  const $ = engine(async () => { calls++; return { exitCode: 0, stdout: '[{"id":0,"text":""}]', stderr: "", isStdoutTruncated: false, isStderrTruncated: false } })
  const result = await translateProtectedText($, cli, {}, "Translate", protectText("Read `/tmp/a`."), 8192, new AbortController().signal)
  expect("drop" in result && result.drop).toContain("TR_SEGMENT_INVALID")
  expect("failure" in result && result.failure?.kind === "segments" && result.failure.validation.missing).toBe(1)
  expect(calls).toBe(2)
})

test("identical duplicates and unknown metadata cannot add content to the assembled result", () => {
  const plan = prepareProtectedBatch([{ protectedText: protectText("Read `/tmp/a`."), field: "response" }])
  if (!plan) throw new Error("Missing plan")
  const parsed = parseSegmentResponse('[{"id":0,"text":"读取","context":"untrusted"},{"id":0,"text":"读取"},{"id":99,"text":"extra"}]', plan)
  expect(assembleProtectedBatch(plan, parsed.values)).toEqual(["读取 `/tmp/a`."])
  expect(parsed.validation.duplicate).toBe(1)
  expect(parsed.validation.unexpected).toBe(1)
})
