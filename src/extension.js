'use strict';

const path = require('node:path');
const vscode = require('vscode');
const { audit, coverage, MAX_BYTES } = require('./audit');

const TOOL = 'aeo_inspector_check_redirects';
const commandPrefix = 'aeoInspector.';
const examples = new WeakSet();

const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');

function content(doc) {
  if (doc.offsetAt(doc.lineAt(doc.lineCount - 1).range.end) > MAX_BYTES) throw new Error('Choose a file of 2 MiB or less.');
  return doc.getText();
}

function activeCsv() {
  const doc = vscode.window.activeTextEditor?.document;
  if (!doc || (!examples.has(doc) && (doc.uri.scheme !== 'file' || doc.uri.authority || !/\.csv$/i.test(doc.fileName)))) {
    throw new Error('Open a local CSV redirect map and run the command in its editor.');
  }
  return doc;
}

// Work from an existing buffer only. No path expansion, filesystem reads or discovery.
function agentCsv(input) {
  const file = input?.filePath;
  if (vscode.workspace.isTrusted && typeof file === 'string' && path.isAbsolute(file) &&
      !/^[\\/]{2}|[\x00-\x1f]/.test(file) && /\.csv$/i.test(file) && !file.split(/[\\/]/).includes('..')) {
    const doc = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && !d.uri.authority &&
      d.fileName === file && vscode.workspace.getWorkspaceFolder(d.uri));
    if (doc) return doc;
  }
  throw new Error('Specify the exact absolute path of an open CSV in a trusted local workspace.');
}

function agentTool() {
  return {
    prepareInvocation({ input }) {
      const doc = agentCsv(input);
      return {
        invocationMessage: 'Checking redirect rows locally',
        confirmationMessages: {
          title: 'Check open redirect map?',
          message: 'Read the current editor contents of ' + doc.fileName +
            ' including unsaved changes. Share counts, line numbers and repair guidance with chat. No URL text is returned.'
        }
      };
    },
    invoke({ input }, token) {
      if (token.isCancellationRequested) throw new vscode.CancellationError();
      let response;
      try {
        const { records, direct, errors, warnings, counts, findings } = audit(content(agentCsv(input)));
        response = { records, direct, errors, warnings, counts,
          findings: findings.slice(0, 30), omitted: errors + warnings - Math.min(30, findings.length) };
      } catch (error) {
        response = { error: error.message };
      }
      return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(response))]);
    }
  };
}

function activate(context) {
  const diagnostics = vscode.languages.createDiagnosticCollection('aeoInspectorRedirects');
  const dependencies = new Map();
  const subscriptions = context.subscriptions;

  function invalidate(doc) {
    const key = doc.uri.toString();
    diagnostics.delete(doc.uri);
    dependencies.delete(key);
    for (const [oldKey, pair] of dependencies) {
      if (pair.source === key) {
        diagnostics.delete(pair.target);
        dependencies.delete(oldKey);
      }
    }
  }
  subscriptions.push(diagnostics, vscode.workspace.onDidChangeTextDocument(event => {
    if (event.contentChanges.length) invalidate(event.document);
  }), vscode.workspace.onDidCloseTextDocument(invalidate));

  // Some compatible editors expose only part of the chat tool API.
  if (typeof vscode.lm?.registerTool === 'function' &&
      typeof vscode.LanguageModelToolResult === 'function' &&
      typeof vscode.LanguageModelTextPart === 'function') {
    subscriptions.push(vscode.lm.registerTool(TOOL, agentTool()));
  }

  function publish(doc, result) {
    diagnostics.set(doc.uri, result.findings.map(({ line, kind, message, severity }) => {
      const range = doc.lineAt(line - 1).range;
      const level = severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
      const d = new vscode.Diagnostic(range, message, level);
      d.source = 'AEO Inspector';
      d.code = kind;
      return d;
    }));
  }

  async function summary(label, result) {
    const message = label + ' · ' + count(result.errors, 'error') + ' · ' + count(result.warnings, 'warning') +
      (result.omitted ? ' · ' + result.omitted + ' additional findings hidden' : '');
    if (!result.errors && !result.warnings) return vscode.window.showInformationMessage(message);
    const choice = await vscode.window.showWarningMessage(message, 'View Problems');
    if (choice === 'View Problems') await vscode.commands.executeCommand('workbench.actions.view.problems');
  }

  function command(id, run) {
    subscriptions.push(vscode.commands.registerCommand(commandPrefix + id, async () => {
      try { await run(); }
      catch (error) { await vscode.window.showErrorMessage('AEO Inspector · ' + error.message); }
    }));
  }

  command('example', async () => {
    const uri = vscode.Uri.joinPath(context.extensionUri, 'examples', 'migration.csv');
    const text = await vscode.workspace.fs.readFile(uri);
    const doc = await vscode.workspace.openTextDocument({ language: 'plaintext', content: Buffer.from(text).toString('utf8') });
    examples.add(doc);
    await vscode.window.showTextDocument(doc, { preview: false });
  });

  command('check', async () => {
    const doc = activeCsv();
    const map = audit(content(doc));
    publish(doc, map);
    await summary(count(map.records, 'row') + ' · ' + count(map.direct, 'direct route'), map);
  });

  command('coverage', async () => {
    const doc = activeCsv();
    const chosen = await vscode.window.showOpenDialog({
      title: 'Old URLs, one per line', canSelectMany: false, filters: { 'Old URL list': ['txt'] }
    });
    if (!chosen?.length) return;
    const uri = chosen[0];
    if (uri.scheme !== 'file' || uri.authority || !/\.txt$/i.test(uri.path) ||
        (await vscode.workspace.fs.stat(uri)).size > MAX_BYTES) {
      throw new Error('Choose a local .txt list of 2 MiB or less.');
    }
    const baseline = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(baseline, { preview: false, viewColumn: vscode.ViewColumn.Beside });
    if (doc.isClosed) throw new Error('Reopen the redirect map before checking coverage.');
    const map = audit(content(doc));
    const review = coverage(map, content(baseline));
    publish(doc, map);
    publish(baseline, review);
    dependencies.set(uri.toString(), { source: doc.uri.toString(), target: uri });
    const label = 'Map: ' + count(map.errors, 'error') + ', ' + count(map.warnings, 'warning') + ' · Old list: ' +
      count(review.records, 'URL') + ', ' + review.errors + ' invalid, ' + (review.counts.uncovered || 0) + ' uncovered · Total';
    await summary(label, {
      errors: map.errors + review.errors, warnings: map.warnings + review.warnings, omitted: map.omitted + review.omitted
    });
  });
}

module.exports = { activate };
