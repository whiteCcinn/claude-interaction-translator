import type { EngineInterface, PluginOptions } from "claude-code"
import { DEFAULT_CODEX_TIMEOUT_SECONDS } from "./configuration"
import type { ConfigurationState } from "./configuration-runtime"
import { hasUntranslatedCjkInput } from "./input-language"
import { LANGUAGES, translationPrompt } from "./languages"
import type { TranslationDirection } from "./languages"
import type { protectText } from "./protected-text"
import { protectedTextFormat, translateProtectedText } from "./segmented-translation"
import type { TranslationResult } from "./translation-client"
import { diagnosticTime } from "./translation-diagnostics"

const MAX_INPUT_TOKENS = 1024

export async function translatePromptInput($: EngineInterface, options: PluginOptions, configuration: ConfigurationState, protectedText: ReturnType<typeof protectText>, direction: TranslationDirection, signal: AbortSignal, standaloneQuestion: boolean): Promise<TranslationResult> {
  const { source, target } = direction
  const question = standaloneQuestion ? "\nTranslate this input as one standalone question. End the translation with a question mark." : ""
  const prompt = translationPrompt(target, source, "instructions", protectedTextFormat(protectedText)) + question
  const mayRepair = !standaloneQuestion && (target === "en" || target === "fr")
  const useCodex = options.backend === "codex-cli"
  const startedAt = useCodex && mayRepair ? await diagnosticTime($) : undefined
  const result = await translateProtectedText($, options, configuration, prompt, protectedText, MAX_INPUT_TOKENS, signal, direction)
  if (!mayRepair || signal.aborted || "drop" in result || !hasUntranslatedCjkInput(result.text, target)) return result

  let remainingMs: number | undefined
  if (useCodex) {
    const now = await diagnosticTime($)
    if (startedAt === undefined || now === undefined || now < startedAt) return result
    const seconds = typeof options.codex_timeout_seconds === "number" ? options.codex_timeout_seconds : DEFAULT_CODEX_TIMEOUT_SECONDS
    remainingMs = Math.floor(seconds * 1000 - (now - startedAt))
    if (remainingMs <= 0) return result
  }
  const repair = `\nThe previous translation was rejected because its prose remained in Chinese or Japanese. Translate the original input into ${LANGUAGES[target].name}. Do not paraphrase in the source language. Preserve protected material and the specified output format.`
  return translateProtectedText($, options, configuration, prompt + repair, protectedText, MAX_INPUT_TOKENS, signal, direction, { singleRequest: { remainingMs } })
}
