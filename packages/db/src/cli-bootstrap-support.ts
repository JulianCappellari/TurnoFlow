import { Pool } from 'pg';
import { SupportService } from './identity/support.ts';
import { isUuid } from './tx.ts';

const { DATABASE_URL, BOOTSTRAP_TENANT_ID, BOOTSTRAP_SUPABASE_USER_ID, BOOTSTRAP_STAFF_EMAIL } = process.env;
const email = BOOTSTRAP_STAFF_EMAIL?.trim();
if (!DATABASE_URL || !isUuid(BOOTSTRAP_TENANT_ID) || !isUuid(BOOTSTRAP_SUPABASE_USER_ID)
  || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
  throw new Error('Configure DATABASE_URL, BOOTSTRAP_TENANT_ID, BOOTSTRAP_SUPABASE_USER_ID y BOOTSTRAP_STAFF_EMAIL');
}
const pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
try {
  await new SupportService(pool).provision(BOOTSTRAP_TENANT_ID, BOOTSTRAP_SUPABASE_USER_ID, email);
  console.log('Cuenta de soporte vinculada. La clínica debe concederle acceso temporal.');
} finally {
  await pool.end();
}
