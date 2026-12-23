import { expect, mock, test } from "claude-code/testing"
import { displayCodeOnly } from "../hooks/display-translation"
import { protectText } from "../hooks/protected-text"
import { mountFreshDisplay } from "./display-fixtures"

const diagram = "```\n┌─ source ──┐\n│    ↓      │\n└─ target ──┘\n```"
const schema = "```\nkey    item:{id}\nvalue  v2|size|payload\nTTL    5 days\n```"
const steps = [
  "```",
  "1. Read the current snapshot from `cache`",
  "2. Check the preferred region; keep the original order",
  "      if unavailable → try the nearest region",
  "3. Find the tier: T3 → T2 → T1",
  "      choose the largest (X_in − Y) × success rate",
  "4. Compute q = (X_in − Y) / X_in, then save the score",
  "```",
].join("\n")

test("a standalone numbered walkthrough is eligible for display, while input retains the entire fence", () => {
  expect(displayCodeOnly(steps)).toBe(false)
  expect(protectText(steps).values).toEqual([steps])
  expect(displayCodeOnly("```txt\n1. Check the service\n   invalid → stop\n2. Print the result\n```")).toBe(false)
  expect(displayCodeOnly("```plaintext\n1. 读取配置\n2. 输出结果\n```")).toBe(false)
})

test("diagrams, schemas, commands, code and uncertain fences stay local", () => {
  for (const block of [
    diagram, schema, steps.replace("```", "```python"), steps.slice(0, -3),
    "```\n1. Read the latest report\n```",
    "```\n1. Start the application\n2. Inspect the logs\n    git status --short\n```",
    "```\n1. git checkout main\n2. git push origin main\n```",
    "```\n1. SELECT name FROM items\n2. DELETE FROM items\n```",
    "```\n1. INFO loaded data\n2. WARN missing config\n```",
    "```\n1. Item key    string\n2. Item count  integer\n```",
    "```\n1. Check the service\n2. Load the results\n   echo the output\n```",
    "```\n1. Check the service\n3. Load the results\n```",
    "```\n1. Load the new data\n2. Save the result\n    if (ready) { save() }\n```",
    "```\n1. Load the new data\n2. Save the result\n    └── backup\n```",
    "```\n1. Load the new data\nformat: x|y\n2. Save the result\n```",
  ]) expect(displayCodeOnly(block)).toBe(true)
})

test("display translates only the prose of a flow beside a diagram and a record format", { options: { backend: "codex-cli", output_trigger: "auto" } }, async ($, on) => {
  const clock = mock.clock(on)
  on("config.list", () => ({ value: [] }))
  on("ui.render", { component: "AssistantMessage" }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  const source = [diagram, schema, "## 3. How it works", steps].join("\n\n")
  const translations = new Map([
    ["How it works", "工作流程"],
    ["Read the current snapshot from", "读取当前快照，来源为"],
    ["Check the preferred region; keep the original order", "检查首选区域，保持原有顺序"],
    ["if unavailable", "如果不可用"],
    ["try the nearest region", "尝试最近的区域"],
    ["Find the tier:", "查找层级："],
    ["choose the largest", "选择最大值"],
    ["success rate", "成功率"],
    ["Compute", "计算"],
    [", then save the score", "，然后保存分数"],
  ])
  let requested: string[] = []
  on("process.run", (_, e) => {
    const rows = JSON.parse(e.init?.stdin ?? "") as { id: number; text: string }[]
    requested = rows.map(row => row.text)
    const stdout = JSON.stringify(rows.map(({ id, text }) => ({ id, text: translations.get(text) })))
    return { value: { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const ui = await mountFreshDisplay($, { plugin: "interaction-translator", surface: "terminal", component: "AssistantMessage", props: { text: source, isFirstOfReply: true } })
  await clock.advance(300)
  expect(requested.sort()).toEqual([...translations.keys()].sort())
  let expected = source
  for (const [original, translated] of translations) expected = expected.replace(original, translated)
  expect(await ui.find({ type: "Markdown", text: expected })).toBeDefined()
  await ui.unmount()
})
