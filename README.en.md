# Claude Interaction Translator

English · [简体中文](README.md)

A Claude Code interaction translation plugin maintained by [whiteCcinn](https://github.com/whiteCcinn). Configure the input language, the language sent to Claude, Claude's reply language, and the language displayed to you independently. Use a local Codex CLI or an OpenAI-compatible API for translation.

Repository: [whiteCcinn/claude-interaction-translator](https://github.com/whiteCcinn/claude-interaction-translator). Use these installation identifiers:

| Identifier | Name |
| --- | --- |
| Project / marketplace | `claude-interaction-translator` |
| Plugin name | `interaction-translator` |
| Complete installation ID | `interaction-translator@claude-interaction-translator` |

```text
Chinese input → English prompt → Claude's English reply → Chinese UI
                                   └→ Original English reply in model history
```

All four languages are configurable. Supported languages are Chinese, English, Japanese, and French; input also supports automatic detection. Output stays original by default until you press Translate. The default `display-only` mode keeps translations out of model history.

## 1. Prerequisites

- Install Claude Code and sign in. The current validation baseline is **Claude Code 2.1.325**; later versions must remain compatible with its native Mods API.
- For Codex CLI translation, install and authenticate Codex in the same environment used to launch Claude Code. The invocation has been verified with Codex CLI 0.166.0.
- For API translation, prepare your translation endpoint, model ID, and API key. Keep using your existing Claude authentication and main-model configuration.

## 2. Install: choose a translation backend

Run these commands in your system terminal. First add the marketplace:

```bash
claude plugin marketplace add whiteCcinn/claude-interaction-translator
```

Then choose one installation method below. The default scope is your user account; add `--scope project` for a project installation.

### Option A: local Codex CLI

Check Codex authentication; run `codex login` first if you are not signed in:

```bash
codex --version
codex login status
claude plugin install interaction-translator@claude-interaction-translator \
  --config backend=codex-cli
```

This backend invokes `codex exec` and reuses your local Codex authentication and provider configuration. It does not require a translation API key. Codex still contacts its configured model service; local CLI mode does not imply offline inference.

### Option B: translation API

```bash
claude plugin install interaction-translator@claude-interaction-translator \
  --config backend=api
```

Configure the endpoint and key in the next section. The plugin defaults to `api` when `backend` is not specified.

Run `claude` after installation. In an existing session, use `/reload-plugins` to load the plugin. To inspect installed plugins:

```bash
claude plugin list
```

## 3. Initial configuration and later changes

Enter this command **inside a Claude Code session**:

```text
/plugin configure interaction-translator@claude-interaction-translator
```

You can also use `/plugin` → Installed → this plugin → Configure options, or `/config`. Choose a backend, languages, and the relevant fields, then save. Follow the reload prompt. After changing settings outside the session, restart Claude or run `/reload-plugins`.

### Language settings

| Setting | Configuration key | Default / purpose |
| --- | --- | --- |
| Input language | `input_language` | `cn`; your input language, or `auto` |
| Claude prompt language | `language` | `en`; translated input sent to Claude |
| Claude reply language | `claude_language` | `same-as-prompt`; requests English replies by default |
| Output language | `output_language` | `cn`; the language you read in the interface |
| Output translation mode | `output_mode` | `display-only`; separates UI translations from model history |
| Display translation trigger | `output_trigger` | Assistant replies only: `manual` (default), `final` for only the last reply, or `auto` for new replies. Question panels always translate automatically; applies only to `display-only` |

Language codes: `cn` Simplified Chinese, `en` English, `jp` Japanese, and `fr` French. For Chinese input and Japanese output, change only Output language to `jp`. Select `same-as-claude`, or use the same reply and output language, to skip output translation.

### Codex CLI settings

Set Translation backend to `codex-cli`:

| Setting | Selection |
| --- | --- |
| Codex executable | Defaults to `跟随本地配置` (follow local configuration), using `codex` from `PATH`; you can enter an absolute executable path manually |
| Codex translation model | Follow local configuration, choose a preset, or select manual input |
| Codex reasoning effort | Follow local configuration, choose `low / medium / high / xhigh / max`, or enter a manual value |
| Codex Fast mode | Follow local configuration; `on` requests Fast, `off` disables Fast for translation |
| Codex translation timeout (seconds) | `codex_timeout_seconds`, default `120`; an integer from `1` to `600` seconds; use `300` or `600` for longer replies |

The native pickers use `跟随本地配置` for inheritance and `手动输入` for manual input. After choosing manual input, fill in the adjacent manual-value row. Enter executable paths without extra quotes or arguments. Unused manual-value rows can remain empty.

Model presets are `gpt-6.1-sol / gpt-6.1-terra / gpt-6-astra / gpt-6-luna`. Availability of models, reasoning levels, and Fast depends on your account and provider. Manual input accepts other model IDs. Fast may consume more usage and does not guarantee a speed improvement.

For example, select a lower translation reasoning level during installation:

```bash
claude plugin install interaction-translator@claude-interaction-translator \
  --config backend=codex-cli \
  --config codex_reasoning_effort=low
```

These options apply to input, output and question-dialog translation. They do not modify your local Codex configuration file or Claude's main model. Each CLI translation uses an ephemeral session and waits up to 120 seconds by default; failures do not fall back to the API backend.

For longer replies, open `/plugin configure interaction-translator@claude-interaction-translator`, set **Codex translation timeout (seconds)** to `300` or `600`, save, then run `/reload-plugins` or restart Claude. At installation you can also pass `--config codex_timeout_seconds=300`. Translation and repair share this CLI time budget; repair uses only the remaining time. The host permits at most 600 seconds per process call. The API backend does not use this setting.

Output errors distinguish an elapsed deadline (including the configured seconds), CLI exit codes, empty translations, truncated output, and protected-text or question-format validation failures. A timeout means the call failed after reaching its deadline; older generic failure messages cannot establish a historical cause. Increasing the timeout only helps when the waiting period was insufficient.

Failures also show stable error codes such as `TR_CLI_TIMEOUT`, `TR_CLI_EXIT`, `TR_API_HTTP`, `TR_API_REQUEST`, `TR_API_RESPONSE`, and `TR_TEXT_INVALID`. Click **复制错误信息 / Copy error** beside a failure to copy a JSON report with the original in `sourceText` and, when available, the last rejected translation in `rejectedText`. It may be a single repair fragment or a JSON batch. A truncated candidate includes `rejectedTextTruncated`. The text stays in session memory until explicitly copied, and retry clears the old error. In classic terminals, focus the prompt-band controls with `Ctrl+X`, then `Tab`, and press `c`. Select the intended failed reply first when several are available.

Code, paths, URLs, response boundaries and document structure stay in a local scaffold, including line endings, table delimiters, heading/list prefixes and emphasis delimiters. Standalone numbers, timestamps, punctuation and symbols stay local. Only numbered prose spans are translated; each must retain a nonempty translation, with meaningful words where the source contains words. When translating into Chinese or Japanese, an enumeration comma can replace the final English conjunction of a comma-separated inline-code list. Prose must stay in its own ID. The program reinserts the local scaffold in its original order without asking the model to copy markers. Input, replies and native questions share this mechanism. Fields containing only protected content remain unchanged without a backend request.

In display mode, a failed assistant reply first shows the original. If exactly one segment failed validation and others passed, choose **View partial translation** to display the accepted translations with the original text in the failed segment. **View original** restores the full original view. In a classic terminal, focus the controls above the prompt and press `v` to switch views.

In display-only terminal translations, `<br>` in Markdown tables displays as continuation rows in the same columns. The copied diagnostic source and session history retain the original Markdown.

For short English questions such as **What happens when `cache` is empty**, Chinese word order places the question after the condition. The plugin translates just `is empty` and assembles the question around the inline code locally. If the condition fails validation, the partial view keeps the complete original question.

If a segmented response uses fullwidth commas (`，`) as JSON separators, the plugin corrects them locally and parses the response again. Punctuation inside strings stays intact. All segment checks still apply, with no extra backend call for this correction.

The plugin makes one repair request for missing, empty, abnormally shortened, structurally invalid or conflicting prose records, including records with added ellipses. The request contains only unresolved IDs, and accepted translations remain fixed. When repairing added ellipses, the plugin indicates where it will restore inline code. If repair still adds a placeholder ellipsis at that edge and the source fragment has no ellipses, the plugin removes the extra punctuation and revalidates the prose. If every remaining record still fails for added ellipses and none of those source fragments contains one, Codex CLI makes one final schema-constrained repair within the original deadline. If all remaining records were rejected as too short, Codex CLI makes one more repair within the same deadline and applies the existing validation. It uses plain text for one fragment and schema-constrained output for multiple fragments. If that plain-text retry adds an ellipsis to a fragment with no ellipsis in its source, Codex CLI makes one schema-constrained repair within that deadline. Each translation is bounded to 512 prose records. If repair is incomplete, the entire original remains available with `TR_SEGMENT_INVALID` and expected, valid and unresolved counts. Reports use `reportVersion: 2` and add `segmentExpected`, `segmentObserved`, `segmentMissing`, `segmentDuplicate` and `segmentUnexpected`. `segmentUnresolvedIds` contains the zero-based IDs still unresolved. The optional `segmentRejected` object counts validation reasons for the final response, such as `empty`, `short`, `structure` and `ellipsis`. These checks reject emptied spans and collapsed structure but cannot establish semantic translation accuracy. Backend failures do not trigger repair. Question-format and response-boundary failures retain `TR_TEXT_INVALID`.

Reports contain only the code, backend, stage, available elapsed time, configured CLI deadline, HTTP status and exit code. They omit source/translated text, credentials, endpoint URLs, model names, executable paths, stderr and response bodies. Clipboard refusal or errors are reported accurately; the on-screen diagnostic summary remains available for manual copying. Reports stay in session memory, are never logged or uploaded automatically, and clear on retry. Classic native question dialogs cannot focus plugin buttons; copy their visible code/summary manually or use fullscreen. Include your plugin/Claude Code versions and reproduction steps when reporting an issue.

### API settings

Set Translation backend to `api`:

| Setting | Selection |
| --- | --- |
| API URL | Default GLM endpoint, or a manually entered complete `chat/completions` URL |
| Translation model | Default `glm-5.3-flash`, or a manual model ID |
| API Key source | Automatic credential lookup by default; manual mode uses only the native secure input value |
| API Key | Your translation service key, using native masking and secure storage |
| Reasoning effort | API only; defaults to `low`; `default` omits this request field |

Built-in endpoint: `https://open.bigmodel.cn/api/coding/paas/v4/chat/completions`. To use another service, choose manual input for both endpoint and model, then fill in their manual values. The endpoint must support OpenAI Chat Completions and return `choices[0].message.content`.

Automatic credential lookup checks the secure setting, `TRANSLATOR_API_KEY`, and then a `.env` file in the plugin directory. Prefer the native secure input and keep keys out of the repository. See the [integration guide](docs/integration.md) for further details (Chinese).

## 4. Daily use and output modes

After installation and configuration, run `claude` as usual and send a normal question. Input translation progress appears above the composer. Assistant replies stay original by default, with no output translation request until you press Translate; native question panels translate automatically. The selected block remains readable while queued or running and is replaced only when its complete translation is ready.

In fullscreen, click Translate beside a reply. In the classic terminal, use Translate above the composer: press `Ctrl+X`, then `Tab`, then `t`. Previous/Next (`p / n`) selects among available replies; the snippet identifies the target. This does not translate the whole transcript. Set **Display translation trigger** to `auto` to translate new replies automatically.

In `display-only` mode, choose **View original** after a reply has been translated, then choose **View translation** to switch back. In the classic terminal, focus the controls above the composer and press `v`. Use Previous/Next to choose the reply to review. Switching reuses the cached translation.

Select **`final`** to automatically translate only the last assistant reply when a main turn ends normally. Progress replies stay manual; question dialogs translate automatically and independently. If you submit followups while a turn runs, intermediate completions remain original until the followups have been translated, delivered and handled; only the newest final reply is translated. This uses the native completion event, not an inactivity timer. Interruptions, errors, truncation, subagent completion and restored history do not trigger final translation.

A new followup retires unfinished automatic translation of the earlier reply. Already-started backend requests may continue, but stale results cannot replace the text; submitting after translation starts can therefore produce two backend requests. Native queue cancellation has no per-item notification. If a cancelled submission leaves a pending handoff, the plugin conservatively keeps manual controls until pending work is handled or the session restarts.

You can scroll elsewhere during translation. Requested work and already-started translations continue when their reply leaves the viewport; scrolling back reuses the completed display cache. Automatic work that was neither requested nor started may be dropped offscreen. Cache limits still apply, with idle untranslated history reclaimed before completed results.

Up/Down input recall keeps the exact original you typed, while Claude still receives the translated prompt. This also applies to queued input and normal plugin hot reloads. Previously rewritten history entries are not restored.

After a new input is translated and successfully delivered, its conversation row shows the original above the translation, labeled `原文` and `译文`. The request body still uses only the translation; bilingual presentation adds nothing to model context or Up/Down recall. Identical wording is shown once, commands keep their native presentation, and pending queue previews remain original.

Bilingual echo reuses the completed input translation without another provider request. Its in-memory cache holds at most 128 rows and 2 MiB. Eviction, plugin reload, or session resume returns affected rows to native drawing without translating history again. Oversized or unmatched rows also keep native drawing.

Send text or screenshots while Claude is working. Screenshot prompts are translated before they enter Claude's native queue, and the images travel with the translated message. The chat echo can show both texts after delivery. Queue previews and Up-arrow recall use the translation for screenshot prompts and the original for text-only prompts. Followups containing documents or audio that need translation are accepted once the current turn finishes.

Before input translation, a local check examines the natural-language instructions. Confident matches to the prompt language pass through unchanged, without a translation API/Codex call or input progress card. For example, English input can go directly to an English prompt target; Claude's reply language still follows its separate setting. Code, paths and URLs do not influence detection. Mixed, uncertain or oversized input keeps the normal translation path.

For English and French prompt targets, ordinary input that comes back clearly untranslated in Chinese or Japanese is retried once from the original. A Codex CLI retry uses the remaining timeout budget. Only a validated translation reaches Claude. If it still fails the language check, the plugin reports `TR_INPUT_LANGUAGE`. Code, paths, and URLs are excluded from language detection.

| Mode | Interactive UI | Model history | `claude -p` |
| --- | --- | --- | --- |
| `display-only` (default) | Assistant replies follow `manual / final / auto`; question panels always translate automatically | Claude's original reply, English by default | Original reply; no output translation call |
| `conversation` | Translated text | Translated reply, visible to later model turns | Translated reply |

Reply language is requested through instructions; preserving the original response does not guarantee that every character generated by Claude is English. Display translation leaves saved conversation content unchanged. Use a new session when verifying the display mode.

Input translation failure stops submission. Display translation failure keeps the original response visible with an error and a retry button; the original also remains visible during retry. Code, paths, and URLs are protected and restored; code-only or incomplete-code visible blocks remain original. Commands, blank input, and input beginning with `! / #` bypass translation.

Assistants sometimes use Markdown fences to align instructions. In both `display-only` and `conversation`, the plugin looks for a sequence of prose steps numbered from 1 inside a closed fence with no language tag or with `text`, `txt` or `plaintext`. It translates the steps and indented explanations while retaining numbers, indentation and arrows. Diagrams, record formats, source code and ambiguous blocks stay intact. This rule applies only to assistant replies.

If the host changes the input structure so the prepared translation cannot be matched to its prompt, the plugin shows an error and sends Claude an English retry notice instead of the original text. If cancelling many queued prompts fills the pending limit, process the remaining queue or restart the session.

If the host refuses a followup rewrite, the plugin reports unconfirmed delivery and retains the pending handoff. In that case it cannot guarantee the host withheld the original; resend after the turn finishes, or restart the session if the problem persists.

Display translations are cached only in memory. Manual mode translates the selected visible block; restored history can also be translated explicitly. Scrolling, expanding and repainting never start manual translation. The cache holds at most 128 entries and 4 MiB. Manual entries may be evicted under pressure; revisiting an evicted translation shows the original until you press Translate again. In `auto`, only newly appended replies translate automatically; resumed/reloaded history remains original. CLAUDE.md, skills, tool results, and images are not automatically translated; see [context language boundaries](docs/context-language-boundaries.md) for details (Chinese).

Native choice dialogs (`AskUserQuestion`) are identified by their native event and always translate automatically in classic terminals and fullscreen, independently of `output_trigger=manual / final / auto`. A loading line appears above the dialog. Questions, tabs and option descriptions are translated; original option names remain selectable, with translated titles in their descriptions. Preview layouts receive a numbered translated choice guide below the question; code previews stay unchanged. Submitted choices are unchanged. New tab titles are limited to 12 characters. Longer original titles can remain intact, and the plugin keeps long snake_case identifiers local. Failure keeps the original dialog and diagnostics without retrying on redraw. Fullscreen offers retry/copy buttons; classic dialogs show manually copyable diagnostics. Once you start selecting or typing, Claude Code may freeze the presentation to preserve your input, so wait for translation if you need it before choosing. Native button text such as `Submit` and the host's own confirmation dialogs are outside the translation scope.

### Verify display-only behavior

1. Set prompt and Claude reply languages to English, output to Chinese, and mode to `display-only`.
2. Ask a normal question in a new session, press Translate, and wait for its Chinese translation in the UI.
3. Run `/export /tmp/interaction-translator-check.txt` in Claude and inspect the corresponding assistant reply in the exported text.

**Chinese in the interface and the original English reply in the export confirm that this reply's display and history are separate.** Both modes show progress cards, so a progress card alone does not identify the active mode.

## 5. Update, disable, and enable

Update from your system terminal:

```bash
claude plugin marketplace update claude-interaction-translator
claude plugin update interaction-translator@claude-interaction-translator
```

Fully exit and restart Claude Code after updating so it loads the new plugin code. After resuming a session, select the reply you want to translate again.

To disable temporarily or enable again, run the corresponding terminal command:

```bash
claude plugin disable interaction-translator@claude-interaction-translator
claude plugin enable interaction-translator@claude-interaction-translator
```

Inside Claude, you can also open `/plugin` → Installed → this plugin and choose Disable / Enable, then follow the reload prompt. Disabling stops future translation without rewriting existing history.

## 6. Uninstall

Run in your terminal:

```bash
claude plugin uninstall interaction-translator@claude-interaction-translator
```

Add `--keep-data` to preserve the native plugin data directory. For project or local installations, use the matching `--scope project` or `--scope local` from that project directory. Reload plugins or restart Claude afterward.

If you no longer need the marketplace, remove it separately:

```bash
claude plugin marketplace remove claude-interaction-translator
```

## 7. Load or install local source

```bash
git clone https://github.com/whiteCcinn/claude-interaction-translator.git
cd claude-interaction-translator
claude --plugin-dir ./plugins/interaction-translator
```

This development method loads the source for the current run only. Configure it inside the session using:

```text
/plugin configure interaction-translator@inline
```

For a persistent local-directory installation, run `claude plugin marketplace add ./` from the repository root, then install the complete marketplace plugin ID documented above. Choose either the local or GitHub source for a marketplace with this name. Inspect sources with `claude plugin marketplace list`, and avoid loading both an installed and a development copy.

See [CONTRIBUTING.md](CONTRIBUTING.md) for development checks and CI troubleshooting.

## 8. Troubleshooting

| Symptom | Action |
| --- | --- |
| Claude cannot find Codex | Check the launch environment's `PATH`, or enter an absolute executable path in the manual-value field |
| `TR_CLI_PROCESS` after removing a temporary worktree | Resume Claude from an existing repository directory. When the plugin detects a deleted session directory, it retries the launch from its own directory for a command on `PATH` or an absolute executable path |
| Translation is slow | Inspect the inherited CLI model and reasoning level; choose a translation model and `low / medium`, then compare timings |
| A configuration change has no effect | Verify the complete plugin ID, save, and reload or restart Claude |
| Text is translated twice | Check for simultaneous installed and `--plugin-dir` development copies |
| `claude -p` returns untranslated text | Default `display-only` preserves original output; select `conversation` explicitly for headless translation |

## License and maintenance

Maintainer: [whiteCcinn](https://github.com/whiteCcinn). Released under the [MIT License](LICENSE).

References: [Claude Code plugin installation](https://code.claude.com/docs/en/plugins/install) · [Mods API](https://code.claude.com/docs/en/plugins/mods/api) · [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive)
