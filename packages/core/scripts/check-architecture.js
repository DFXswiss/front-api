#!/usr/bin/env node
// Architecture check of the shared core package.
//
// Usage: node scripts/check-architecture.js <dir> [<dir> ...]
//
// Scans every file below the given directories and fails (exit 1) when a file
//   - imports anything except relative paths and the allowedPackages of
//     architecture/denylist.json                                   (import)
//   - names require, module, eval, Function, globalThis or global, or
//     accesses a .constructor property, which load modules, run text as
//     code or reach the global object                             (dynamic_code)
//   - uses the process object, so it could read the environment  (environment)
//   - contains an internal name of architecture/denylist.json    (internal_name)
//   - names a forbidden business area of architecture/denylist.json (forbidden_word)
// Forbidden words match the start of an identifier part, case-insensitive:
// `amlRule`, `AML_CHECK` and `sanctionList` all hit; `sanctioned` hits as well.
// An allowedWords entry of the denylist lifts one word for one named file.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const packageRoot = path.join(__dirname, '..');
const denylist = JSON.parse(fs.readFileSync(path.join(packageRoot, 'architecture', 'denylist.json'), 'utf8'));
const ALLOWED_PACKAGES = denylist.allowedPackages;

// The forbidden words a file may name: only the named entries of the
// denylist, each for exactly one file of the package.
function allowedWordsOf(file) {
  const relative = path.relative(packageRoot, path.resolve(file)).split(path.sep).join('/');
  return denylist.allowedWords.filter((entry) => entry.file === relative).map((entry) => entry.word);
}

function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full);
    return [full];
  });
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function checkImports(text) {
  const problems = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?['"`]([^'"`]+)['"`]/g,
    /\brequire\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g,
    /\bimport\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const specifier = match[1];
      const isRelative = specifier.startsWith('./') || specifier.startsWith('../');
      const isAllowedPackage = ALLOWED_PACKAGES.includes(specifier);
      if (!isRelative && !isAllowedPackage) {
        problems.push({ arm: 'import', line: lineOf(text, match.index), text: `imports '${specifier}'` });
      }
    }
  }
  // A require or a dynamic import of a computed name cannot be checked: only a
  // quoted string or a template literal without ${ is a fixed name.
  for (const match of text.matchAll(/\b(?:require|import)\s*\(\s*(?!['"]|`[^`$]*`)/g)) {
    problems.push({ arm: 'import', line: lineOf(text, match.index), text: 'imports a computed module name' });
  }
  // A static import or export with a template-literal specifier that holds ${.
  for (const match of text.matchAll(/\b(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?`[^`]*\$\{/g)) {
    problems.push({ arm: 'import', line: lineOf(text, match.index), text: 'imports a computed module name' });
  }
  return problems;
}

// Names that load modules, run text as code or reach the global object, so a
// file could import or read the environment around the rules above. Each use
// counts, also as an alias (`const r = require`) or a property of something.
const DYNAMIC_CODE_NAMES = ['require', 'module', 'eval', 'Function', 'globalThis', 'global'];

function checkDynamicCode(text) {
  const problems = [];
  const pattern = new RegExp(`(?<![A-Za-z0-9_$])(${DYNAMIC_CODE_NAMES.join('|')})(?![A-Za-z0-9_$])`, 'g');
  for (const match of text.matchAll(pattern)) {
    problems.push({ arm: 'dynamic_code', line: lineOf(text, match.index), text: `uses '${match[1]}'` });
  }
  // Every function's constructor is Function: `(() => 0).constructor('code')`
  // and `[].constructor.constructor('code')` run text as code.
  for (const match of text.matchAll(/\.\s*constructor\b|\[\s*['"`]constructor['"`]\s*\]/g)) {
    problems.push({ arm: 'dynamic_code', line: lineOf(text, match.index), text: 'accesses a constructor property' });
  }
  return problems;
}

function checkEnvironment(text) {
  const problems = [];
  // Any use of the process object counts: process.env, process['env'] and
  // `const { env } = process` all read the environment.
  for (const match of text.matchAll(/\bprocess\b/g)) {
    problems.push({ arm: 'environment', line: lineOf(text, match.index), text: 'uses the process object (environment)' });
  }
  return problems;
}

function checkInternalNames(text) {
  const problems = [];
  for (const entry of denylist.internalNames) {
    for (const match of text.matchAll(new RegExp(entry.pattern, 'gi'))) {
      problems.push({ arm: 'internal_name', line: lineOf(text, match.index), text: entry.reason });
    }
  }
  return problems;
}

function identifierParts(word) {
  return word
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part !== '')
    .map((part) => part.toLowerCase());
}

function checkForbiddenWords(text, allowedWords) {
  const problems = [];
  const forbiddenWords = denylist.forbiddenWords.filter((word) => !allowedWords.includes(word));
  for (const match of text.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*/g)) {
    for (const part of identifierParts(match[0])) {
      const word = forbiddenWords.find((forbidden) => part.startsWith(forbidden));
      if (word !== undefined) {
        problems.push({ arm: 'forbidden_word', line: lineOf(text, match.index), text: `names '${word}' (${match[0]})` });
      }
    }
  }
  return problems;
}

function checkFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  return [...checkImports(text), ...checkDynamicCode(text), ...checkEnvironment(text),...checkInternalNames(text), ...checkForbiddenWords(text, allowedWordsOf(file))].map(
    (problem) => ({ ...problem, file }),
  );
}

function main(dirs) {
  if (dirs.length === 0) {
    console.error('usage: check-architecture.js <dir> [<dir> ...]');
    return 2;
  }
  const files = dirs.flatMap((dir) => listFiles(dir));
  if (files.length === 0) {
    console.error('FAIL: no files to check');
    return 1;
  }
  const problems = files.flatMap((file) => checkFile(file));
  for (const problem of problems) {
    console.error(`FAIL ${problem.arm}: ${problem.file}:${problem.line} ${problem.text}`);
  }
  if (problems.length > 0) return 1;
  console.log(`ok architecture: ${files.length} files`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
