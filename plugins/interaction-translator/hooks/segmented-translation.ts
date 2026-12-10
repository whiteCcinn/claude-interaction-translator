import type { EngineInterface, PluginOptions } from "claude-code"
import type { ConfigurationState } from "./configuration-runtime"
import type { TranslationDirection } from "./languages"
import type { protectText } from "./protected-text"
import { assembleProtectedBatch, hasEllipsis, hasTranslationStructure, minimumTranslatedProseLength, parseSegmentResponse, prepareProtectedBatch, segmentRequest, unresolvedSegments } from "./protected-segments"
import type { ProtectedField, SegmentRejection, SegmentValidation } from "./protected-segments"
import { requestTranslation, translationFailure } from "./translation-client"
import type { CodexSegmentSchema, TranslationResult } from "./translation-client"
import { diagnosticTime, rejectedTranslation } from "./translation-diagnostics"
import { DEFAULT_CODEX_TIMEOUT_SECONDS } from "./configuration"

const SEGMENT_INSTRUCTIONS = [
  "Translate ALL content of EACH text value faithfully. Never summarize, omit, merge or move prose between ids. Every requested span must have a nonempty translation; a span containing words must retain words, not just punctuation.",
  "Translate each requested text value itself as an independent fragment. Some spans are sentence fragments: use a colon or appositional phrasing if needed to fit the SAME span. Do not reconstruct a full sentence, guess adjacent protected contents or change grammatical roles.",
  "Protected code, paths, URLs, boundary nodes, Markdown delimiters and line breaks are retained by the program between spans. Do NOT return placeholders, protected nodes, context, or accepted records; they are not part of any translated text value.",
  "Use ellipses only for ellipses already in the source fragment. When a predicate takes an adjacent restored value, phrase it so that the value can follow directly without an ellipsis or blank standing in for it.",
  "Do not return line breaks, table pipes or emphasis delimiters inside text values. Do not add surrounding whitespace: the program retains the original spacing. Keep header fields concise (at most 12 characters).",
  "On a repair request, return only the requested unresolved ids. Other translations are retained locally and must not be repeated.",
].join("\n")

const SCHEMA_REPAIR_INSTRUCTIONS = "The previous response was not a readable batch. Preserve each fragment's action and object even when it ends with a preposition before hidden code. For example, translate all of 'checks the configuration with', including 'checks the configuration', rather than just 'with'."
const SCHEMA_ELLIPSIS_INSTRUCTIONS = "\nThe schema forbids ellipses. Recast around the fixed code positions without substituting any other stand-in. Preserve the original actions, conditions and relationships."
const CHINESE_PREDICATE_EXAMPLES = "\nFor Simplified Chinese predicates immediately before protected values, use ‘位于’ for ‘is in’ and ‘前缀为’ for ‘starts with’."
const CHINESE_ELLIPSIS_EXAMPLES = "\nFor Simplified Chinese, recast ‘is missing, it returns’ between two code values as ‘缺失时返回’, and ‘and drop out of’ before a code value as ‘并不再计入’."
const SINGLE_REPAIR_INSTRUCTIONS = [
  "Translate all of it and return only the complete translated fragment as plain text on one line. Preserve each action, actor, quantity and qualifier.",
  "Code at the indicated positions will be restored locally. If the source ends with a verb that takes the following code as its object, recast the fragment so that object can still directly follow the translated verb. Do not add placeholders, ellipses absent from the source, or Markdown.",
].join("\n")
const CHINESE_SINGLE_REPAIR_EXAMPLE = "\nFor example, before protected code, translate ‘checks the record before returning’ as ‘先检查记录，再返回’ so the returned value can follow directly."
const CHINESE_LEADING_INLINE_EXAMPLE = "For example, before a fixed value, translate ‘The message from the’ as ‘这条消息来自’. Keep the noun ‘消息’ and the relationship ‘来自’ in this span."
const CHINESE_INLINE_PREDICATE_EXAMPLE = "For example, between two fixed values, translate ‘, is flaky on’ as ‘会间歇性失败，复现于’. The first value is what fails intermittently; the second follows ‘复现于’."
const CHINESE_INLINE_CONDITION_EXAMPLE = "When the following fixed value gives a condition, state the result and introduce that value last. For example, translate ‘returns a warning only for’ as ‘只对以下类型发出警告：’."

const REPAIR_GUIDANCE: Record<Exclude<SegmentRejection, "responseShape" | "unknownId">, string> = {
  textType: "return the translation as a JSON string",
  empty: "return a nonempty translation of all the source prose",
  short: "translate every clause of the source and preserve actions, negations, alternatives, qualifiers, and conditions",
  structure: "return plain text on one line without Markdown or table delimiters",
  control: "remove control characters",
  placeholder: "translate only the source prose and omit placeholders",
  ellipsis: "remove added ellipses and preserve any ellipses already in the source. Where an inline code position is given, rephrase the fragment to read naturally with the value restored on that side. If the usual word order puts the value inside the phrase, recast the phrase to keep the value on its original side",
}

type ProtectedTranslationOptions = { includePartial?: boolean; singleRequest?: { remainingMs?: number } }

export async function translateProtectedFields($: EngineInterface, options: PluginOptions, configuration: ConfigurationState, prompt: string, fields: readonly ProtectedField[], maxTokens: number, signal: AbortSignal, direction?: TranslationDirection, { includePartial = false, singleRequest }: ProtectedTranslationOptions = {}): Promise<{ texts: string[] } | Exclude<TranslationResult, { text: string }>> {
  if (signal.aborted) return { drop: "Translation cancelled; this text was not forwarded." }
  const plan = prepareProtectedBatch(fields, direction)
  if (!plan) return translationFailure({ kind: "capacity" })
  const values = new Map<number, string>()
  if (!plan.segments.length) {
    const texts = assembleProtectedBatch(plan, values)
    return texts ? { texts } : translationFailure({ kind: "unknown" })
  }
  let ids = plan.segments.map(s => s.id)
  let startedAt: number | undefined
  const configuredSeconds = typeof options.codex_timeout_seconds === "number" ? options.codex_timeout_seconds : DEFAULT_CODEX_TIMEOUT_SECONDS
  let last: SegmentValidation = { expected: ids.length, observed: 0, missing: ids.length, duplicate: 0, unexpected: 0 }
  let repairGuidance = ""
  let repairSchema: CodexSegmentSchema | undefined
  let repairAsText: number | undefined
  let repairEllipses: ReadonlySet<number> | undefined
  let lastText: string | undefined
  const predicateExamples = direction?.target === "cn" ? CHINESE_PREDICATE_EXAMPLES : ""
  const attemptLimit = singleRequest ? 1 : 4
  for (let attempt = 0; attempt < attemptLimit; attempt++) {
    if (signal.aborted) return { drop: "Translation cancelled; this text was not forwarded." }
    let remainingMs = singleRequest?.remainingMs
    if (attempt > 0 && options.backend === "codex-cli" && startedAt !== undefined) {
      const now = await diagnosticTime($)
      if (now !== undefined) {
        remainingMs = Math.floor(configuredSeconds * 1000 - (now - startedAt))
        if (remainingMs <= 0) return translationFailure({ kind: "timeout", seconds: configuredSeconds })
      }
    }
    const started = attempt === 0 && !singleRequest ? diagnosticTime($) : undefined
    const responseFormat = repairSchema
      ? 'Return only a JSON object with a single "segments" array of {id,text}, with every requested id exactly once.'
      : "Return only a JSON array of {id,text}, with every requested id exactly once."
    const singleSpan = repairAsText === undefined ? undefined : plan.segments[repairAsText]
    const shortExample = singleSpan?.inlineAfter && !singleSpan.inlineBefore && direction?.target === "cn" ? CHINESE_SINGLE_REPAIR_EXAMPLE : ""
    const instructions = singleSpan
      ? `${prompt}\nThe input is the source prose for ID ${singleSpan.id}.\n${SINGLE_REPAIR_INSTRUCTIONS}\nThe minimum number of letters or digits is ${minimumTranslatedProseLength(singleSpan.text)}. Punctuation does not count. If the entire source is a standalone connector, translate the connector itself.${shortExample}${repairGuidance}`
      : `${prompt}\nTranslate a JSON array of numbered nonempty prose spans. ${responseFormat}\n${SEGMENT_INSTRUCTIONS}${predicateExamples}${repairGuidance}`
    // Start the first request before awaiting its diagnostic clock so a
    // prioritized question cannot be overtaken by a plain assistant request.
    const pending = requestTranslation($, options, configuration, instructions, singleSpan?.text ?? segmentRequest(plan, ids), Math.min(8192, maxTokens + ids.length * 24), signal, { remainingMs, segmentSchema: repairSchema })
    if (started) startedAt = await started
    const result = await pending
    if ("drop" in result) return result
    if (signal.aborted) return { drop: "Translation cancelled; this text was not forwarded." }
    lastText = result.text
    // The plain-text repair still passes through the same record validator.
    const response = singleSpan ? JSON.stringify([{ id: singleSpan.id, text: result.text }]) : result.text
    const parsed = parseSegmentResponse(response, plan, ids, repairEllipses)
    last = parsed.validation
    for (const [id, text] of parsed.values) values.set(id, text)
    ids = unresolvedSegments(plan, values)
    const texts = assembleProtectedBatch(plan, values)
    if (texts) return { texts }
    if (attempt + 1 === attemptLimit) break
    if (attempt > 0) {
      // A fourth request is only for an ellipsis introduced by plain-text repair.
      if (options.backend !== "codex-cli" || (attempt > 1 && !singleSpan)) break
      if (!singleSpan && ids.every(id => parsed.issues.get(id) === "short")) {
        repairAsText = ids.length === 1 ? ids[0] : undefined
        repairSchema = repairAsText === undefined ? "standard" : undefined
      } else if (ids.every(id => {
        // A source ellipsis must stay available to the translator.
        const source = plan.segments[id]
        return source !== undefined && parsed.issues.get(id) === "ellipsis" && !hasEllipsis(source.text)
      })) {
        repairAsText = undefined
        repairSchema = "no-ellipsis"
      } else break
    }
    if (attempt === 0 && options.backend === "codex-cli" && last.rejected?.responseShape === 1) {
      repairSchema = "standard"
      repairGuidance = "\n" + SCHEMA_REPAIR_INSTRUCTIONS
    } else if (parsed.issues.size) {
      const byReason = new Map<keyof typeof REPAIR_GUIDANCE, number[]>()
      for (const [id, issue] of parsed.issues) {
        const group = byReason.get(issue)
        if (group) group.push(id)
        else byReason.set(issue, [id])
      }
      const corrections = [...byReason].map(([issue, group]) =>
        `${group.length === 1 ? "ID" : "IDs"} ${group.join(", ")}: ${REPAIR_GUIDANCE[issue]}.`)
      const ellipsisIds = byReason.get("ellipsis") ?? []
      const shortIds = byReason.get("short") ?? []
      if (shortIds.length && repairAsText === undefined) {
        const minimums = shortIds.flatMap(id => {
          const span = plan.segments[id]
          return span ? [`ID ${id}: ${minimumTranslatedProseLength(span.text)}`] : []
        })
        corrections.push(`Minimum letters or digits per short ID: ${minimums.join(", ")}. Punctuation does not count.`)
      }
      if (ellipsisIds.length) repairEllipses = new Set(ellipsisIds)
      const anchored = [...ellipsisIds, ...shortIds]
      const before = anchored.filter(id => plan.segments[id]?.inlineBefore)
      const after = anchored.filter(id => plan.segments[id]?.inlineAfter)
      if (before.length) corrections.push(`Inline code will be restored immediately before these IDs: ${before.join(", ")}.`)
      if (after.length) corrections.push(`Inline code will be restored immediately after these IDs: ${after.join(", ")}.`)
      const leading = shortIds.filter(id => plan.segments[id]?.inlineAfter && !plan.segments[id]?.inlineBefore)
      if (leading.length) {
        corrections.push(`Short IDs ending before fixed inline code: ${leading.join(", ")}. Preserve the complete noun phrase or predicate, including the main noun or action and its relationship to the following value. If the usual word order would move the value, rephrase the fragment so the preserved value can follow directly.`)
        if (direction?.source === "en" && direction.target === "cn") corrections.push(CHINESE_LEADING_INLINE_EXAMPLE)
      }
      const between = anchored.filter(id => plan.segments[id]?.inlineBefore && plan.segments[id]?.inlineAfter)
      if (between.length) {
        const subject = between.length === 1 ? `ID ${between[0]} is` : `IDs ${between.join(", ")} are`
        corrections.push(`${subject} between two fixed inline code values. Preserve the complete predicate or relationship, including its action or property. If natural word order would move a fixed value, state the predicate first and use a phrase that introduces the following value. Do not return just a preposition or punctuation when the source says more.`)
        if (direction?.source === "en" && direction.target === "cn") corrections.push(CHINESE_INLINE_PREDICATE_EXAMPLE, CHINESE_INLINE_CONDITION_EXAMPLE)
      }
      repairGuidance = "\nCorrect these validation errors in this request:\n" + corrections.join("\n")
      if (repairSchema === "no-ellipsis") {
        repairGuidance += SCHEMA_ELLIPSIS_INSTRUCTIONS
        if (direction?.target === "cn") repairGuidance += CHINESE_ELLIPSIS_EXAMPLES
      }
    }
    for (const id of ids) values.delete(id)
  }
  const failure = {
    ...translationFailure({ kind: "segments", validation: { ...last, expected: plan.segments.length, observed: values.size, missing: ids.length, unresolvedIds: ids } }),
    rejected: rejectedTranslation(lastText),
  }
  if (includePartial && fields.length === 1 && ids.length === 1 && values.size) {
    return { ...failure, partialText: assembleProtectedBatch(plan, values, true)?.[0] }
  }
  return failure
}

export function protectedTextFormat(protectedText: ReturnType<typeof protectText>): "text" | "segments" {
  return protectedText.values.length || hasTranslationStructure(protectedText.text) ? "segments" : "text"
}

export async function translateProtectedText($: EngineInterface, options: PluginOptions, configuration: ConfigurationState, prompt: string, protectedText: ReturnType<typeof protectText>, maxTokens: number, signal: AbortSignal, direction?: TranslationDirection, settings: ProtectedTranslationOptions = {}): Promise<TranslationResult> {
  if (protectedTextFormat(protectedText) === "text") return requestTranslation($, options, configuration, prompt, protectedText.text, maxTokens, signal, settings.singleRequest)
  const result = await translateProtectedFields($, options, configuration, prompt, [{ protectedText, field: "prose" }], maxTokens, signal, direction, settings)
  if (!("texts" in result)) return result
  return result.texts[0] === undefined ? translationFailure({ kind: "unknown" }) : { text: result.texts[0] }
}
