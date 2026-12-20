'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const manifest = require('../package.json');

function fixture(configureHost = () => {}) {
  const actions = new Map(), problems = new Map(), tools = new Map(), state = {};
  const root = path.resolve('example-workspace');
  const uri = name => ({ scheme: 'file', path: name, toString: () => name });
  function document(name, text) {
    const parts = text.split('\n');
    return { fileName: path.join(root, name), uri: uri(name), getText: () => text,
      lineAt: i => ({ range: { line: i, end: text.length } }),
      offsetAt: end => end, lineCount: parts.length };
  }
  const map = document('map.csv', '/private,/more\n/more,/private');
  const old = document('old.txt', '/private\n/unchanged');
  const api = {
    commands: { registerCommand: (key, fn) => actions.set(key, fn) },
    languages: { createDiagnosticCollection: () => problems },
    DiagnosticSeverity: { Error: 0, Warning: 1 },
    Diagnostic: class { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } },
    lm: { registerTool: (key, tool) => tools.set(key, tool) },
    LanguageModelTextPart: class { constructor(value) { this.value = value; } },
    LanguageModelToolResult: class { constructor(content) { this.content = content; } },
    CancellationError: class extends Error {},
    Uri: { joinPath: (_, dir, file) => path.join(__dirname, '..', dir, file) },
    ViewColumn: { Beside: 2 },
    workspace: {
      isTrusted: true, textDocuments: [map], getWorkspaceFolder: () => root,
      onDidChangeTextDocument: fn => { state.change = fn; },
      onDidCloseTextDocument: fn => { state.close = fn; },
      fs: { stat: () => ({ size: 42 }), readFile: file => new Uint8Array(fs.readFileSync(file)) },
      openTextDocument: arg => arg.content ? { ...document('untitled', arg.content), uri: { scheme: 'untitled' } } : old
    },
    window: {
      activeTextEditor: { document: map }, showOpenDialog: () => [old.uri],
      showTextDocument: doc => { api.window.activeTextEditor = { document: doc }; },
      showErrorMessage: error => assert.fail(error),
      showWarningMessage: (value, action) => { state.summary = value; state.action = action; },
      showInformationMessage: value => { state.summary = value; }
    }
  };
  configureHost(api);
  const context = { module: {}, Buffer,
    require: id => id === 'vscode' ? api : id === './audit' ? require('../src/audit') : require(id) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', manifest.main), 'utf8'), context);
  context.module.exports.activate({ subscriptions: [], extensionUri: {} });
  return { actions, problems, tools, state, api, map, old };
}

test('all declared commands work with the test host and clear stale diagnostics', async () => {
  const { actions, problems, state, map, old } = fixture();
  assert.deepEqual([...actions.keys()].sort(), manifest.contributes.commands.map(c => c.command).sort());
  await actions.get('aeoInspector.check')();
  assert.equal(problems.get(map.uri).length, 2);
  await actions.get('aeoInspector.coverage')();
  assert.equal(problems.get(old.uri).length, 2);
  state.change({ document: map, contentChanges: [{}] });
  assert.equal(problems.size, 0);
  await actions.get('aeoInspector.example')();
  await actions.get('aeoInspector.check')();
  assert.match(state.summary, /11 rows .*5 direct routes .*4 errors .*4 warnings/);
});
test('all editor commands still work without the optional agent API', async () => {
  for (const configureHost of [
    api => { delete api.lm; },
    api => { delete api.lm.registerTool; },
    api => { delete api.LanguageModelToolResult; },
    api => { delete api.LanguageModelTextPart; }
  ]) {
    const { actions, tools, problems, old, state } = fixture(configureHost);
    assert.equal(tools.size, 0);
    await actions.get('aeoInspector.coverage')();
    assert.equal(problems.get(old.uri).length, 2);
    await actions.get('aeoInspector.example')();
    await actions.get('aeoInspector.check')();
    assert.match(state.summary, /11 rows .*5 direct routes .*4 errors .*4 warnings/);
  }
});
test('coverage warns about broken map rows even when the old list is fully covered', async () => {
  const { actions, map, old, state } = fixture();
  map.getText = () => '/a,/b\n/broken,';
  old.getText = () => '/a';
  await actions.get('aeoInspector.coverage')();
  assert.match(state.summary, /Map: 1 error,.*0 uncovered.*Total .*1 error/);
  assert.equal(state.action, 'View Problems');
});
test('agent tool requires the explicit open file, asks for confirmation and omits URL text', async () => {
  const { api, tools, map } = fixture();
  const tool = tools.get(manifest.contributes.languageModelTools[0].name);
  const input = { filePath: map.fileName };
  assert.ok(tool.prepareInvocation({ input }).confirmationMessages);
  const text = (await tool.invoke({ input }, {})).content[0].value;
  assert.deepEqual(JSON.parse(text).counts, { loop: 2 });
  assert.doesNotMatch(text, /private|more|map\.csv/);
  assert.throws(() => tool.invoke({ input }, { isCancellationRequested: true }));
  for (const filePath of ['map.csv', path.resolve('secret.csv'), '//share/file.csv', '../secrets']) {
    assert.throws(() => tool.prepareInvocation({ input: { filePath } }), /trusted/);
  }
  api.workspace.getWorkspaceFolder = () => undefined;
  assert.throws(() => tool.prepareInvocation({ input }), /trusted/);
  api.workspace.isTrusted = false;
  assert.match(tool.invoke({ input }, {}).content[0].value, /trusted/);
});
