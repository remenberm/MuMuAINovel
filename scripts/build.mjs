import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const pythonDir = path.join(dist, 'python');
const runtimeDir = path.join(dist, 'runtime');

// Standalone CPython 3.12 (python-build-standalone, stripped), so the service
// runs with the same interpreter the image targets regardless of the host.
const PYTHON_TARBALL =
  'https://github.com/astral-sh/python-build-standalone/releases/download/20261124/' +
  'cpython-3.12.16%2B20261124-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz';
const runtimeCache = path.join(root, '.python-build', 'stripped', 'python');

const MODEL_NAME = 'paraphrase-multilingual-MiniLM-L12-v2';
const MODEL_FILES = ['model.onnx', 'tokenizer.json', 'embedding_config.json'];
const MODEL_ONNX_BYTES = 470236255; // size of model.onnx the app verifies
const modelCache = path.join(root, '.cache', 'onnx-model', MODEL_NAME);
const modelOut = path.join(dist, 'embedding', 'onnx', MODEL_NAME);

function run(command, args, opts = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: root, ...opts });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`);
  }
}

// Replace every symlink in the tree with a real copy (or drop it when broken):
// the assembled build tree must not contain any symlink.
function replaceSymlinks(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      let target;
      try {
        target = realpathSync(child);
      } catch {
        rmSync(child);
        continue;
      }
      rmSync(child);
      cpSync(target, child, { recursive: true });
      if (statSync(child).isDirectory()) {
        replaceSymlinks(child);
      }
    } else if (entry.isDirectory()) {
      replaceSymlinks(child);
    }
  }
}

function ensureCachedRuntime() {  if (existsSync(path.join(runtimeCache, 'bin', 'python3'))) return;
  console.log('Downloading standalone Python 3.12 runtime...');
  const cacheDir = path.join(root, '.python-build', 'stripped');
  rmSync(cacheDir, { recursive: true, force: true });
  mkdirSync(cacheDir, { recursive: true });
  run('curl', ['-sSL', '-o', path.join(cacheDir, 'python.tar.gz'), PYTHON_TARBALL]);
  run('tar', ['xzf', path.join(cacheDir, 'python.tar.gz'), '-C', cacheDir]);
}

function hasModel(dir) {
  if (!MODEL_FILES.every((name) => existsSync(path.join(dir, name)))) return false;
  return statSync(path.join(dir, 'model.onnx')).size === MODEL_ONNX_BYTES;
}

function ensureCachedModel() {
  if (hasModel(modelCache)) return;
  console.log('Downloading ONNX embedding model...');
  // Runs the app's own downloader, which verifies sizes and SHA256 checksums.
  run('python3', ['-c',
    'from app.services.onnx_embedding import download_model; print(download_model())',
  ], {
    cwd: dist,
    env: {
      ...process.env,
      PYTHONPATH: pythonDir,
      ONNX_EMBEDDING_MODEL_DIR: modelCache,
    },
  });
  if (!hasModel(modelCache)) {
    throw new Error('embedding model download did not produce a complete model');
  }
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

// Frontend build (tsc -b && vite build), output lands in backend/static.
run('npm', ['run', 'build'], { cwd: path.join(root, 'frontend') });

// Backend code, migrations and the built frontend, laid out as the Docker image's /app.
cpSync(path.join(root, 'backend', 'app'), path.join(dist, 'app'), { recursive: true });
cpSync(path.join(root, 'backend', 'alembic'), path.join(dist, 'alembic'), { recursive: true });
cpSync(path.join(root, 'backend', 'alembic-postgres.ini'), path.join(dist, 'alembic.ini'));
cpSync(path.join(root, 'backend', 'static'), path.join(dist, 'static'), { recursive: true });

// Service declaration and server entry.
cpSync(path.join(root, 'service.mjs'), path.join(dist, 'service.mjs'));
cpSync(path.join(root, 'server.mjs'), path.join(dist, 'server.mjs'));

// Python interpreter and dependencies, vendored into the build output.
// The copy dereferences symlinks: the assembled build tree must not contain any.
ensureCachedRuntime();
cpSync(runtimeCache, runtimeDir, { recursive: true, dereference: true });
replaceSymlinks(dist);
rmSync(path.join(runtimeDir, 'lib', 'python3.12', 'test'), { recursive: true, force: true });
rmSync(path.join(runtimeDir, 'lib', 'python3.12', 'idlelib'), { recursive: true, force: true });
rmSync(path.join(runtimeDir, 'lib', 'python3.12', 'turtledemo'), { recursive: true, force: true });
rmSync(path.join(runtimeDir, 'lib', 'python3.12', 'tkinter'), { recursive: true, force: true });
// Drop dangling symlinks the dereferencing copy kept (e.g. terminfo links):
// the assembled build tree must not contain any symlink.
run('find', [runtimeDir, dist, '-type', 'l', '-exec', 'sh', '-c',
  'test -e "$1" || rm -f "$1"', '_', '{}', '+']);

const pip = path.join(runtimeDir, 'bin', 'python3');
run(pip, ['-m', 'pip', 'install', '--target', pythonDir,
  '-r', path.join(root, 'backend', 'requirements.txt')]);

// The ONNX embedding model ships in the build output so the app never
// downloads it at boot.
ensureCachedModel();
mkdirSync(path.join(dist, 'embedding', 'onnx'), { recursive: true });
cpSync(modelCache, modelOut, { recursive: true });

console.log('Build complete: dist/');
