import { Pool } from 'pg';
import { IdentityService } from './identity/service.ts';
import { isUuid } from './tx.ts';

const { DATABASE_URL, BOOTSTRAP_TENANT_ID, BOOTSTRAP_TENANT_SLUG, BOOTSTRAP_TENANT_NAME, BOOTSTRAP_SUPABASE_USER_ID, BOOTSTRAP_STAFF_EMAIL } = process.env;
const email = BOOTSTRAP_STAFF_EMAIL?.trim();
if (!DATABASE_URL || !isUuid(BOOTSTRAP_SUPABASE_USER_ID) || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
  throw new Error('Configure DATABASE_URL, BOOTSTRAP_SUPABASE_USER_ID and BOOTSTRAP_STAFF_EMAIL');
}
const name = BOOTSTRAP_TENANT_NAME?.trim();
if (BOOTSTRAP_TENANT_ID ? !isUuid(BOOTSTRAP_TENANT_ID) || BOOTSTRAP_TENANT_SLUG || BOOTSTRAP_TENANT_NAME :
  !BOOTSTRAP_TENANT_SLUG || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(BOOTSTRAP_TENANT_SLUG) || !name || name.length > 120) {
  throw new Error('Configure BOOTSTRAP_TENANT_ID, or both BOOTSTRAP_TENANT_SLUG and BOOTSTRAP_TENANT_NAME');
}

const pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
try {
  const staff = new IdentityService(pool);
  if (BOOTSTRAP_TENANT_ID) await staff.bootstrapOwner(BOOTSTRAP_TENANT_ID, BOOTSTRAP_SUPABASE_USER_ID, email);
  else await staff.bootstrapTenant(BOOTSTRAP_TENANT_SLUG!, name!, BOOTSTRAP_SUPABASE_USER_ID, email);
  console.log('Titular inicial vinculado. La cuenta necesita TOTP para entrar al panel.');
} finally {
  await pool.end();
}
