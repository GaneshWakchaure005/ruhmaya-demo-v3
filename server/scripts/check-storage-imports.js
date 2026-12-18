import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const storage = resolve(root, 'src/r2store');
const entry = resolve(storage, 'index.js');
const storageTests = resolve(root, 'test/r2store');
const skipped = new Set(['node_modules', 'coverage', 'dist', 'build', 'graphify-out']);
const extensions = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx']);
const violations = [];

function insideStorage(file) {
  const path = relative(storage, file);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

function specifier(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier;
  }
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return node.moduleReference.expression;
  }
  if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
    return node.arguments[0];
  }
}

function inspect(node, tree, file) {
  const spec = specifier(node);
  if (spec && ts.isStringLiteralLike(spec)) {
    const source = spec.text;
    const providerImport = /^(?:@aws-sdk\/|aws-sdk(?:\/|$))/.test(source);
    const path = source.split(/[?#]/, 1)[0];
    const target = path.startsWith('.') || isAbsolute(path) ? resolve(dirname(file), path) : undefined;
    const privateImport = target && insideStorage(target) && target !== entry;
    if (providerImport || privateImport) {
      const { line } = tree.getLineAndCharacterOfPosition(node.getStart(tree));
      violations.push(relative(root, file) + ':' + (line + 1) + ' must use the public storage module.');
    }
  }
  ts.forEachChild(node, child => inspect(child, tree, file));
}

async function scan(dir) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.name.startsWith('.') || skipped.has(item.name)) continue;
    const path = resolve(dir, item.name);
    if (insideStorage(path) || path === storageTests) continue;
    if (item.isDirectory()) await scan(path);
    else if (item.isFile() && extensions.has(extname(path))) {
      const tree = ts.createSourceFile(path, await readFile(path, 'utf8'), ts.ScriptTarget.Latest);
      inspect(tree, tree, path);
    }
  }
}

await scan(root);
if (violations.length) {
  console.error(violations.join('\n'));
  process.exitCode = 1;
}
