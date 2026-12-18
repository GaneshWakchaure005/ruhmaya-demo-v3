import { cp, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const trees = ['client', 'server', 'scripts'];
const guides = {
  '.env.example': '.env.example',
  'README.md': 'server/src/brainer/README.md',
  'INTEGRATION.md': 'server/src/brainer/INTEGRATION.md'
};
const sourceFiles = { ...guides, 'package.json': 'package.json', 'package-lock.json': 'package-lock.json' };
const build = join(root, 'server/dist');
const runtimeBuild = ['index.js', 'brainer/index.js', 'brainer/index.d.ts', 'brainer/embed.js', 'brainer/embed.d.ts', 'client/index.html'];
const generated = new Set(['node_modules', 'dist', 'coverage', 'graphify-out']);
const privateFiles = new Set(['.pem', '.key', '.p12', '.pfx', '.log']);

async function sourceEntry(path) {
  const name = basename(path);
  if ((name.startsWith('.') && !['.env.example', '.gitignore'].includes(name))
      || generated.has(name) || privateFiles.has(extname(name).toLowerCase())) return false;
  return !(await lstat(path)).isSymbolicLink();
}

const args = process.argv.slice(2);
const dropIn = args[0] === '--drop-in';
const [destination, extra] = dropIn ? args.slice(1) : args;
let createdTarget;
try {
  if (!destination || extra || destination.startsWith('--')) {
    throw new Error('Provide a destination with npm run copy or npm run copy:drop-in');
  }
  const target = resolve(process.env.INIT_CWD ?? process.cwd(), destination);
  const first = relative(root, target).split(sep)[0];
  if (trees.includes(first) || generated.has(first)) throw new Error('Choose a destination outside the source and build directories');

  if (dropIn) {
    for (const file of runtimeBuild) {
      const artifact = await lstat(join(build, file)).catch(() => undefined);
      if (!artifact?.isFile()) throw new Error('Build the SDK and console before copying the runtime');
    }
  }
  await mkdir(dirname(target), { recursive: true });
  await mkdir(target);
  createdTarget = target;
  const files = { ...(dropIn ? guides : sourceFiles), '.gitignore': '.gitignore' };
  for (const [file, location] of Object.entries(files)) {
    const source = join(root, location);
    if (!(await lstat(source)).isFile()) throw new Error('Expected a regular source file for ' + file);
    await cp(source, join(target, file));
  }
  if (dropIn) {
    const { name, version, type, engines, exports } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    const { dependencies } = JSON.parse(await readFile(join(root, 'server/package.json'), 'utf8'));
    const storage = join(root, 'server/src/r2store');
    const { dependencies: storageDependencies } = JSON.parse(await readFile(join(storage, 'package.json'), 'utf8'));
    delete dependencies.r2store;
    const runtimeExports = Object.fromEntries(Object.entries(exports).map(([name, conditions]) => [
      name,
      Object.fromEntries(Object.entries(conditions).map(([condition, path]) => [condition, path.replace('./server/dist/', './runtime/')]))
    ]));
    const manifest = {
      name, version, private: true, type, engines,
      dependencies: { ...dependencies, ...storageDependencies },
      imports: { '#r2store': './runtime/r2store/index.js' },
      exports: runtimeExports,
      files: ['runtime', ...Object.keys(guides)],
      scripts: { start: 'node --env-file-if-exists=.env runtime/index.js' }
    };
    await cp(build, join(target, 'runtime'), { recursive: true, filter: path => path === build || sourceEntry(path) });
    await cp(storage, join(target, 'runtime/r2store'), {
      recursive: true,
      filter: async path => await sourceEntry(path) && ((await lstat(path)).isDirectory() || path.endsWith('.js'))
    });
    await writeFile(join(target, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  } else {
    for (const tree of trees) await cp(join(root, tree), join(target, tree), { recursive: true, filter: sourceEntry });
  }
  console.log('Copied Brainer ' + (dropIn ? 'runtime' : 'source') + ' to ' + target);
} catch (error) {
  console.error(error.code === 'EEXIST' ? 'The destination already exists. Choose a new folder.' : error.message);
  if (createdTarget) {
    await rm(createdTarget, { recursive: true, force: true }).catch(cleanupError => {
      console.error('Could not remove the incomplete copy at ' + createdTarget + ': ' + cleanupError.message);
    });
  }
  process.exitCode = 1;
}
