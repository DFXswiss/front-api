#!/usr/bin/env node
// Architecture check of the shared core package.
//
// Usage: node scripts/check-architecture.js <dir> [<dir> ...] [--built <dir> [<dir> ...]]
//
// Scans every file below the given directories and fails (exit 1) when a file
//   - imports anything except relative paths and the allowedPackages of
//     architecture/denylist.json, or a module name that is no fixed string;
//     the TypeScript parser finds every import and export ... from,
//     import x = require(...), import(...) and require(...) call  (import)
//   - names require, module, eval, Function, globalThis or global, or
//     accesses a .constructor property, which load modules, run text as
//     code or reach the global object                             (dynamic_code)
//   - uses the process object, so it could read the environment  (environment)
//   - contains an internal name of architecture/denylist.json    (internal_name)
//   - names a forbidden business area of architecture/denylist.json (forbidden_word)
// Forbidden words match the start of an identifier part, case-insensitive:
// `amlRule`, `AML_CHECK` and `sanctionList` all hit; `sanctioned` hits as well.
// An allowedWords entry of the denylist lifts one word for one named file.
//
// Each *.js file below a --built directory (the tsc output) is parsed as well
// and fails when it imports or requires anything except relative paths and
// the allowedPackages, or uses require other than as such a call  (import).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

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

function parse(file, text) {
  const extension = path.extname(file).toLowerCase();
  const kind = ['.js', '.cjs', '.mjs'].includes(extension)
    ? ts.ScriptKind.JS
    : extension === '.tsx'
      ? ts.ScriptKind.TSX
      : extension === '.jsx'
        ? ts.ScriptKind.JSX
        : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

function isRequireCall(node) {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require';
}

// The module specifiers of a file as the TypeScript parser sees them, so
// spacing, comments and quotes cannot hide one: import and export ... from
// declarations, import x = require(...), import(...) (also in a type) and
// require(...) calls. A specifier that is no plain string (or template literal
// without ${) is a computed name: `specifier` is then null.
function moduleSpecifiers(sourceFile) {
  const found = [];
  const add = (node, expression) => {
    const fixed = expression !== undefined && ts.isStringLiteralLike(expression);
    found.push({ node, specifier: fixed ? expression.text : null });
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) add(node, node.moduleSpecifier);
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) add(node, node.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node, node.moduleReference.expression);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node, node.arguments.length === 1 ? node.arguments[0] : undefined);
    } else if (isRequireCall(node)) {
      add(node, node.arguments.length === 1 ? node.arguments[0] : undefined);
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      add(node, ts.isLiteralTypeNode(argument) ? argument.literal : undefined);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function isAllowedSpecifier(specifier) {
  return specifier.startsWith('./') || specifier.startsWith('../') || ALLOWED_PACKAGES.includes(specifier);
}

function lineOfNode(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function checkImports(file, text) {
  const sourceFile = parse(file, text);
  const problems = [];
  for (const { node, specifier } of moduleSpecifiers(sourceFile)) {
    if (specifier === null) {
      problems.push({ arm: 'import', line: lineOfNode(sourceFile, node), text: 'imports a computed module name' });
    } else if (!isAllowedSpecifier(specifier)) {
      problems.push({ arm: 'import', line: lineOfNode(sourceFile, node), text: `imports '${specifier}'` });
    }
  }
  return problems;
}

// The build output: tsc turns every import into require(...), so each
// require of a built file must be a call with one fixed, allowed name, and
// require must not appear in any other way.
function checkBuiltFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  const sourceFile = parse(file, text);
  const problems = checkImports(file, text).map((problem) => ({ ...problem, file }));
  const fixedCallees = new Set(
    moduleSpecifiers(sourceFile)
      .filter(({ node, specifier }) => isRequireCall(node) && specifier !== null)
      .map(({ node }) => node.expression),
  );
  const visit = (node) => {
    if (ts.isIdentifier(node) && node.text === 'require' && !fixedCallees.has(node)) {
      const call = node.parent;
      // A computed require(...) call is reported above already.
      if (!(call && isRequireCall(call) && call.expression === node)) {
        problems.push({ arm: 'import', line: lineOfNode(sourceFile, node), text: 'uses require other than as a call', file });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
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
  return [
    ...checkImports(file, text),
    ...checkDynamicCode(text),
    ...checkEnvironment(text),
    ...checkInternalNames(text),
    ...checkForbiddenWords(text, allowedWordsOf(file)),
  ].map((problem) => ({ ...problem, file }));
}

function main(args) {
  const builtAt = args.indexOf('--built');
  const dirs = builtAt === -1 ? args : args.slice(0, builtAt);
  const builtDirs = builtAt === -1 ? [] : args.slice(builtAt + 1);
  if (dirs.length === 0 || (builtAt !== -1 && builtDirs.length === 0)) {
    console.error('usage: check-architecture.js <dir> [<dir> ...] [--built <dir> [<dir> ...]]');
    return 2;
  }
  const files = dirs.flatMap((dir) => listFiles(dir));
  const builtFiles = builtDirs.flatMap((dir) => listFiles(dir)).filter((file) => file.endsWith('.js'));
  if (files.length === 0 || (builtAt !== -1 && builtFiles.length === 0)) {
    console.error('FAIL: no files to check');
    return 1;
  }
  const problems = [...files.flatMap((file) => checkFile(file)), ...builtFiles.flatMap((file) => checkBuiltFile(file))];
  for (const problem of problems) {
    console.error(`FAIL ${problem.arm}: ${problem.file}:${problem.line} ${problem.text}`);
  }
  if (problems.length > 0) return 1;
  const built = builtAt === -1 ? '' : `, ${builtFiles.length} built files`;
  console.log(`ok architecture: ${files.length} files${built}`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
