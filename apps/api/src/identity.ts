import { createClient } from '@supabase/supabase-js';
import type { StaffIdentity } from '@turnoflow/db';

export interface AuthProvider {
  verify(accessToken: string): Promise<StaffIdentity | null>;
}

export interface IdentityConfig {
  provider: AuthProvider;
  publicConfig: { url: string; publishableKey: string };
  origin: string;
  secureCookies: boolean;
}

export function supabaseIdentity(url: string, publishableKey: string): AuthProvider {
  const client = createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return {
    async verify(accessToken) {
      const { data: verified } = await client.auth.getClaims(accessToken);
      const claims = verified?.claims;
      if (!claims || claims.iss !== `${url}/auth/v1` || claims.aud !== 'authenticated' || claims.exp * 1000 <= Date.now()) return null;
      const { data: { user } } = await client.auth.getUser(accessToken);
      if (!user?.email || !user.email_confirmed_at || user.id !== claims.sub) return null;
      const totp = Array.isArray(claims.amr) && claims.amr.some((entry) => {
        const method = typeof entry === 'string' ? entry : entry?.method;
        return method === 'totp' || method === 'mfa/totp';
      });
      const activeFactor = user.factors?.some((factor) => factor.factor_type === 'totp' && factor.status === 'verified');
      return { subject: user.id, email: user.email, mfa: claims.aal === 'aal2' && totp && Boolean(activeFactor), expiresAt: new Date(claims.exp * 1000) };
    },
  };
}
