import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(resolve(root, path), 'utf8')

test('Google login is wired to Supabase OAuth and has a visible sign-in action', () => {
  const authScreen = read('src/components/AuthScreen.tsx')
  const app = read('src/App.tsx')
  const client = read('src/lib/supabase.ts')

  assert.match(authScreen, /Mit Google anmelden/)
  assert.match(app, /signInWithOAuth\(\s*\{\s*provider:\s*'google'/s)
  assert.match(app, /redirectTo:\s*window\.location\.origin/)
  assert.match(client, /flowType:\s*'pkce'/)
  assert.match(client, /persistSession:\s*true/)
  assert.match(client, /autoRefreshToken:\s*true/)
  assert.match(client, /detectSessionInUrl:\s*true/)
})

test('the browser client uses a publishable key and does not contain a service-role secret', () => {
  const client = read('src/lib/supabase.ts')

  assert.match(client, /sb_publishable_/)
  assert.doesNotMatch(client, /service_role|SUPABASE_SERVICE_ROLE_KEY|sb_secret_/i)
})

test('products and account settings have user-owned RLS policies', () => {
  const productsMigration = read('supabase/migrations/20261117144833_create_user_owned_products.sql')
  const settingsMigration = read('supabase/migrations/20261118110505_add_cloud_sync_and_user_settings.sql')

  assert.match(productsMigration, /alter table public\.products enable row level security/i)
  assert.match(productsMigration, /auth\.uid\(\)/)
  assert.match(settingsMigration, /alter table public\.user_settings enable row level security/i)
  assert.match(settingsMigration, /auth\.uid\(\)/)
  assert.match(settingsMigration, /with check\s*\(\(select auth\.uid\(\)\) = user_id\)/i)
})

test('receipt storage is private and paths are scoped to the signed-in user', () => {
  const migration = read('supabase/migrations/20261117144833_create_user_owned_products.sql')
  const client = read('src/lib/supabase.ts')

  assert.match(migration, /'product-invoices',[\s\S]*?false,/)
  assert.match(migration, /storage\.foldername\(name\)\)\[1\] = \(select auth\.uid\(\)\)::text/)
  assert.match(client, /const RECEIPT_BUCKET = 'product-invoices'/)
  assert.match(client, /MAX_RECEIPT_BYTES = 10 \* 1024 \* 1024/)
})

test('product changes are synchronized and refreshed through Supabase Realtime', () => {
  const app = read('src/App.tsx')

  assert.match(app, /supabase\.channel\('reselling-products-' \+ userId\)/)
  assert.match(app, /postgres_changes/)
  assert.match(app, /from\('products'\)\.upsert/)
  assert.match(app, /from\('products'\)\.update\(\{ deleted_at:/)
})

test('the Worker no longer provisions AI bindings or scheduled integration jobs', () => {
  const config = JSON.parse(read('wrangler.jsonc'))

  assert.equal(config.ai, undefined)
  assert.equal(config.previews, undefined)
  assert.equal(config.triggers, undefined)
})

test('Google OAuth setup documents the stable Preview origin and allow-list entry', () => {
  const docs = read('docs/GOOGLE_AUTH_SETUP.md')

  assert.match(docs, /https:\/\/feature-google-auth-cloud-sync-reselling-manager\.j6c2njff5r\.workers\.dev/)
  assert.match(docs, /Additional Redirect URLs/)
})


test('settings retain backup and account controls without obsolete integration panels', () => {
  const app = read('src/App.tsx')
  const settingsStart = app.indexOf("section === 'Einstellungen'")
  const backup = app.indexOf('Vollständiges Backup', settingsStart)
  const signOut = app.indexOf('settings-signout-row', settingsStart)
  const footer = app.indexOf('page-footer', signOut)
  assert.ok(settingsStart >= 0 && backup > settingsStart && signOut > backup && footer > signOut)
  assert.doesNotMatch(app, /GmailShippingPanel|EbayIntegrationPanel|ShippingCenter|gmailClientId|gmailLearningHints/)
  assert.ok(app.includes('Version {APP_VERSION}'))
})

test('inventory uses visible product cards and simplified product entry', () => {
  const app = read('src/App.tsx')
  const css = read('src/index.css')
  assert.match(app, /className="inventory-card-list"/)
  assert.match(app, /className="inventory-product-actions"/)
  assert.match(app, /className="product-extra-details full"/)
  assert.ok(css.includes('.inventory-product-card'))
  assert.ok(css.includes('@media(max-width:560px)'))
})

test('manual product creation can attach a receipt without starting the scanner', () => {
  const app = read('src/App.tsx')
  assert.ok(app.includes('function handleReceiptAttachment'))
  assert.ok(app.includes('receiptInput.current?.click()'))
  assert.ok(app.includes('Weitere Rechnung'))
  assert.ok(app.includes('uploadCloudReceipt(userId, invoiceFile)'))
})

test('sync status is truthful, accessible and respects reduced-motion preferences', () => {
  const app = read('src/App.tsx')
  const css = read('src/index.css')
  assert.match(app, /sync-\$\{cloudSyncState\}/)
  assert.match(app, /aria-live="polite"/)
  assert.match(css, /prefers-reduced-motion:\s*reduce/)
})

test('backup restore accepts all currencies supported by the account settings', () => {
  const app = read('src/App.tsx')
  assert.match(app, /isSupportedCurrency\(restoredCurrency\)/)
})


test('common touch controls have a minimum 44px tap height', () => {
  const css = read('src/index.css')
  assert.match(css, /\.button-primary[\s\S]*?min-height:\s*44px/)
  assert.match(css, /\.field input,\.field select\{min-height:44px\}/)
})


test('premium micro-interactions are wired to real inventory and form actions', () => {
  const app = read('src/App.tsx')
  const motion = read('src/motion.css')
  const entry = read('src/main.tsx')

  assert.ok(entry.includes("motion.css"))
  assert.ok(app.includes("onPointerMove={handleProductCardPointerMove}"))
  assert.ok(app.includes("favorite-button is-liked"))
  assert.ok(app.includes("showToast('Verkauf gespeichert'"))
  assert.ok(app.includes("toastClosing ? ' is-closing' : ''"))
  assert.ok(motion.includes("@keyframes micro-toast-out"))
  assert.ok(app.includes("motion-toast"))
  assert.ok(app.includes("motion-checkbox invoice-select-check"))
  assert.ok(app.includes("search-clear"))
  assert.ok(app.includes("workspace-loading"))
  assert.ok(app.includes("sync-state-label is-shimmering"))
  assert.ok(motion.includes("@keyframes micro-number-pop"))
  assert.ok(motion.includes("@keyframes micro-error-shake"))
  assert.ok(motion.includes("@keyframes micro-organic-shimmer"))
  assert.ok(motion.includes('prefers-reduced-motion:reduce'))
})

test('favorite products are scoped to the signed-in user and remain optional local preferences', () => {
  const app = read('src/App.tsx')
  assert.ok(app.includes("FAVORITES_STORAGE_KEY"))
  assert.ok(app.includes("favoriteProductsByUser[userId]"))
  assert.ok(app.includes("aria-pressed={isFavorite}"))
})


test('the ten follow-up micro-interactions are connected to real app controls', () => {
  const app = read('src/App.tsx')
  const motion = read('src/motion.css')

  assert.ok(app.includes('className="mobile-bottom-add squash-toggle"'))
  assert.ok(app.includes('HoldToConfirmButton className="inventory-action-delete"'))
  assert.ok(app.includes('onPointerMove={handleMagneticPointerMove}'))
  assert.ok(app.includes('tap-pill-indicator'))
  assert.ok(app.includes('workspace-handoff-overlay'))
  assert.ok(app.includes('action-progress-button is-progress'))
  assert.ok(app.includes('FolderActions folder={folder}'))
  assert.ok(app.includes('search-expand-trigger'))
  assert.ok(app.includes('productCardPointerSamples'))
  assert.ok(app.includes('liquid-heart'))
  assert.ok(motion.includes('micro-skeleton-handoff'))
  assert.ok(motion.includes('micro-origin-menu-in'))
  assert.ok(motion.includes('micro-progress-sweep'))
  assert.ok(motion.includes('prefers-reduced-motion:reduce'))
})

test('hold-to-confirm deletion supports pointer, keyboard, and cancellation', () => {
  const app = read('src/App.tsx')
  assert.ok(app.includes('onPointerDown={event=>{if(event.button===0)beginHold()}}'))
  assert.ok(app.includes('if((event.key===" "||event.key==="Enter")&&!event.repeat)'))
  assert.ok(app.includes('onPointerCancel={cancelHold}'))
  assert.ok(app.includes('onBlur={cancelHold}'))
  assert.ok(app.includes('onConfirm={() => onDelete(product.id)}'))
})

test('folder menus calculate their origin from the trigger and close on outside click or Escape', () => {
  const app = read('src/App.tsx')
  assert.ok(app.includes('getBoundingClientRect()'))
  assert.ok(app.includes('setOrigin((above?"bottom":"top")'))
  assert.ok(app.includes('document.addEventListener("pointerdown",onOutside)'))
  assert.ok(app.includes('document.addEventListener("keydown",onKey)'))
})


test('mobile form fields use a 16px minimum and retain user-controlled viewport zoom', () => {
  const html = read('index.html')
  const motion = read('src/motion.css')
  const main = read('src/main.tsx')
  assert.ok(html.includes('viewport-fit=cover'))
  assert.ok(!html.includes('user-scalable=no'))
  assert.ok(!html.includes('maximum-scale=1'))
  assert.ok(motion.includes('font-size:16px!important'))
  assert.ok(motion.includes('inventory-product-actions button{min-height:44px}'))
  assert.ok(motion.includes('input:not([type="checkbox"])'))
  assert.ok(motion.includes('@media screen and (max-width:720px),(pointer:coarse)'))
  assert.equal((main.match(/import '\.\/motion\.css'/g) || []).length, 1)
})

test('tactile press feedback uses transform and has a dedicated squash state', () => {
  const motion = read('src/motion.css')
  assert.ok(motion.includes('button:active:not(:disabled):not(.hold-confirm-button):not(.magnetic-button)'))
  assert.ok(motion.includes('transform:scale(.94)'))
  assert.ok(motion.includes('.squash-toggle:active:not(:disabled){transform:scale(.89)}'))
  assert.ok(motion.includes('cubic-bezier(.2,1.55,.4,1)'))
  assert.ok(motion.lastIndexOf('@media(prefers-reduced-motion:reduce)') > motion.indexOf('/* iPhone / iPad: prevent Safari focus zoom'))
  assert.ok(motion.includes('transition-duration:.01ms!important'))
})

test('hold-to-confirm deletion has a keyboard and assistive-technology safety fallback', () => {
  const app = read('src/App.tsx')
  assert.ok(app.includes('function confirmAccessibleActivation()'))
  assert.ok(app.includes('window.confirm(\'Soll "\' + label'))
  assert.ok(app.includes('onClick={event=>{if(event.detail===0&&!completedHoldRef.current)'))
})

test('deleting a product can be undone from the success toast', () => {
  const app = read('src/App.tsx')
  assert.ok(app.includes('function undoProductDelete()'))
  assert.ok(app.includes('setProducts(current => current.some(product => product.id === restored.id) ? current : [restored, ...current])'))
  assert.ok(app.includes('className="motion-toast-undo"'))
})


test('touch press feedback is explicitly driven by pointerdown and released on every exit path', () => {
  const app = read('src/App.tsx')
  const motion = read('src/motion.css')
  assert.ok(app.includes("document.addEventListener('pointerdown', handlePointerDown, true)"))
  assert.ok(app.includes("document.addEventListener('pointerup', releasePressedButtons, true)"))
  assert.ok(app.includes("document.addEventListener('pointercancel', releasePressedButtons, true)"))
  assert.ok(app.includes("window.addEventListener('blur', releasePressedButtons)"))
  assert.ok(motion.includes('.squash-toggle.is-pressed:not(.hold-confirm-button){transform:scale(.89)!important}'))
})


test('UI/UX principles are attached to real app surfaces, not just standalone CSS demos', () => {
  const app = read('src/App.tsx')
  const motion = read('src/motion.css')
  assert.ok(app.includes('motion-toast-icon is-confirmed'))
  assert.ok(app.includes('motion-icon-crossfade'))
  assert.ok(app.includes('motion-mask-reveal'))
  assert.ok(app.includes('modalSurfaceRef'))
  assert.ok(app.includes('motion-focus-stage'))
  assert.ok(motion.includes('@keyframes ui-confirm-pulse'))
  assert.ok(motion.includes('@keyframes ui-icon-crossfade'))
  assert.ok(motion.includes('@keyframes ui-card-mask-reveal'))
  assert.ok(motion.includes('overscroll-behavior-y:contain'))
  assert.ok(motion.includes('min-height:48px'))
  assert.ok(motion.includes('prefers-reduced-motion:reduce'))
})

test('staged product modal focus does not autofocus a form input', () => {
  const app = read('src/App.tsx')
  assert.ok(app.includes('surface.focus({ preventScroll: true })'))
  assert.ok(app.includes('tabIndex={-1}'))
  assert.ok(!app.includes('modalSurfaceRef.current?.querySelector(\'input\')?.focus()'))
})


test('the primary DM Sans font loads before CSS rules and is enforced in every modal and menu', () => {
  const css = read('src/index.css')
  const fontImport = "@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Manrope:wght@400;500;600;700;800&display=swap');"
  assert.equal(css.indexOf(fontImport), 0)
  assert.ok(css.includes('.app-shell *,.auth-screen *,.modal-backdrop *{'))
  assert.ok(css.includes("font-family:'DM Sans',sans-serif!important"))
})


test('products persist multiple named receipt attachments and retain legacy receipt compatibility', () => {
  const app = read('src/App.tsx')
  assert.ok(app.includes('type ReceiptAttachment = { id: string; path: string; label: string; fileName: string }'))
  assert.ok(app.includes('receipt_attachments?: ReceiptAttachment[] | null'))
  assert.ok(app.includes('receipt_attachments: getReceiptAttachments(product)'))
  assert.ok(app.includes('receiptAttachments: Array.isArray(row.receipt_attachments) ? row.receipt_attachments : []'))
  assert.ok(app.includes('getReceiptAttachments(product).map(receipt =>'))
  assert.ok(app.includes('receiptAttachments: product?.receiptAttachments || []'))
  assert.ok(app.includes('additionalReceiptFiles'))
})

test('receipt merchant recognition covers Otto and PlayStation.com and falls back safely', () => {
  const app = read('src/App.tsx')
  assert.ok(app.includes("playstation") && app.includes("'PlayStation.com'"))
  assert.ok(app.includes("'Otto'"))
  assert.ok(app.includes("return 'Rechnung'"))
  assert.ok(app.includes('detectReceiptLabel(file.name, extracted.text'))
})

test('backup and restore include every receipt attachment', () => {
  const app = read('src/App.tsx')
  assert.ok(app.includes('products.flatMap(product => getReceiptAttachments(product).map(receipt => receipt.path))'))
  assert.ok(app.includes('const attachments = getReceiptAttachments(product).map(receipt =>'))
  assert.ok(app.includes('receiptAttachments: attachments'))
})


test('new product form accepts invoice files by drag and drop', () => {
  const app = read('src/App.tsx')
  const css = read('src/index.css')
  assert.ok(app.includes('function handleReceiptDrop(event: React.DragEvent<HTMLDivElement>)'))
  assert.ok(app.includes('event.dataTransfer.files'))
  assert.ok(app.includes('files.forEach(file => { void handleReceiptAttachment(file) })'))
  assert.ok(app.includes('receipt-dropzone'))
  assert.ok(app.includes('onDrop={handleReceiptDrop}'))
  assert.ok(app.includes('Rechnung hier ablegen'))
  assert.ok(css.includes('.receipt-dropzone'))
})
