import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { performance } from 'node:perf_hooks';
import { Pool } from 'pg';
import { book, createWorld, ctxFor, MONDAY_09 } from '../../test/fixtures.ts';
import { InboxService, PrivacyService, SchedulingService, migrate } from '../index.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Esta prueba solo admite datos generados y el Docker Compose local.');
const host = 'postgres://postgres:postgres@127.0.0.1:54329/';
const suffix = randomBytes(8).toString('hex');
const sourceName = `turnoflow_restore_src_test_${suffix}`;
const targetName = `turnoflow_restore_dst_test_${suffix}`;
const admin = new Pool({ connectionString: `${host}postgres`, max: 1 });
const source = new Pool({ connectionString: host + sourceName, max: 2 });
const target = new Pool({ connectionString: host + targetName, max: 2 });
const created: string[] = [];

function command(args: string[]) {
  return spawn('docker', ['compose', 'exec', '-T', 'postgres', ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
}

try {
  for (const db of [sourceName, targetName]) {
    await admin.query(`CREATE DATABASE ${db}`);
    created.push(db);
  }
  await migrate(source);
  const fixture = await createWorld(source, { patients: 2 });
  const appointment = await book(new SchedulingService(source), fixture, fixture.patientIds[0]!, MONDAY_09);
  const inbox = new InboxService(source);
  const ctx = ctxFor(fixture);
  await new PrivacyService(source).setWhatsAppConsent(ctx, fixture.patientIds[0]!, 'WRITTEN');
  const conversation = await inbox.openConversation(ctx, { clinicId: fixture.clinicId, channel: 'WEB', externalRef: 'restore-synthetic' });
  await inbox.recordInbound(ctx, { conversationId: conversation.id, body: 'Mensaje sintético de verificación' });

  const started = performance.now();
  const dump = command(['pg_dump', '-U', 'postgres', '--format=custom', '--no-owner', '--no-acl', sourceName]);
  const restore = command(['pg_restore', '-U', 'postgres', '--no-owner', '--no-acl', '--single-transaction', '--exit-on-error', '-d', targetName]);
  dump.stdin.end();
  restore.stdout.resume();
  try {
    const [dumpResult, restoreResult] = await Promise.all([once(dump, 'close'), once(restore, 'close'), pipeline(dump.stdout, restore.stdin)]);
    assert.equal(dumpResult[0], 0, 'pg_dump falló');
    assert.equal(restoreResult[0], 0, 'pg_restore falló');
  } finally {
    if (dump.exitCode === null) dump.kill();
    if (restore.exitCode === null) restore.kill();
  }

  assert.deepEqual(await migrate(target), [], 'Las migraciones registradas deben coincidir con el repo');
  const preserved = await target.query(`SELECT a.status, a.patient_id, h.status AS hold_status
    FROM appointments a JOIN booking_holds h ON h.tenant_id = a.tenant_id AND h.appointment_id = a.id
    WHERE a.tenant_id = $1 AND a.id = $2`, [fixture.tenantId, appointment.appointmentId]);
  assert.deepEqual(preserved.rows, [{ status: 'CONFIRMED', patient_id: fixture.patientIds[0], hold_status: 'CONSUMED' }]);
  const restoredInbox = new InboxService(target);
  assert.equal((await restoredInbox.get(ctx, conversation.id)).lastMessage?.body, 'Mensaje sintético de verificación');
  assert.equal((await new PrivacyService(target).whatsappConsent(ctx, fixture.patientIds[0]!)).granted, true);
  const constraints = await target.query(`SELECT conname FROM pg_constraint WHERE contype = 'x' AND conname IN ('appointments_no_overlap', 'booking_holds_no_overlap')`);
  assert.equal(constraints.rowCount, 2);
  assert.ok((await target.query(`SELECT 1 FROM audit_events WHERE tenant_id = $1 AND action = 'appointment.confirmed'`, [fixture.tenantId])).rowCount);
  console.log(`Restauración verificada en ${Math.round(performance.now() - started)} ms: migraciones, turno, auditoría, consentimiento, bandeja y restricciones.`);
} finally {
  await Promise.all([source.end(), target.end()]);
  try {
    for (const db of created.reverse()) await admin.query(`DROP DATABASE ${db}`);
  } finally {
    await admin.end();
  }
}
