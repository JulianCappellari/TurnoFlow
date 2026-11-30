import { spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';

if (process.env.NODE_ENV === 'production') throw new Error('El entorno de demostración solo admite datos ficticios.');

function demoPort(variable: string, fallback: number) {
  const port = Number(process.env[variable] ?? fallback);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`Configurá ${variable} con un puerto entre 1024 y 65535.`);
  return port;
}

async function checkPort(port: number, variable: string) {
  const socket = createServer();
  socket.listen(port, '127.0.0.1');
  try { await once(socket, 'listening'); }
  catch { throw new Error(`Puerto ${port} no disponible. Elegí otro con ${variable}.`); }
  await new Promise<void>((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
}

const apiPort = demoPort('TURNOFLOW_DEMO_API_PORT', 35180);
const webPort = demoPort('TURNOFLOW_DEMO_WEB_PORT', 35181);
if (apiPort === webPort) throw new Error('La API y el panel necesitan puertos distintos.');
await Promise.all([checkPort(apiPort, 'TURNOFLOW_DEMO_API_PORT'), checkPort(webPort, 'TURNOFLOW_DEMO_WEB_PORT')]);

const root = fileURLToPath(new URL('../../../..', import.meta.url));
const webRoot = fileURLToPath(new URL('../../../web', import.meta.url));
const require = createRequire(new URL('../../../web/package.json', import.meta.url));
const vite = resolve(dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
const deliveryKeys = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const deliveryPublic = Buffer.from(deliveryKeys.publicKey).toString('base64');
const deliveryPrivate = Buffer.from(deliveryKeys.privateKey).toString('base64');
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: 'development',
  DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:54329/turnoflow_demo',
  AUTH_SECRET: randomBytes(32).toString('hex'),
  WHATSAPP_APP_SECRET: randomBytes(32).toString('hex'),
  WHATSAPP_VERIFY_TOKEN: randomBytes(32).toString('hex'),
  WHATSAPP_PROVIDER: 'mock',
  AGENT_LLM: 'mock',
  HOST: '127.0.0.1',
  PORT: String(apiPort),
  TURNOFLOW_API_PORT: String(apiPort),
  TURNOFLOW_DEMO_ORIGIN: `http://127.0.0.1:${webPort}`,
  WEBHOOK_DELIVERY: 'off',
};
delete env.SUPABASE_URL;
delete env.SUPABASE_PUBLISHABLE_KEY;
delete env.WEB_ORIGIN;
delete env.TRUST_PROXY_HOPS;
for (const name of ['TURNOFLOW_DELIVERY_PUBLIC_KEY', 'TURNOFLOW_DELIVERY_PRIVATE_KEY', 'TURNOFLOW_DELIVERY_PREVIOUS_PRIVATE_KEY',
  'TURNOFLOW_DEMO_DELIVERY_PRIVATE_KEY', 'TURNOFLOW_PORTAL_VERIFIER_KEY', 'TURNOFLOW_PUBLIC_BOOKING_RATE_KEY']) delete env[name];

const children = new Set<ChildProcess>();
function start(command: string, args: string[], cwd = root, extraEnv: NodeJS.ProcessEnv = {}) {
  const child = spawn(command, args, { cwd, env: { ...env, ...extraEnv }, stdio: 'inherit', windowsHide: true });
  children.add(child);
  child.once('exit', () => children.delete(child));
  return child;
}

async function step(command: string, args: string[]) {
  const [code] = await once(start(command, args), 'exit');
  if (code !== 0) throw new Error(`No se pudo ejecutar ${args.join(' ')}.`);
}

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

try {
  await step('docker', ['compose', 'up', '-d', '--wait', 'postgres']);
  await step(process.execPath, ['--import', 'tsx', 'packages/db/src/cli-createdb.ts']);
  await step(process.execPath, ['--import', 'tsx', 'apps/api/src/dev/seed.ts', 'owner']);
  if (!stopping) {
    const api = start(process.execPath, ['--import', 'tsx', 'apps/api/src/server.ts'], root, {
      TURNOFLOW_DELIVERY_PUBLIC_KEY: deliveryPublic, TURNOFLOW_DEMO_DELIVERY_PRIVATE_KEY: deliveryPrivate,
      TURNOFLOW_PORTAL_VERIFIER_KEY: randomBytes(32).toString('hex'), TURNOFLOW_PUBLIC_BOOKING_RATE_KEY: randomBytes(32).toString('hex'),
    });
    const worker = start(process.execPath, ['--import', 'tsx', 'apps/worker/src/main.ts'], root, { TURNOFLOW_DELIVERY_PRIVATE_KEY: deliveryPrivate });
    const web = start(process.execPath, [vite, '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], webRoot);
    const exited = Promise.race([api, worker, web].map((child) => once(child, 'exit')));
    console.log(`Cuando Vite esté listo, abrí http://127.0.0.1:${webPort} e ingresá el token de demostración que se mostró arriba.`);
    console.log(`Simulador de WhatsApp: http://127.0.0.1:${webPort}/simulador`);
    await exited;
    if (!stopping) throw new Error('Uno de los servicios de demostración se detuvo. Revisá los mensajes anteriores.');
  }
} finally { stop(); }
