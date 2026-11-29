import { HTML_LINE_BREAK, protectText, restoreText } from "./protected-text"

const MAX_MARKDOWN_CHARACTERS = 100_000
const lineBreaks = new RegExp(HTML_LINE_BREAK.source, "g")
const cellPipes = /\|/g

function splitUnescaped(text: string, delimiter: RegExp): string[] {
  const parts: string[] = []
  let start = 0
  for (const match of text.matchAll(delimiter)) {
    let escaped = false
    for (let index = match.index - 1; text[index] === "\\"; index--) escaped = !escaped
    if (escaped) continue
    parts.push(text.slice(start, match.index))
    start = match.index + match[0].length
  }
  parts.push(text.slice(start))
  return parts
}

function tableCells(line: string): string[] | undefined {
  // Four spaces or a tab can introduce an indented code block.
  if (/^(?: {4}| {0,3}\t)/.test(line)) return undefined
  const cells = splitUnescaped(line.trim(), cellPipes)
  if (cells.length === 1) return undefined
  if (cells[0] === "") cells.shift()
  if (cells.at(-1) === "") cells.pop()
  return cells.length ? cells.map(cell => cell.trim()) : undefined
}

// Claude's terminal prints HTML tags and entities literally in table cells.
// Feed it native continuation rows while leaving the stored Markdown intact.
export function expandTerminalTableBreaks(text: string): string {
  if (text.length > MAX_MARKDOWN_CHARACTERS || !HTML_LINE_BREAK.test(text)) return text
  const protectedText = protectText(text)
  const lines = protectedText.text.split("\n")
  const rendered: string[] = []
  let renderedLength = text.length

  const expandRow = (line: string, cells: string[], columnCount: number): string[] | undefined => {
    // Unmasked backticks can belong to code outside the protector's grammar.
    if (line.includes("`") || !HTML_LINE_BREAK.test(line)) return [line]
    const parts = cells.map(cell => splitUnescaped(cell, lineBreaks))
    const rowCount = parts.reduce((largest, cell) => Math.max(largest, cell.length), 1)
    if (rowCount === 1) return [line]
    // Bound the allocation before adding empty cells to each continuation.
    if (rowCount * columnCount * 3 > MAX_MARKDOWN_CHARACTERS) return undefined
    const indent = /^ */.exec(line)?.[0] ?? ""
    const end = line.endsWith("\r") ? "\r" : ""
    const rows = Array.from({ length: rowCount }, (_, rowIndex) => {
      const cells = Array.from({ length: columnCount }, (_, columnIndex) => parts[columnIndex]?.[rowIndex]?.trim() ?? "")
      return `${indent}| ${cells.join(" | ")} |${end}`
    })
    renderedLength += rows.reduce((size, row) => size + row.length + 1, 0) - line.length - 1
    return renderedLength <= MAX_MARKDOWN_CHARACTERS ? rows : undefined
  }

  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ""
    const header = tableCells(line)
    const rule = lines[index + 1] ?? ""
    const columns = header?.length ?? 0
    const alignment = header ? tableCells(rule) : undefined
    if (!header || alignment?.length !== columns || !alignment.every(cell => /^:?-+:?$/.test(cell))) {
      rendered.push(line)
      index++
      continue
    }
    const headingRows = expandRow(line, header, columns)
    if (!headingRows) return text
    const [heading, ...continuations] = headingRows
    rendered.push(heading ?? line, rule, ...continuations)
    index += 2
    while (index < lines.length) {
      const body = lines[index] ?? ""
      const cells = tableCells(body)
      if (!cells || cells.length > columns) break
      const rows = expandRow(body, cells, columns)
      if (!rows) return text
      rendered.push(...rows)
      index++
    }
  }
  return restoreText(rendered.join("\n"), protectedText) ?? text
}
