import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createSealer, createUnsealer, validatePostgresUrl } from '@turnoflow/db';

const root = fileURLToPath(new URL('..', import.meta.url));
const envFile = process.argv[2] ?? '.env.production.local';

try {
  const file = parseEnv(readFileSync(envFile, 'utf8'));
  const env = { ...file, ...process.env };
  const missing = new Set<string>();
  const parse = (name: string) => {
    const url = URL.parse(env[name] ?? '');
    if (!url || !url.hostname || url.hostname.endsWith('.invalid')) missing.add(name);
    return url;
  };
  const database = parse('DATABASE_URL');
  const migration = parse('MIGRATION_DATABASE_URL');
  for (const [name, url] of [['DATABASE_URL', database], ['MIGRATION_DATABASE_URL', migration]] as const) {
    if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || url.pathname.length < 2 || !url.username || url.password === 'replace_me') missing.add(name);
    try { validatePostgresUrl(env[name] ?? '', true); } catch { missing.add(name); }
  }
  const supabase = parse('SUPABASE_URL');
  if (supabase?.protocol !== 'https:' || supabase.username || supabase.password || supabase.search || supabase.hash || supabase.pathname !== '/') missing.add('SUPABASE_URL');
  if (!/^sb_publishable_[\w-]+$/.test(env.SUPABASE_PUBLISHABLE_KEY ?? '') || env.SUPABASE_PUBLISHABLE_KEY === 'sb_publishable_replace_me') missing.add('SUPABASE_PUBLISHABLE_KEY');
  const origin = parse('WEB_ORIGIN');
  if (origin?.protocol !== 'https:' || origin.origin !== env.WEB_ORIGIN) missing.add('WEB_ORIGIN');
  const port = Number(env.TURNOFLOW_WEB_PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) missing.add('TURNOFLOW_WEB_PORT');
  const rateKey = env.TURNOFLOW_PUBLIC_BOOKING_RATE_KEY ?? '';
  const verifier = env.TURNOFLOW_PORTAL_VERIFIER_KEY;
  const pub = env.TURNOFLOW_DELIVERY_PUBLIC_KEY;
  const priv = env.TURNOFLOW_DELIVERY_PRIVATE_KEY;
  const previous = env.TURNOFLOW_DELIVERY_PREVIOUS_PRIVATE_KEY;
  const isKey = (key: string) => /^[\da-fA-F]{64}$/.test(key);
  if (!isKey(rateKey)) missing.add('TURNOFLOW_PUBLIC_BOOKING_RATE_KEY');
  if (verifier && (!isKey(verifier) || verifier.toLowerCase() === rateKey.toLowerCase() || !pub || !priv)) missing.add('TURNOFLOW_PORTAL_VERIFIER_KEY');
  if (env.WEBHOOK_DELIVERY && !['off', 'http'].includes(env.WEBHOOK_DELIVERY)) missing.add('WEBHOOK_DELIVERY');
  if (env.WEBHOOK_DELIVERY === 'http' && (!priv || !pub || !env.WEBHOOK_ALLOWED_HOSTS?.split(',').some((host) => host.trim()))) missing.add('WEBHOOK_ALLOWED_HOSTS');
  if (pub || priv || previous) {
    try {
      if (!pub || !priv) throw new Error();
      const probe = createSealer(pub)('setup-check', 'setup-check');
      if (createUnsealer([priv, ...(previous ? [previous] : [])])(probe, 'setup-check') !== 'setup-check') throw new Error();
    } catch { missing.add('TURNOFLOW_DELIVERY_PUBLIC_KEY / TURNOFLOW_DELIVERY_PRIVATE_KEY'); }
  }
  if (missing.size) throw new Error(`Completá o corregí estas variables. ${[...missing].join(', ')}.`);
  if (database!.pathname !== migration!.pathname) throw new Error('Las dos URL de PostgreSQL deben indicar la misma base.');
  if (database!.username === migration!.username) throw new Error('Usá roles distintos para migrar y ejecutar TurnoFlow.');

  // Compose's quiet mode validates without rendering the interpolated credentials.
  const result = spawnSync('docker', ['compose', '--env-file', envFile, '-f', 'docker-compose.prod.yml', 'config', '--quiet'],
    { cwd: root, env, stdio: 'ignore', windowsHide: true });
  if (result.error) throw new Error('No se pudo ejecutar Docker Compose. Comprobá que esté instalado.');
  if (result.status !== 0) throw new Error('Docker Compose no pudo resolver la configuración. Revisá el archivo y las variables.');
  console.log('Configuración y Compose válidos. Falta probar conectividad a PostgreSQL y acceso con TOTP en el entorno autorizado.');
} catch (error) {
  const unreadable = (error as NodeJS.ErrnoException).code;
  console.error(unreadable ? 'No se pudo leer el archivo de configuración. Partí de ops/.env.example.' : (error as Error).message);
  process.exitCode = 1;
}
