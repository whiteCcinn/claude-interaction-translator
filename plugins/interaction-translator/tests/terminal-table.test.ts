import { expect, mock, test } from "claude-code/testing"
import { expandTerminalTableBreaks } from "../hooks/terminal-table"
import { mountFreshDisplay } from "./display-fixtures"

test("terminal table breaks produce aligned continuation rows", () => {
  const original = "Before\r\n\r\nName | Example | Limit\r\n:--- | :---: | ---:\r\nCheck | `alpha`<br>`beta`<BR />`gamma` | Three\r\nOther | A \\| B | One\r\n\r\nAfter"
  const expected = "Before\r\n\r\nName | Example | Limit\r\n:--- | :---: | ---:\r\n| Check | `alpha` | Three |\r\n|  | `beta` |  |\r\n|  | `gamma` |  |\r\nOther | A \\| B | One\r\n\r\nAfter"
  expect(expandTerminalTableBreaks(original)).toBe(expected)
})

test("terminal table breaks preserve fenced, escaped and inline code literals", () => {
  const examples = [
    "```md\n| Name | Example |\n| --- | --- |\n| Check | a<br>b |\n```",
    "| Name | Example |\n| --- | --- |\n| Code | `a<br>b` |\n| Escaped | a\\<br>b |",
    "| Name | Example |\n| --- | --- |\n| Code | ``a `x`<br>b`` |",
    "    | Name | Example |\n    | --- | --- |\n    | Code | a<br>b |",
    "Paragraph uses a<br>b.\nThe next line has a pipe | but no table rule.",
  ]
  for (const text of examples) expect(expandTerminalTableBreaks(text)).toBe(text)
})

test("headers and independently broken columns retain every line", () => {
  const source = "| First<br>name | Multi<BR/>line |\n| --- | --- |\n| a<br>b | c<br><br>d |"
  expect(expandTerminalTableBreaks(source)).toBe("| First | Multi |\n| --- | --- |\n| name | line |\n| a | c |\n| b |  |\n|  | d |")
})

test("table expansion stays within the native Markdown character limit", () => {
  const cells = Array.from({ length: 200 }, () => "Column").join(" | ")
  const rule = Array.from({ length: 200 }, () => "---").join(" | ")
  const source = `| ${cells} |\n| ${rule} |\n| ${"item<br>".repeat(500)}last |`
  expect(expandTerminalTableBreaks(source)).toBe(source)
})

test("the translated terminal view sends separate Markdown rows to Claude", { options: { backend: "codex-cli", output_trigger: "auto" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const source = "| Rule | Example |\n| --- | --- |\n| Match | `alpha`<br>`beta` |"
  const values: Record<string, string> = { Rule: "规则", Example: "示例", Match: "匹配" }
  let calls = 0
  on("process.run", (_, e) => {
    calls++
    const rows = JSON.parse(e.init?.stdin ?? "") as { id: number; text: string }[]
    expect(rows.map(row => row.text)).toEqual(["Rule", "Example", "Match"])
    const stdout = JSON.stringify(rows.map(({ id, text }) => ({ id, text: values[text] })))
    return { value: { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const row = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: source, isFirstOfReply: true } })
  await clock.advance(300)
  const expected = "| 规则 | 示例 |\n| --- | --- |\n| 匹配 | `alpha` |\n|  | `beta` |"
  expect(await row.find({ type: "Markdown", text: expected })).toBeDefined()
  expect(calls).toBe(1)
  await row.unmount()
})
