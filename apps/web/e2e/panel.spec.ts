import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { createServer, type ViteDevServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { buildApp, signBody, signSessionToken, WEBHOOK_PATH } from '../../api/src/index.ts';
import { DEMO_NUMBER_ID, demoContacts } from '../../api/src/dev/whatsapp-fixtures.ts';
import { DEMO_WHATSAPP_PATH, registerWhatsAppSandbox } from '../../api/src/dev/whatsapp-sandbox.ts';
import setup, { baseUrl } from '../../../packages/db/test/global-setup.ts';
import { createWorld, makePool, NOW, syntheticDeliveryCredentials } from '../../../packages/db/test/fixtures.ts';
import { IdentityService, MockWhatsAppSender, PortalService, dispatchOutbox, processInboxEvents } from '../../../packages/db/src/index.ts';
import { RuleBasedMockLlm, URGENCY_TEXT, runAgentJobs } from '../../../packages/ai-policy/src/index.ts';

const testOnlySecret = 'e2e-synthetic-identity-not-used-outside-tests';
const webRoot = fileURLToPath(new URL('..', import.meta.url));
const panelOrigin = 'http://127.0.0.1:35173';
const delivery = syntheticDeliveryCredentials();
const wcagTags = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'];
async function scanPage(page: Page, label: string) {
  const scan = await new AxeBuilder({ page }).withTags(wcagTags).analyze();
  expect(scan.violations.flatMap((rule) => rule.nodes.map((node) => `${label}: ${rule.id} ${node.target.join(' ')}`))).toEqual([]);
}
let api: FastifyInstance | undefined;
let web: ViteDevServer | undefined;
let pool: Pool | undefined;

test.beforeAll(async () => {
  const database = new URL(baseUrl());
  if (!/^\/\w*test\w*$/.test(database.pathname)) throw new Error('E2E requires a test database URL.');
  database.pathname = `${database.pathname}_e2e`;
  process.env.TEST_DATABASE_URL = database.toString();
  await setup();
  pool = makePool(6);
  api = buildApp({ pool, authSecret: testOnlySecret, now: () => NOW, hardening: true, portalCredentials: delivery, deliverySeal: delivery.seal,
    whatsapp: { appSecret: testOnlySecret, verifyToken: testOnlySecret } });
  registerWhatsAppSandbox(api, pool, { webOrigin: panelOrigin, apiOrigin: panelOrigin, appSecret: testOnlySecret, now: () => NOW });
  const upstream = await api.listen({ host: '127.0.0.1', port: 0 });
  web = await createServer({ root: webRoot, server: { host: '127.0.0.1', port: 35173, strictPort: true, proxy: { '/api': { target: upstream, changeOrigin: false } } } });
  await web.listen();
});

test('ingresa con contraseña y TOTP y cierra la sesión local', async ({ page, context }) => {
  test.setTimeout(60_000);
  const origin = 'http://127.0.0.1:35174';
  const providerUrl = 'https://identity.test';
  const subject = randomUUID();
  const passwordSession = randomUUID();
  const mfaSession = randomUUID();
  const email = 'titular@demo.invalid';
  const fixture = await createWorld(pool!);
  await new IdentityService(pool!).bootstrapOwner(fixture.tenantId, subject, email);
  const stubApi = buildApp({ pool: pool!, identity: {
    origin, secureCookies: false, publicConfig: { url: providerUrl, publishableKey: 'sb_publishable_demo' },
    provider: { verify: async (token) => token === mfaSession ? { subject, email, mfa: true, expiresAt: new Date(Date.now() + 60_000) } : null },
  } });
  let stubWeb: ViteDevServer | undefined;
  try {
    const upstream = await stubApi.listen({ host: '127.0.0.1', port: 0 });
    stubWeb = await createServer({ root: webRoot, server: { host: '127.0.0.1', port: 35174, strictPort: true, proxy: { '/api': upstream } } });
    await stubWeb.listen();
    const user = { id: subject, email, aud: 'authenticated', factors: [{ id: 'stub-factor', factor_type: 'totp', status: 'verified' }] };
    const session = (token: string) => ({ access_token: token, refresh_token: 'synthetic-refresh', expires_in: 60, token_type: 'bearer', user });
    await page.route(`${providerUrl}/auth/v1/**`, async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/token')) return route.fulfill({ json: session(passwordSession) });
      if (path.endsWith('/user')) return route.fulfill({ json: user });
      if (path.endsWith('/challenge')) return route.fulfill({ json: { id: 'stub-challenge', expires_at: Math.floor(Date.now() / 1000) + 60 } });
      if (path.endsWith('/verify') && route.request().postDataJSON().code === '123456') return route.fulfill({ json: session(mfaSession) });
      if (path.endsWith('/logout')) return route.fulfill({ status: 204 });
      return route.fulfill({ status: 400, json: { msg: 'Invalid factor' } });
    });
    await page.goto(origin);
    await page.getByLabel('Correo electrónico').fill(email);
    await page.getByLabel('Contraseña').fill('demostración-ficticia');
    await page.getByRole('button', { name: 'Ingresar' }).click();
    await page.getByLabel('Código de seis dígitos').fill('000000');
    await page.getByRole('button', { name: 'Verificar código' }).click();
    await expect(page.getByRole('alert')).toContainText('El código no es válido');
    await page.getByLabel('Código de seis dígitos').fill('123456');
    await page.getByRole('button', { name: 'Verificar código' }).click();
    await page.getByRole('button', { name: 'Abrir panel' }).click();
    await expect(page.getByRole('button', { name: 'Equipo' })).toBeVisible();
    expect(await context.cookies(origin)).toContainEqual(expect.objectContaining({ name: 'turnoflow-staff', httpOnly: true }));
    await page.reload();
    const team = page.getByRole('button', { name: 'Equipo', exact: true });
    await team.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Accesos del equipo' })).toBeVisible();
    await expect(page.getByText(email, { exact: true })).toBeVisible();
    await expect(page.getByText('No hay cuentas de soporte habilitadas.')).toBeVisible();
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      for (const width of [1280, 375]) {
        await page.setViewportSize({ width, height: 800 });
        await scanPage(page, `Equipo ${colorScheme} ${width}px`);
      }
    }
    const invite = page.getByRole('group', { name: 'Invitar a una persona' });
    const address = invite.getByRole('textbox', { name: 'Correo electrónico' });
    await address.focus();
    await page.keyboard.type('recepcion@demo.invalid');
    await page.keyboard.press('Tab');
    await expect(invite.getByRole('combobox', { name: 'Rol' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(invite.getByRole('button', { name: 'Generar invitación' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(invite.getByRole('textbox', { name: /Enlace de un solo uso/ })).toHaveValue(/#invitacion=/);
    await page.getByRole('button', { name: 'Salir', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Ingresá a tu clínica' })).toBeVisible();
    await expect.poll(async () => (await context.cookies(origin)).some((entry) => entry.name === 'turnoflow-staff')).toBe(false);
  } finally {
    await stubWeb?.close();
    await stubApi.close();
  }
});

test.afterAll(async () => {
  await web?.close();
  await api?.close();
  await pool?.end();
});

test('configura la clínica, rectifica un paciente y reserva y cancela un turno', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  const fixture = await createWorld(pool!);
  const token = signSessionToken(testOnlySecret, { tenantId: fixture.tenantId, userId: 'e2e-owner', role: 'owner' });
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.clock.setFixedTime(new Date('2030-01-07T15:00:00Z'));
  await page.goto('http://127.0.0.1:35173');
  await page.getByLabel('Token de sesión').fill(token);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await page.getByRole('button', { name: 'Configuración' }).click();
  const settings = page.getByRole('group', { name: 'Sede y reglas de reserva' });
  await settings.getByLabel('Nombre', { exact: true }).fill('Sede sintética');
  await settings.getByRole('button', { name: 'Guardar sede' }).click();
  await expect(page.getByText('Guardaste la configuración de la sede.')).toBeVisible();
  const reception = page.getByRole('group', { name: 'Horario de recepción y guardia' });
  await reception.getByLabel('Configurar horario de recepción').check();
  await reception.getByRole('button', { name: 'Agregar tramo' }).click();
  await expect(reception.getByLabel('Desde')).toHaveValue('09:00');
  await reception.getByRole('textbox', { name: 'Teléfono de guardia', exact: true }).fill('+5491100009993');
  await reception.getByLabel('Verifiqué el teléfono de guardia').check();
  await reception.getByRole('button', { name: 'Guardar recepción' }).click();
  await expect(page.getByText('Guardaste la configuración de recepción.')).toBeVisible();
  await expect(reception.getByLabel('Verifiqué el teléfono de guardia')).toBeChecked();
  const fact = page.getByRole('group', { name: 'Dirección que puede compartir el asistente' });
  await fact.getByLabel('Dirección pública').fill('Avenida sintética 456');
  await fact.getByRole('button', { name: 'Guardar borrador' }).click();
  await expect(fact.getByText('No hay una dirección publicada.')).toBeVisible();
  await fact.getByRole('button', { name: 'Publicar dirección' }).click();
  await expect(fact.getByText('Publicada: Avenida sintética 456')).toBeVisible();
  if (process.env.E2E_CAPTURE === '1') await page.screenshot({ path: testInfo.outputPath('configuracion-escritorio.png'), fullPage: true });

  await page.getByRole('button', { name: 'Pacientes', exact: true }).click();
  const create = page.getByRole('group', { name: 'Agregar paciente' });
  await create.getByLabel('Nombre y apellido').fill('Paciente de prueba');
  await create.getByLabel('Teléfono con código de país').fill('+5491100000001');
  await create.getByRole('button', { name: 'Agregar paciente' }).click();
  await page.getByRole('button', { name: /Paciente de prueba/ }).click();
  await page.getByRole('group', { name: 'Rectificar nombre' }).getByLabel('Nombre y apellido').fill('Paciente corregido');
  await page.getByRole('button', { name: 'Guardar nombre' }).click();
  await expect(page.getByRole('button', { name: /Paciente corregido/ })).toBeVisible();
  await page.getByRole('button', { name: /Paciente corregido/ }).click();
  const delivery = page.getByRole('group', { name: 'Contacto por WhatsApp' });
  await expect(delivery.getByText('Sin autorización para iniciar mensajes.')).toBeVisible();
  await delivery.getByLabel('Medio de autorización').selectOption('WRITTEN');
  await delivery.getByRole('checkbox', { name: /autorizó expresamente/ }).check();
  await delivery.getByRole('button', { name: 'Registrar autorización' }).click();
  await expect(delivery.getByText('Contacto autorizado.')).toBeVisible();
  await delivery.getByRole('button', { name: 'Registrar baja' }).click();
  await expect(delivery.getByText('Baja registrada.')).toBeVisible();
  await scanPage(page, 'Registro de contacto por WhatsApp');
  const privacy = page.getByRole('group', { name: 'Registrar solicitud de privacidad' });
  await privacy.getByLabel('Tipo de solicitud').selectOption('EXPORT');
  await privacy.getByRole('button', { name: 'Registrar solicitud' }).click();
  const request = page.getByRole('group', { name: 'Exportación · Paciente corregido' });
  await request.getByRole('button', { name: 'Iniciar revisión' }).click();
  await expect(request.getByText('En revisión')).toBeVisible();
  await request.getByRole('checkbox', { name: /Verifiqué la identidad/ }).check();
  const patientDownload = page.waitForEvent('download');
  await request.getByRole('button', { name: 'Descargar datos del paciente' }).click();
  expect((await patientDownload).suggestedFilename()).toBe('turnoflow-paciente.json');
  await request.getByRole('checkbox', { name: /Entregué la información/ }).check();
  await request.getByRole('button', { name: 'Cerrar solicitud' }).click();
  await expect(request).toBeHidden();
  await page.getByRole('button', { name: 'Preparar exportación' }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Descargar JSON' }).click();
  expect((await downloaded).suggestedFilename()).toBe('turnoflow-export.json');

  await page.getByRole('button', { name: 'Agenda', exact: true }).click();
  await page.getByRole('button', { name: 'Nuevo turno' }).click();
  const booking = page.getByRole('dialog');
  await booking.getByRole('button', { name: /09:00/ }).click();
  await booking.getByLabel('Buscar por nombre o teléfono').fill('Paciente corregido');
  await booking.getByRole('button', { name: /Paciente corregido/ }).click();
  await booking.getByRole('button', { name: 'Confirmar turno' }).click();
  await expect(booking).toBeHidden();
  const appointment = page.getByRole('button', { name: /Paciente corregido/ });
  await expect(appointment).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 10_000 });
  const detail = page.getByRole('dialog', { name: 'Detalle del turno' });
  const cancelAction = detail.getByRole('button', { name: 'Cancelar turno…' });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 800 });
      await appointment.press('Enter');
      await expect(detail.getByRole('button', { name: 'Cerrar' })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(detail.getByRole('button', { name: 'Iniciar atención' })).toBeFocused();
      await scanPage(page, `Detalle ${colorScheme} ${width}px`);
      await page.keyboard.press('Escape');
      await expect(detail).toBeHidden();
      await expect(appointment).toBeFocused();
    }
  }
  await appointment.press('Enter');
  await expect(detail).toBeVisible();
  await cancelAction.press('Enter');
  await expect(detail.getByRole('textbox', { name: 'Motivo (opcional)' })).toBeFocused();
  await scanPage(page, 'Confirmación de cancelación');
  await page.keyboard.press('Tab');
  await expect(detail.getByRole('button', { name: 'Volver' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(cancelAction).toBeFocused();
  await page.keyboard.press('Enter');
  await detail.getByRole('button', { name: 'Sí, cancelar turno' }).click();
  await expect(appointment).toHaveAccessibleName(/Paciente corregido.*Cancelado/);

  await page.getByRole('button', { name: 'Operación', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Operación', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Activar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pausar', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Pausar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Activar', exact: true })).toBeVisible();

  await page.setViewportSize({ width: 375, height: 800 });
  for (const name of ['Configuración', 'Pacientes', 'Operación', 'Agenda', 'Bandeja']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  if (process.env.E2E_CAPTURE === '1') {
    await page.getByRole('button', { name: 'Configuración', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Sede y reglas de reserva' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('configuracion-movil.png'), fullPage: true });
  }
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 10_000 });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme });
    for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 800 }]) {
      await page.setViewportSize(viewport);
      for (const name of ['Agenda', 'Bandeja', 'Pacientes', 'Configuración', 'Operación']) {
        await page.getByRole('button', { name, exact: true }).click();
        await scanPage(page, `${colorScheme} ${name} ${viewport.width}px`);
      }
    }
    await page.getByRole('button', { name: 'Agenda', exact: true }).click();
    await page.getByRole('button', { name: 'Nuevo turno' }).click();
    await scanPage(page, `${colorScheme} nuevo turno`);
    await page.getByRole('button', { name: 'Cerrar' }).click();
  }
  expect(pageErrors).toEqual([]);
});

test('deriva una urgencia por WhatsApp y recepción toma y responde desde el móvil', async ({ page }, testInfo) => {
  const fixture = await createWorld(pool!);
  const account = randomUUID();
  const phone = '5491100009982';
  const token = signSessionToken(testOnlySecret, { tenantId: fixture.tenantId, userId: 'recepcion-e2e', role: 'receptionist' });
  await pool!.query('UPDATE clinics SET agent_enabled = true WHERE tenant_id = $1 AND id = $2', [fixture.tenantId, fixture.clinicId]);
  await pool!.query(`INSERT INTO channel_accounts (tenant_id, clinic_id, provider, external_account_ref) VALUES ($1,$2,'whatsapp',$3)`,
    [fixture.tenantId, fixture.clinicId, account]);
  const gateway = new RuleBasedMockLlm();
  const sender = new MockWhatsAppSender();
  const scope = { tenantId: fixture.tenantId };
  const accept = async (text: string) => {
    const raw = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: account },
      messages: [{ id: randomUUID(), from: phone, type: 'text', text: { body: text }, timestamp: String(NOW.getTime() / 1000) }],
    } }] }] });
    const response = await page.request.post('http://127.0.0.1:35173' + WEBHOOK_PATH, { data: raw, headers: {
      'content-type': 'application/json', 'x-hub-signature-256': signBody(testOnlySecret, raw),
    } });
    expect(response.ok()).toBe(true);
    expect(await response.json()).toEqual({ received: 1, stored: 1 });
    await processInboxEvents(pool!, scope);
    await runAgentJobs({ pool: pool!, llm: gateway }, scope);
    await dispatchOutbox(pool!, sender, scope);
  };
  await accept('Me duele muchísimo');
  expect(sender.sent.map((message) => message.body)).toEqual([URGENCY_TEXT]);

  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('http://127.0.0.1:35173');
  await page.getByLabel('Token de sesión').fill(token);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await page.getByRole('button', { name: 'Bandeja', exact: true }).click();
  await page.getByRole('button', { name: new RegExp(phone) }).click();
  await expect(page.getByRole('log').getByText(URGENCY_TEXT)).toBeVisible();
  await page.getByRole('button', { name: 'Tomar conversación' }).click();
  const reply = 'Hola, recibimos tu mensaje en recepción.';
  await page.getByLabel('Tu respuesta').fill(reply);
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect(page.getByRole('log').getByText(reply)).toBeVisible();
  await accept('Ahora quisiera pedir un turno');
  expect(sender.sent.map((message) => message.body)).toEqual([URGENCY_TEXT, reply]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await scanPage(page, 'Bandeja móvil');
  if (process.env.E2E_CAPTURE === '1') await page.screenshot({ path: testInfo.outputPath('bandeja-movil.png'), fullPage: true });
});

test('simula WhatsApp, confirma un turno y recibe la respuesta de recepción', async ({ page, context }, testInfo) => {
  test.setTimeout(60_000);
  const fixture = await createWorld(pool!);
  const scope = { tenantId: fixture.tenantId };
  const sender = new MockWhatsAppSender();
  const llm = new RuleBasedMockLlm();
  const demoUrl = panelOrigin + DEMO_WHATSAPP_PATH;
  const headers = { 'X-Turnoflow-Demo': '1' };
  const data = { contact: 'valentina', text: 'Hola' };
  expect((await page.request.post(demoUrl, { data })).status()).toBe(403);
  expect((await page.request.post(demoUrl, { headers: { ...headers, Origin: 'https://other.invalid' }, data })).status()).toBe(403);
  expect((await page.request.post(demoUrl, { headers, data: { ...data, phone: demoContacts.valentina.phone } })).status()).toBe(422);
  await pool!.query("UPDATE tenants SET slug = 'demo-clinica' WHERE id = $1", [fixture.tenantId]);
  await pool!.query('UPDATE clinics SET agent_enabled = true WHERE tenant_id = $1 AND id = $2', [fixture.tenantId, fixture.clinicId]);
  await pool!.query('UPDATE patients SET phone_e164 = $3, full_name = $4 WHERE tenant_id = $1 AND id = $2',
    [fixture.tenantId, fixture.patientIds[0], `+${demoContacts.valentina.phone}`, demoContacts.valentina.name]);
  await pool!.query("INSERT INTO channel_accounts (tenant_id, clinic_id, provider, external_account_ref) VALUES ($1,$2,'whatsapp',$3)",
    [fixture.tenantId, fixture.clinicId, DEMO_NUMBER_ID]);

  await page.setViewportSize({ width: 375, height: 850 });
  await page.goto(`${panelOrigin}/simulador`);
  const chat = page.getByRole('log');
  const message = page.getByLabel('Tu mensaje');
  const status = page.getByRole('status');
  const send = async (text: string, response: RegExp, checkStages = false) => {
    await message.fill(text);
    const accepted = page.waitForResponse((r) => r.url() === demoUrl && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Enviar', exact: true }).click();
    expect((await accepted).status()).toBe(202);
    await expect(status).toContainText('Mensaje en cola');
    await processInboxEvents(pool!, scope);
    if (checkStages) await expect(status).toContainText('está procesando el mensaje');
    await runAgentJobs({ pool: pool!, llm, now: () => NOW }, scope);
    if (checkStages) {
      await expect(status).toContainText('Enviando la respuesta');
      await expect(chat.getByText(response)).toHaveCount(0);
    }
    await dispatchOutbox(pool!, sender, scope);
    await expect(status).toContainText('Respuesta entregada');
    await expect(chat.getByText(response)).toBeVisible();
  };

  await page.getByRole('button', { name: 'Buscar turno' }).press('Enter');
  await expect(message).toBeFocused();
  await expect(message).toHaveValue('Quiero un turno para una consulta');
  await send('Quiero un turno para una consulta', /Tengo estos horarios para Consulta/, true);
  await send('1', /Reservé provisoriamente/);
  const appointments = () => pool!.query("SELECT patient_id, status FROM appointments WHERE tenant_id = $1", [fixture.tenantId]).then((result) => result.rows);
  expect(await appointments()).toEqual([]);
  await send('sí', /Listo, tu turno quedó confirmado/);
  expect(await appointments()).toEqual([{ patient_id: fixture.patientIds[0], status: 'CONFIRMED' }]);

  await send('Quiero cancelar mi turno', /Te paso con recepción/);
  await expect(page.getByText('En espera de recepción')).toBeVisible();
  expect(await appointments()).toEqual([{ patient_id: fixture.patientIds[0], status: 'CONFIRMED' }]);
  const operator = await context.newPage();
  try {
    const token = signSessionToken(testOnlySecret, { tenantId: fixture.tenantId, userId: 'recepcion-demo', role: 'receptionist' });
    await operator.goto(panelOrigin);
    await operator.getByLabel('Token de sesión').fill(token);
    await operator.getByRole('button', { name: 'Ingresar' }).click();
    await operator.getByRole('button', { name: 'Bandeja', exact: true }).click();
    await operator.getByRole('button', { name: new RegExp(demoContacts.valentina.name) }).click();
    await operator.getByRole('button', { name: 'Tomar conversación' }).click();
    const reply = 'Soy de recepción. Verifiquemos la titularidad del turno.';
    await operator.getByLabel('Tu respuesta').fill(reply);
    await operator.getByRole('button', { name: 'Enviar', exact: true }).click();
    await expect(operator.getByRole('log').getByText(reply)).toBeVisible();
    await dispatchOutbox(pool!, sender, scope);
    await page.bringToFront();
    await expect(chat.getByText(reply)).toBeVisible();
    await expect(page.getByText('Atiende recepción')).toBeVisible();
    await page.getByLabel('Paciente ficticio').selectOption('nuevo');
    await expect(chat.getByText(reply)).toHaveCount(0);
    await send('Tengo una urgencia', /Si es una urgencia|guardia/i);
    await page.reload();
    await expect(chat.getByText(reply)).toBeVisible();
  } finally {
    await operator.close();
  }

  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await scanPage(page, `Simulador ${colorScheme}`);
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (process.env.E2E_CAPTURE === '1') await page.screenshot({ path: testInfo.outputPath('simulador-movil.png'), fullPage: true });
});

test('activa el portal desde Gestión y el paciente ingresa con código, con accesibilidad', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const fixture = await createWorld(pool!);
  const token = signSessionToken(testOnlySecret, { tenantId: fixture.tenantId, userId: 'gestion-e2e', role: 'owner' });
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.clock.setFixedTime(new Date('2030-01-07T15:00:00Z'));
  await page.goto(panelOrigin);
  await page.getByLabel('Token de sesión').fill(token);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await page.getByRole('button', { name: 'Gestión' }).click();
  await expect(page.getByRole('heading', { name: 'Gestión' })).toBeVisible();
  const portal = page.getByRole('switch', { name: 'Portal del paciente' });
  await expect(portal).not.toBeChecked();
  await portal.check();
  await expect(page.getByText('Portal activado.')).toBeVisible();
  await expect(page.getByText(`/portal?clinic=${fixture.clinicId}`)).toBeVisible();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    for (const size of [{ width: 1280, height: 900 }, { width: 375, height: 800 }]) {
      await page.setViewportSize(size);
      await scanPage(page, `Gestión ${scheme} ${size.width}`);
    }
  }

  const patientContext = await browser.newContext();
  const patient = await patientContext.newPage();
  patient.on('pageerror', (error) => pageErrors.push(error.message));
  await patient.clock.setFixedTime(new Date('2030-01-07T15:00:00Z'));
  await patient.setViewportSize({ width: 375, height: 800 });
  await patient.goto(`${panelOrigin}/portal?clinic=${fixture.clinicId}`);
  await scanPage(patient, 'Portal ingreso');
  const phone = (await pool!.query<{ phone_e164: string }>('SELECT phone_e164 FROM patients WHERE id = $1', [fixture.patientIds[0]])).rows[0]!.phone_e164;
  await patient.getByLabel('Tu teléfono con código de país').fill(phone);
  await patient.getByRole('button', { name: /Recibir código/ }).click();
  await expect(patient.getByLabel('Código de 6 dígitos')).toBeVisible();
  await pool!.query("INSERT INTO channel_accounts (tenant_id, clinic_id, provider, external_account_ref) VALUES ($1,$2,'whatsapp',$3)",
    [fixture.tenantId, fixture.clinicId, `portal-e2e-${fixture.clinicId}`]);
  const sender = new MockWhatsAppSender();
  expect(await new PortalService(pool!).dispatchCodes(sender, delivery.unseal, { tenantId: fixture.tenantId, now: NOW })).toBe(1);
  const body = sender.sent[0]!.body;
  await patient.getByLabel('Código de 6 dígitos').fill(/es (\d{6})\./.exec(body)![1]!);
  await patient.getByRole('button', { name: 'Ingresar' }).click();
  await expect(patient.getByRole('heading', { name: /^Hola, / })).toBeVisible();
  await expect(patient.getByText('No tenés turnos próximos')).toBeVisible();
  await patient.getByRole('button', { name: /^\d{2}:\d{2}$/ }).first().click();
  await expect(patient.getByText('Tu turno quedó confirmado.')).toBeVisible();
  await expect(patient.getByRole('button', { name: 'Cancelar' })).toBeVisible();
  for (const scheme of ['light', 'dark'] as const) {
    await patient.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await scanPage(patient, `Portal turnos ${scheme}`);
  }
  await patient.getByRole('button', { name: 'Salir' }).click();
  await expect(patient.getByRole('heading', { name: 'Mis turnos' })).toBeVisible();
  await patientContext.close();
  expect(pageErrors).toEqual([]);
});

test('administra claves de API, webhooks y la duración por profesional', async ({ page }) => {
  test.setTimeout(90_000);
  const fixture = await createWorld(pool!);
  const token = signSessionToken(testOnlySecret, { tenantId: fixture.tenantId, userId: 'integraciones-e2e', role: 'owner' });
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('dialog', (dialog) => void dialog.accept());
  await page.clock.setFixedTime(new Date('2030-01-07T15:00:00Z'));
  await page.goto(panelOrigin);
  await page.getByLabel('Token de sesión').fill(token);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await page.getByRole('button', { name: 'Configuración' }).click();

  const keys = page.getByRole('region', { name: 'Claves de API' });
  await expect(keys.getByText('Todavía no hay claves')).toBeVisible();
  await keys.getByLabel('Nombre de la clave').fill('Historia clínica');
  await keys.getByRole('button', { name: 'Crear clave' }).click();
  const reveal = page.getByRole('status').filter({ hasText: 'Tu nueva clave de API.' });
  await expect(reveal.locator('code')).toContainText(/^tf_/);
  await reveal.getByRole('button', { name: 'Ya la guardé' }).click();
  await expect(reveal).toBeHidden();
  await expect(keys.getByText('Historia clínica')).toBeVisible();
  await keys.getByRole('button', { name: 'Revocar' }).click();
  await expect(keys.getByText('Todavía no hay claves')).toBeVisible();

  const hooks = page.getByRole('region', { name: 'Webhooks' });
  await hooks.getByLabel('Dirección (https)').fill('https://127.0.0.1/hook');
  await hooks.getByRole('button', { name: 'Registrar destino' }).click();
  await expect(page.getByRole('alert')).toBeVisible(); // private destinations are refused

  await page.getByRole('group', { name: 'Profesionales' }).getByRole('combobox', { name: 'Profesional' }).selectOption({ label: 'Dra. Test' });
  const overrides = page.getByRole('group', { name: 'Duración por profesional' });
  await expect(overrides.getByText('Estándar', { exact: true })).toBeVisible();
  await overrides.getByLabel('Duración (min)').fill('45');
  await overrides.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText('Guardaste la duración para este profesional.')).toBeVisible();
  await expect(overrides.getByText('Personalizada', { exact: true })).toBeVisible();

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await scanPage(page, `Integraciones ${scheme} ${width}px`);
    }
  }
  expect(pageErrors).toEqual([]);
});
