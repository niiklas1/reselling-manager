import { launch, type BrowserWorker, type Page } from '@cloudflare/playwright'

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> }
  BROWSER: BrowserWorker
}

type OttoRegistration = {
  salutation: 'Frau' | 'Herr'
  firstName: string
  lastName: string
  street: string
  houseNumber: string
  postalCode: string
  city: string
  email: string
  password: string
  passwordConfirmation: string
  consent: boolean
}

const SUPABASE_URL = 'https://uuvffkcxgxarfaecwjiz.supabase.co'
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_TDlHIq5LhZsmhHQbu-PQpQ_Q41qhAmL'

function jsonResponse(value: unknown, status = 200, cache = 'no-store'): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cache,
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

function isValidGtin(value: string): boolean {
  if (!/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(value)) return false
  const body = value.slice(0, -1)
  let sum = 0
  let weight = 3
  for (let index = body.length - 1; index >= 0; index--) {
    sum += Number(body[index]) * weight
    weight = weight === 3 ? 1 : 3
  }
  return (10 - (sum % 10)) % 10 === Number(value.at(-1))
}

function readRegistration(value: unknown): OttoRegistration | null {
  if (!value || typeof value !== 'object') return null
  const input = value as Record<string, unknown>
  const fields = ['firstName', 'lastName', 'street', 'houseNumber', 'postalCode', 'city', 'email', 'password', 'passwordConfirmation'] as const
  if (fields.some(field => typeof input[field] !== 'string' || !input[field].trim() || input[field].trim().length > 254)) return null
  const salutation = input.salutation === 'Frau' || input.salutation === 'Herr' ? input.salutation : null
  if (!salutation) return null
  const registration = Object.fromEntries(fields.map(field => [field, String(input[field]).trim()])) as Omit<OttoRegistration, 'consent' | 'salutation'>
  return { ...registration, salutation, consent: input.consent === true }
}

async function requireUser(request: Request): Promise<boolean> {
  const authorization = request.headers.get('Authorization') || ''
  if (!authorization.startsWith('Bearer ')) return false
  const response = await fetch(SUPABASE_URL + '/auth/v1/user', {
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: authorization },
  })
  return response.ok
}

async function fillIfPresent(page: Page, label: RegExp, value: string) {
  const field = page.getByLabel(label).first()
  if (await field.count() && await field.isVisible().catch(() => false)) await field.fill(value)
}

async function describeOttoState(page: Page): Promise<string> {
  const title = await page.title().catch(() => 'unbekannt')
  const url = page.url()
  const rawText = await page.locator('body').innerText().catch(() => '')
  const pageText = rawText.replace(/\S+@\S+/g, '[E-Mail ausgeblendet]').replace(/\s+/g, ' ').trim().slice(0, 260)
  const buttons = await page.getByRole('button').allTextContents().catch(() => [] as string[])
  const visibleButtons = buttons.map(value => value.replace(/\s+/g, ' ').trim()).filter(Boolean).filter(value => !/passwort anzeigen/i.test(value)).slice(0, 5)
  const location = url ? ' Adresse: ' + url + '.' : ''
  const details = pageText ? ' Seitentext: ' + pageText + '.' : ''
  const actions = visibleButtons.length ? ' Sichtbare Aktionen: ' + visibleButtons.join(', ') + '.' : ''
  return 'OTTO blieb auf „' + (title || 'ohne Seitentitel') + '“.' + location + details + actions
}

async function completeOttoRegistration(env: Env, registration: OttoRegistration) {
  const browser = await launch(env.BROWSER)
  try {
    const page = await browser.newPage()
    const registrationUrl = 'https://www.otto.de/customer-registration/customerAccount'
    let formReady = false
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.goto(registrationUrl, { waitUntil: 'domcontentloaded' }).catch(() => undefined)
      const firstName = page.getByLabel(/vorname/i).first()
      await firstName.waitFor({ state: 'visible', timeout: 12000 }).then(() => { formReady = true }).catch(() => undefined)
      if (formReady) break
      await page.waitForTimeout(1000)
    }
    if (!formReady) {
      return { ok: false, message: 'Die OTTO-Registrierungsseite wurde im Hintergrundbrowser nicht geladen. Bitte versuche es später erneut.' }
    }

    const cookieChoice = page.getByRole('button', { name: /^(ok|alle akzeptieren|zustimmen|einverstanden|einwilligung ablehnen)$/i }).first()
    if (await cookieChoice.count()) {
      await cookieChoice.click().catch(() => undefined)
      await page.waitForTimeout(300)
    }

    const salutation = page.getByLabel(registration.salutation, { exact: true }).first()
    if (await salutation.count()) await salutation.check().catch(() => undefined)

    for (let step = 0; step < 6; step++) {
      await fillIfPresent(page, /vorname/i, registration.firstName)
      await fillIfPresent(page, /nachname/i, registration.lastName)
      await fillIfPresent(page, /^e-mail-adresse$/i, registration.email)
      await fillIfPresent(page, /e-mail-adresse wiederholen/i, registration.email)
      await fillIfPresent(page, /^passwort$/i, registration.password)
      await fillIfPresent(page, /passwort wiederholen/i, registration.password)
      await fillIfPresent(page, /straße/i, registration.street)
      await fillIfPresent(page, /hausnummer/i, registration.houseNumber)
      await fillIfPresent(page, /postleitzahl/i, registration.postalCode)
      await fillIfPresent(page, /ort|stadt/i, registration.city)

      const text = await page.locator('body').innerText().catch(() => '')
      if (/captcha|sicherheitscode|e-mail.*bestätig|sms/i.test(text)) {
        return { ok: false, message: 'Die Registrierung verlangt einen persönlichen Verifizierungsschritt.' }
      }
      if (/konto.*erstellt|registrierung.*erfolgreich|willkommen.*otto/i.test(text)) {
        return { ok: true, message: 'Der OTTO-Account wurde erfolgreich erstellt.' }
      }

      const submit = page.getByRole('button', { name: /weiter|registrier|konto.*(?:anlegen|erstellen)|account.*(?:anlegen|erstellen)/i }).first()
      if (!await submit.count() || !await submit.isVisible().catch(() => false)) break
      await submit.click()
      await page.waitForLoadState('domcontentloaded').catch(() => undefined)
      await page.waitForTimeout(2500)
    }

    const text = await page.locator('body').innerText().catch(() => '')
    if (/konto.*erstellt|registrierung.*erfolgreich|willkommen.*otto/i.test(text)) {
      return { ok: true, message: 'Der OTTO-Account wurde erfolgreich erstellt.' }
    }
    if (/bestätig(?:e|en|ung).{0,80}e-?mail|e-?mail.{0,80}(?:bestätig|verifiz)|wir haben.{0,80}e-?mail/i.test(text)) {
      return { ok: true, message: 'OTTO hat die Registrierung angenommen. Bitte bestätige nur noch die E-Mail von OTTO, falls sie angefordert wird.' }
    }
    const validationMessage = text.match(/(?:Bitte|Fehler:|Hinweis:)[^.]{0,220}(?:E-Mail|Passwort|Vorname|Nachname|Straße|Hausnummer|Postleitzahl|Ort)[^.]*\.?/i)?.[0]
    return { ok: false, message: validationMessage || (await describeOttoState(page)) }
  } finally {
    await browser.close()
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    if (origin && origin !== url.origin) return jsonResponse({ error: 'Origin not allowed' }, 403)

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Accept',
          'Access-Control-Allow-Origin': url.origin,
          'Vary': 'Origin',
        },
      })
    }

    if (url.pathname === '/api/otto/register' && request.method === 'POST') {
      if (!await requireUser(request)) return jsonResponse({ error: 'Bitte melde dich erneut an.' }, 401)
      let registration: OttoRegistration | null = null
      try { registration = readRegistration(await request.json()) } catch { /* invalid JSON is handled below */ }
      if (!registration || !registration.consent || !/^\S+@\S+\.\S+$/.test(registration.email) || registration.password.length < 10 || registration.password !== registration.passwordConfirmation) {
        return jsonResponse({ error: 'Die Registrierungsdaten sind unvollständig oder ungültig.' }, 422)
      }
      try {
        const result = await completeOttoRegistration(env, registration)
        return jsonResponse(result, result.ok ? 201 : 409)
      } catch {
        return jsonResponse({ error: 'Die OTTO-Registrierung konnte nicht abgeschlossen werden.' }, 502)
      }
    }

    if (url.pathname === '/api/product/lookup' && request.method === 'GET') {
      const barcodes = (url.searchParams.get('barcodes') || '').split(',').map(value => value.trim()).filter(Boolean)
      if (!barcodes.length || barcodes.length > 2 || barcodes.some(code => !isValidGtin(code))) {
        return jsonResponse({ error: 'Only one or two checksum-valid EAN/UPC/GTIN codes are accepted.' }, 400)
      }
      const upstreamUrl = new URL('https://api.upcitemdb.com/prod/trial/lookup')
      upstreamUrl.searchParams.set('upc', barcodes.join(','))
      try {
        const upstream = await fetch(upstreamUrl, { headers: { Accept: 'application/json' } })
        const headers = new Headers(upstream.headers)
        headers.set('Content-Type', 'application/json; charset=utf-8')
        headers.set('Cache-Control', upstream.ok ? 'public, max-age=86400' : 'no-store')
        headers.set('X-Content-Type-Options', 'nosniff')
        return new Response(upstream.body, { status: upstream.status, headers })
      } catch {
        return jsonResponse({ error: 'Product catalog temporarily unavailable' }, 502)
      }
    }

    if (url.pathname === '/api/product/search' && request.method === 'GET') {
      const query = (url.searchParams.get('q') || '').trim().replace(/\s+/g, ' ').slice(0, 100)
      if (query.length < 5) return jsonResponse({ error: 'Search query is too short' }, 400)
      try {
        const upstream = await fetch('https://api.upcitemdb.com/prod/trial/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ s: query, type: 'product', match_mode: 0 }),
        })
        const headers = new Headers(upstream.headers)
        headers.set('Content-Type', 'application/json; charset=utf-8')
        headers.set('Cache-Control', upstream.ok ? 'public, max-age=86400' : 'no-store')
        headers.set('X-Content-Type-Options', 'nosniff')
        return new Response(upstream.body, { status: upstream.status, headers })
      } catch {
        return jsonResponse({ error: 'Product search temporarily unavailable' }, 502)
      }
    }

    return env.ASSETS.fetch(request)
  },
}
