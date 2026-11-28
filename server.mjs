import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import service from './service.mjs';

const { db } = service.load();
const input = service.input();
const port = service.port();

const here = path.dirname(fileURLToPath(import.meta.url));
const pythonPackages = path.join(here, 'python');
const vendoredPython = path.join(here, 'runtime', 'bin', 'python3');
const pythonBin = existsSync(vendoredPython) ? vendoredPython : 'python3';

// The database URL comes from the service's declared dependency. SQLAlchemy's
// asyncpg driver needs the postgresql+asyncpg:// scheme, and libpq-style
// sslmode/sslrootcert query parameters must be translated to asyncpg's own.
function toSqlAlchemyUrl(raw) {
  const url = new URL(raw);
  const query = new URLSearchParams();
  for (const [key, value] of new URLSearchParams(url.search)) {
    if (key === 'sslmode') {
      // asyncpg defaults to its "prefer" mode, which hangs against a local
      // non-SSL Postgres; make the requested mode explicit.
      query.set('ssl', value === 'disable' ? 'disable' : value === 'prefer' ? 'require' : value);
    } else if (key === 'sslrootcert') {
      query.set('ssl_ca', value);
    } else {
      query.set(key, value);
    }
  }
  const auth = url.username
    ? `${encodeURIComponent(url.username)}:${encodeURIComponent(url.password)}@`
    : '';
  const host = url.hostname.includes(':') ? `[${url.hostname}]` : url.hostname;
  const port = url.port ? `:${url.port}` : '';
  const qs = query.toString();
  return `postgresql+asyncpg://${auth}${host}${port}${url.pathname}${qs ? `?${qs}` : ''}`;
}

const databaseUrl = toSqlAlchemyUrl(db.url);
console.log(`[app] db url scheme: ${db.url.replace(/\/\/[^@]*@/, '//***@')}`);

const childEnv = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  SESSION_SECRET_KEY: input.sessionSecret.expose(),
  PYTHONPATH: pythonPackages,
  PYTHONUNBUFFERED: '1',
  APP_HOST: '0.0.0.0',
  APP_PORT: String(port),
};

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin, args, { cwd: here, env: childEnv, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} ${args.join(' ')} exited with ${code ?? signal}`));
      }
    });
  });
}

// Apply the database schema, as the Docker entrypoint does with
// `alembic upgrade head`. Failures are logged but do not keep the service
// from listening; the app connects to the database lazily per request.
try {
  await run('python3', ['-m', 'alembic', 'upgrade', 'head']);
} catch (error) {
  console.error('[app] migration failed, starting anyway:', error.message);
}

await run('python3', [
  '-m', 'uvicorn', 'app.main:app',
  '--host', '0.0.0.0',
  '--port', String(port),
  '--log-level', 'info',
]);
