// Interactive, explicitly requested only. Never run from the default unit suite.
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const electron = require('electron');

if (process.platform !== 'win32') throw Error('Windows required');
const framework = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
execFileSync(path.join(framework, 'csc.exe'), [
  '/nologo',
  '/codepage:65001',
  '/target:exe',
  '/out:native/window-guide/target/BlankNotepad.exe',
  ...['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map(
    lib => '/reference:' + path.join(framework, 'WPF', lib + '.dll'),
  ),
  'tests/guide/BlankNotepad.cs',
], { stdio: 'inherit', windowsHide: true });

const env = { ...process.env };
delete env.GUIDE_FIXTURE;
delete env.NVIDIA_API_KEY;
execFileSync(electron, [path.join(__dirname, 'windows.cjs')], { stdio: 'inherit', env });
