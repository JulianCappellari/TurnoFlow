/** For production, the DSN must identify a TCP host and explicitly request hostname verification. */
export function validatePostgresUrl(value: string, requireTls = false): URL {
  const parsed = URL.parse(value);
  if (!parsed || !['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error('Configurá una URL válida de PostgreSQL.');
  if (requireTls && (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' || !parsed.hostname || parsed.searchParams.getAll('sslmode').length !== 1
    || parsed.searchParams.get('sslmode') !== 'verify-full'
    || ['host', 'ssl', 'sslnegotiation', 'uselibpqcompat'].some((key) => parsed.searchParams.has(key)))) {
    throw new Error('PostgreSQL de producción requiere TCP y sslmode=verify-full.');
  }
  return parsed;
}
