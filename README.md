# AEO Inspector – Redirect Map Checker

Before a website relaunch, find where a visitor or crawler could end up on a loop, an unexpected homepage or a dead end in your redirect plan. Check a CSV in VS Code or VSCodium, fix the flagged lines, and compare the map with an old URL list.

**Runs locally.** No signup, API key, external requests, AI model or paid plan is required for the editor commands.

## Try a sample in one minute

1. Use a desktop editor supporting the VS Code 1.101 API or newer. In a trusted local workspace, open the Command Palette with **Ctrl+Shift+P** or **Cmd+Shift+P**.
2. Choose **AEO Inspector: Open Example Redirect Map**. This opens a disposable, fictional copy.
3. Run **AEO Inspector: Check Redirect Map**. Choose **View Problems** to jump to a flagged row, or open the Problems panel.
4. Expect 11 rows, 5 direct routes, 4 errors and 4 warnings. Change the destination on line 3 to `/services/heating` and rerun. That removes a hop through line 4.

## Check a client migration

Open a local UTF-8 `.csv` file. Put the old URL in column 1 and the destination in column 2. Extra columns are ignored. The header is optional.

```csv
source,destination
/consult,/services/consulting
/old-event,/events
/shop,"/catalog?types=shoes,bags"
```

Right-click in the CSV editor and choose **AEO Inspector: Check Redirect Map**, or use the Command Palette. It checks the current text, including unsaved edits. Results clear on edits and when you close the file. Run the command again after changes.

| Finding | What to do |
| --- | --- |
| Loop or self-redirect | Pick a destination outside the cycle. Follow the line numbers to find its rules. |
| Conflicting targets | Select one destination for each old URL. Check upstream rules as well. |
| Missing or invalid destination | Fill in the second column, or document where the page was retired. |
| Chain | Link the original URL directly to its final replacement. |
| Repeated source and target | Keep one copy of the rule. |
| Three or more pages sent to a single homepage | Check whether each source has a more relevant replacement. |
| Uncovered old URL | Verify the page stays at its current URL, add a mapping, or confirm retirement. |

**Coverage check.** With the CSV active, choose **AEO Inspector: Check Redirect Coverage Against Old URLs**. Select a local UTF-8 `.txt` file with one old URL per line, without a header. A second editor opens with any gaps flagged. The list can include unchanged pages, so review each warning. The [sample files](https://github.com/dario933/aeo-inspector-redirects/tree/main/examples) illustrate both formats.

## Optional agent tool

Chat integration requires an editor with the VS Code language model tool API and a compatible chat provider. All three editor commands work without chat.

Open the saved CSV in a trusted workspace. In VS Code chat with tools enabled, reference **#aeoRedirects** and name the open file. For example, “Use #aeoRedirects on the open migration.csv. Which lines lead into a loop?” The agent must pass the exact absolute path of an open workspace CSV. The tool requests confirmation, runs the check in memory and returns counts, line numbers and repair guidance. The result omits URL text. The chat provider can receive the file path and conversation context, and its normal plan or quota applies. For a local-only workflow, use the editor commands and keep client data out of chat.

## What the numbers mean

- A **direct route** is a distinct valid source whose target has no further valid rule in the map. A route can be direct and still merit a homepage warning. Coverage includes resolvable chains, and excludes loops and conflicting routes.
- Use root-relative paths or full HTTP(S) URLs. If a single origin appears, it also applies to the paths. Use full URLs throughout when changing origins. For a path-only map, use paths in the old URL list too.
- Standard URL parsing normalizes hosts, default ports and dot segments. Path case, trailing slashes and query strings matter. Target fragments are ignored for routing. Source fragments, credentials, bare relative paths and raw spaces in URLs are invalid.
- Use literal URLs, one physical line per record, with standard comma separation and double quotes. No wildcard, regular expression, redirect status or server configuration evaluation. Up to 2 MiB, 20,000 rows and 64 columns per file. The editor shows up to 300 findings and chat shows up to 30, with full counts.
- This checks a plan. Separately verify deployed responses, status codes, indexing and business intent before signing off a migration.

For a separate, optional review of a public site, see the [AEO Inspector agency assessment](https://aeoinspector.com/for-agencies?utm_source=placement-1972).

## Development and support

With Node.js 22 or newer, run `npm test`. There are no runtime npm dependencies. To build the extension with the official VS Code packaging utility, run `npx @vscode/vsce package --no-dependencies` at the repository root.

Read the [privacy policy](https://github.com/dario933/aeo-inspector-redirects/blob/main/PRIVACY.md). Report problems in [GitHub Issues](https://github.com/dario933/aeo-inspector-redirects/issues) with fictional examples only. Released under the MIT license by Orion CMD LLC.
