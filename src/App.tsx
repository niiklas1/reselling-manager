import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import AuthScreen from './components/AuthScreen'
import { supabase, CLOUD_RECEIPT_PREFIX, uploadCloudReceipt, downloadCloudReceipt, deleteCloudReceipt } from './lib/supabase'
import {
  AlertCircle, ArrowDownToLine, ArrowUpRight, Box, ChartNoAxesCombined, ChevronDown,
  CircleHelp, Heart, LayoutDashboard, Menu, Package, Plus, Search, Settings,
  ShoppingBag, SlidersHorizontal, Sparkles, Wallet, X, Trash2, Pencil, MoreVertical,
  CalendarDays, Tag, Truck, CheckCircle2, LoaderCircle, DollarSign,
  Camera, FileText, FileUp, ImagePlus, Moon, Sun, ExternalLink, RefreshCw, HardDrive, LogOut
} from 'lucide-react'
import { readInvoiceSource } from './lib/invoiceSource'
import type { InvoiceLineItem } from './lib/invoiceScanner'
import { enrichInvoiceProductNames } from './lib/productLookup'
import { googleImagesUrl, searchProductImages, type ProductImageResult } from './lib/productImages'
import { CURRENCY_OPTIONS, convertAmountToEur, fetchEcbReferenceRates, formatBaseAmount, isSupportedCurrency, readCachedExchangeRates, saveCachedExchangeRates, type CurrencyCode, type ExchangeRateSnapshot } from './lib/currency'

type Status = 'Auf Lager' | 'Verkauft'
type ProductCategory = string
type ReceiptAttachment = { id: string; path: string; label: string; fileName: string }
type Product = {
  id: string
  groupId?: string
  name: string
  category: ProductCategory | ''
  platform: string
  purchasePrice: number
  salePrice: number
  shipping: number
  fees: number
  purchaseDate: string
  saleDate: string
  status: Status
  quantity: number
  imageUrl: string
  imageAttribution: string
  imageLicense: string
  receiptPath: string
  receiptAttachments?: ReceiptAttachment[]
  receiptLabel?: string
}
type Section = 'Übersicht' | 'Produkte' | 'Verkäufe' | 'Auswertungen' | 'Account Generator' | 'Einstellungen'

type InvoiceDraftLine = InvoiceLineItem & {
  selected: boolean
  imageUrl: string
  imageAttribution: string
  imageLicense: string
  imageOptions: ProductImageResult[]
  imageLoading: boolean
  showImageOptions: boolean
}

const PRODUCTS_STORAGE_KEY = 'reselling-products'
const FAVORITES_STORAGE_KEY = 'reselling-manager-favorites'
const RECEIPTS_DB_NAME = 'reselling-manager-local'
const RECEIPTS_STORE = 'receipts'

const APP_VERSION = '0.5.0'
let activeCurrency: CurrencyCode = 'EUR'
let activeExchangeRates: ExchangeRateSnapshot['rates'] = { EUR: 1 }
const money = (value: number) => formatBaseAmount(value, activeCurrency, activeExchangeRates)
const profit = (p: Product) => p.salePrice - p.purchasePrice - p.shipping - p.fees

function splitMoneyAmount(total: number, count: number): number[] {
  const safeCount = Math.max(1, Math.floor(count))
  const cents = Math.round(total * 100)
  const base = Math.trunc(cents / safeCount)
  const remainder = cents - base * safeCount
  return Array.from({ length: safeCount }, (_, index) => (base + (index < Math.abs(remainder) ? Math.sign(remainder) : 0)) / 100)
}

function normalizeProductCategory(value: unknown): ProductCategory | '' {
  return typeof value === 'string' ? value.trim() : ''
}

function getReceiptAttachments(product: Partial<Product>): ReceiptAttachment[] {
  const attachments = Array.isArray(product.receiptAttachments)
    ? product.receiptAttachments.filter(item => item && typeof item.path === 'string' && item.path)
    : []
  const all = [...attachments]
  if (typeof product.receiptPath === 'string' && product.receiptPath && !all.some(item => item.path === product.receiptPath)) {
    all.unshift({ id: product.receiptPath, path: product.receiptPath, label: product.receiptLabel || 'Rechnung', fileName: product.receiptPath.split('/').pop() || 'Rechnung' })
  }
  return all
}

function detectReceiptLabel(fileName: string, text = ''): string {
  const source = (fileName + ' ' + text).normalize('NFKD').toLowerCase()
  const merchants: Array<[RegExp,string]> = [
    [/playstation\s*\.com|playstation\.com|sony interactive|sony playstation/,'PlayStation.com'],
    [/otto\.de|otto gmbh|otto\s+payments|otto\s+versand/,'Otto'],
    [/amazon\.(de|com)|amazon eu|amazon\s+payments/,'Amazon'],
    [/mediamarkt|media markt/,'MediaMarkt'],
    [/saturn\.de|saturn\s+gmbh/,'Saturn'],
    [/ebay\.(de|com)|ebay\s+gmbh/,'eBay'],
    [/paypal/,'PayPal'],
    [/kaufland\.(de|com)|kaufland\s+e-commerce/,'Kaufland'],
    [/aliexpress|alibaba/,'AliExpress'],
    [/nike\.com|nike retail/,'Nike'],
    [/adidas\.de|adidas ag/,'adidas'],
    [/zalando\.(de|com)|zalando se/,'Zalando'],
    [/notebooksbilliger|n\.b\.b\./,'notebooksbilliger.de'],
    [/apple\.com|apple distribution/,'Apple.com'],
  ]
  for (const [pattern,label] of merchants) if (pattern.test(source)) return 'Rechnung ' + label
  const domain = text.match(/(?:www\.)?([a-z0-9-]+\.(?:de|com|net|shop|store))/i)?.[1]
  if (domain) return 'Rechnung ' + domain.replace(/^www\./,'')
  return 'Rechnung'
}

function normalizeProductUnits(records: Array<Partial<Product>>): Product[] {
  const units: Product[] = []
  for (const item of records) {
    const id = typeof item.id === 'string' && item.id ? item.id : crypto.randomUUID()
    const count = Math.max(1, Math.min(10000, Math.floor(Number(item.quantity || 1)) || 1))
    const groupId = typeof item.groupId === 'string' && item.groupId ? item.groupId : id
    const purchasePrice = Number(item.purchasePrice || 0)
    const salePrice = Number(item.salePrice || 0)
    const shipping = Number(item.shipping || 0)
    const fees = Number(item.fees || 0)
    const common = {
      groupId,
      name: item.name || '',
      category: normalizeProductCategory(item.category),
      platform: item.platform || '',
      purchaseDate: item.purchaseDate || '',
      saleDate: item.saleDate || '',
      status: item.status === 'Verkauft' ? 'Verkauft' as Status : 'Auf Lager' as Status,
      imageUrl: item.imageUrl || '',
      imageAttribution: item.imageAttribution || '',
      imageLicense: item.imageLicense || '',
      receiptPath: typeof item.receiptPath === 'string' ? item.receiptPath : '',
      receiptAttachments: Array.isArray(item.receiptAttachments) ? item.receiptAttachments : [],
      quantity: 1,
    }
    if (count === 1) {
      units.push({ id, ...common, purchasePrice, salePrice, shipping, fees })
      continue
    }
    // Legacy records stored totals alongside quantity. Split to cents and distribute
    // any remainder so the sum of the new unit values remains exactly the old total.
    const purchaseParts = splitMoneyAmount(purchasePrice, count)
    const saleParts = splitMoneyAmount(salePrice, count)
    const shippingParts = splitMoneyAmount(shipping, count)
    const feeParts = splitMoneyAmount(fees, count)
    for (let index = 0; index < count; index++) {
      units.push({
        id: index === 0 ? id : crypto.randomUUID(),
        ...common,
        purchasePrice: purchaseParts[index],
        salePrice: saleParts[index],
        shipping: shippingParts[index],
        fees: feeParts[index],
      })
    }
  }
  return units
}

type CloudProductRow = {
  id: string
  user_id: string
  group_id: string | null
  name: string
  category: string
  platform: string
  purchase_price: number | string
  sale_price: number | string
  shipping: number | string
  fees: number | string
  purchase_date: string | null
  sale_date: string | null
  status: Status
  quantity: number
  image_url: string | null
  image_attribution: string | null
  image_license: string | null
  receipt_path: string | null
  receipt_attachments?: ReceiptAttachment[] | null
  created_at?: string
  updated_at?: string
  deleted_at: string | null
}

function productToCloudRow(product: Product, userId: string): CloudProductRow {
  return {
    id: product.id,
    user_id: userId,
    group_id: product.groupId || product.id,
    name: product.name,
    category: product.category,
    platform: product.platform,
    purchase_price: product.purchasePrice,
    sale_price: product.salePrice,
    shipping: product.shipping,
    fees: product.fees,
    purchase_date: product.purchaseDate || null,
    sale_date: product.saleDate || null,
    status: product.status,
    quantity: 1,
    image_url: product.imageUrl || null,
    image_attribution: product.imageAttribution || null,
    image_license: product.imageLicense || null,
    receipt_path: product.receiptPath || null,
    receipt_attachments: getReceiptAttachments(product),
    updated_at: new Date().toISOString(),
    deleted_at: null,
  }
}

function cloudRowToProduct(row: CloudProductRow): Product {
  return {
    id: row.id,
    groupId: row.group_id || row.id,
    name: row.name || '',
    category: normalizeProductCategory(row.category),
    platform: row.platform || '',
    purchasePrice: Number(row.purchase_price || 0),
    salePrice: Number(row.sale_price || 0),
    shipping: Number(row.shipping || 0),
    fees: Number(row.fees || 0),
    purchaseDate: row.purchase_date || '',
    saleDate: row.sale_date || '',
    status: row.status === 'Verkauft' ? 'Verkauft' : 'Auf Lager',
    quantity: Math.max(1, Number(row.quantity || 1)),
    imageUrl: row.image_url || '',
    imageAttribution: row.image_attribution || '',
    imageLicense: row.image_license || '',
    receiptPath: row.receipt_path || row.receipt_attachments?.[0]?.path || '',
    receiptAttachments: Array.isArray(row.receipt_attachments) ? row.receipt_attachments : [],
  }
}

async function readProductReceipt(path: string): Promise<Blob | null> {
  if (!path) return null
  if (path.startsWith(CLOUD_RECEIPT_PREFIX)) {
    return downloadCloudReceipt(path.slice(CLOUD_RECEIPT_PREFIX.length))
  }
  return readLocalReceipt(path)
}

async function deleteProductReceipt(path: string): Promise<void> {
  if (!path) return
  if (path.startsWith(CLOUD_RECEIPT_PREFIX)) {
    await deleteCloudReceipt(path.slice(CLOUD_RECEIPT_PREFIX.length))
    return
  }
  if (path.startsWith('local:')) await deleteLocalReceipt(path)
}

function openReceiptsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(RECEIPTS_DB_NAME, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(RECEIPTS_STORE)) {
        request.result.createObjectStore(RECEIPTS_STORE)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('Lokaler Belegspeicher konnte nicht geöffnet werden.'))
  })
}

async function saveLocalReceipt(file: File): Promise<string> {
  const db = await openReceiptsDb()
  const id = crypto.randomUUID()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(RECEIPTS_STORE, 'readwrite')
    transaction.objectStore(RECEIPTS_STORE).put(file, id)
    transaction.oncomplete = () => { db.close(); resolve('local:' + id) }
    transaction.onerror = () => { db.close(); reject(transaction.error || new Error('Beleg konnte nicht lokal gespeichert werden.')) }
    transaction.onabort = () => { db.close(); reject(transaction.error || new Error('Speichern des Belegs wurde abgebrochen.')) }
  })
}

async function readLocalReceipt(path: string): Promise<Blob | null> {
  if (!path.startsWith('local:')) return null
  const db = await openReceiptsDb()
  return new Promise((resolve, reject) => {
    const request = db.transaction(RECEIPTS_STORE, 'readonly').objectStore(RECEIPTS_STORE).get(path.slice(6))
    request.onsuccess = () => { db.close(); resolve((request.result as Blob) || null) }
    request.onerror = () => { db.close(); reject(request.error || new Error('Beleg konnte nicht gelesen werden.')) }
  })
}

type LocalReceiptRecord = { id: string; blob: Blob; name: string; lastModified: number }

async function readAllLocalReceipts(): Promise<LocalReceiptRecord[]> {
  const db = await openReceiptsDb()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(RECEIPTS_STORE, 'readonly')
    const store = transaction.objectStore(RECEIPTS_STORE)
    const keysRequest = store.getAllKeys()
    const valuesRequest = store.getAll()
    transaction.oncomplete = () => {
      try {
        const keys = keysRequest.result
        const values = valuesRequest.result
        if (keys.length !== values.length) throw new Error('Der Belegspeicher konnte nicht vollständig gelesen werden.')
        const records = keys.map((key, index) => {
          const blob = values[index]
          if (typeof key !== 'string' || !(blob instanceof Blob)) throw new Error('Der Belegspeicher enthält einen Datensatz in einem unbekannten Format.')
          const file = typeof File !== 'undefined' && blob instanceof File ? blob : null
          return { id: key, blob, name: file?.name || ('beleg-' + (index + 1)), lastModified: file?.lastModified || Date.now() }
        })
        db.close()
        resolve(records)
      } catch (error) {
        db.close()
        reject(error)
      }
    }
    transaction.onerror = () => { db.close(); reject(transaction.error || new Error('Der Belegspeicher konnte nicht gelesen werden.')) }
    transaction.onabort = () => { db.close(); reject(transaction.error || new Error('Das Lesen des Belegspeichers wurde abgebrochen.')) }
  })
}

async function removeLocalReceiptsExcept(keepIds: string[]): Promise<void> {
  const keep = new Set(keepIds)
  const db = await openReceiptsDb()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(RECEIPTS_STORE, 'readwrite')
    const store = transaction.objectStore(RECEIPTS_STORE)
    const keysRequest = store.getAllKeys()
    keysRequest.onsuccess = () => {
      for (const key of keysRequest.result) {
        if (typeof key === 'string' && !keep.has(key)) store.delete(key)
      }
    }
    transaction.oncomplete = () => { db.close(); resolve() }
    transaction.onerror = () => { db.close(); reject(transaction.error || new Error('Alte Belege konnten nicht bereinigt werden.')) }
    transaction.onabort = () => { db.close(); reject(transaction.error || new Error('Die Bereinigung wurde abgebrochen.')) }
  })
}

async function deleteLocalReceipt(path: string): Promise<void> {
  if (!path.startsWith('local:')) return
  const db = await openReceiptsDb()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(RECEIPTS_STORE, 'readwrite')
    transaction.objectStore(RECEIPTS_STORE).delete(path.slice(6))
    transaction.oncomplete = () => { db.close(); resolve() }
    transaction.onerror = () => { db.close(); reject(transaction.error || new Error('Beleg konnte nicht gelöscht werden.')) }
  })
}


type BackupReceipt = { name: string; type: string; data: string }
type ResellingBackupV1 = { format: 'reselling-manager-backup'; version: 1; createdAt: string; products: Product[]; receipts: Record<string, BackupReceipt> }
type ResellingBackupV2 = { format: 'reselling-manager-backup'; version: 2; createdAt: string; products: Product[] }
type BackupReceiptV3 = { id: string; archivePath: string; name: string; type: string; lastModified: number }
type ResellingBackupV3 = {
  format: 'reselling-manager-backup'
  version: 3
  createdAt: string
  products: Product[]
  localStorage: Record<string, string>
  receipts: BackupReceiptV3[]
}
type ZipEntry = { name: string; bytes: Uint8Array }

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function makeZip(entries: ZipEntry[]): Blob {
  const encoder = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0
  for (const entry of entries) {
    const name = encoder.encode(entry.name)
    const crc = crc32(entry.bytes)
    const local = new Uint8Array(30 + name.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true)
    lv.setUint16(8, 0, true); lv.setUint32(14, crc, true); lv.setUint32(18, entry.bytes.length, true); lv.setUint32(22, entry.bytes.length, true); lv.setUint16(26, name.length, true)
    local.set(name, 30); localParts.push(local, entry.bytes)
    const central = new Uint8Array(46 + name.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 0, true); cv.setUint32(16, crc, true); cv.setUint32(20, entry.bytes.length, true); cv.setUint32(24, entry.bytes.length, true)
    cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true); central.set(name, 46)
    centralParts.push(central); offset += local.length + entry.bytes.length
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const end = new Uint8Array(22); const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true)
  return new Blob([...localParts, ...centralParts, end], { type: 'application/zip' })
}

function readZipBytes(bytes: Uint8Array): Record<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decoder = new TextDecoder()
  const files: Record<string, Uint8Array> = {}
  let offset = 0
  let entryCount = 0
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const flags = view.getUint16(offset + 6, true)
    const method = view.getUint16(offset + 8, true)
    const expectedCrc = view.getUint32(offset + 14, true)
    const compressedSize = view.getUint32(offset + 18, true)
    const uncompressedSize = view.getUint32(offset + 22, true)
    const nameLength = view.getUint16(offset + 26, true)
    const extraLength = view.getUint16(offset + 28, true)
    if ((flags & 0x0009) !== 0 || method !== 0 || compressedSize !== uncompressedSize) {
      throw new Error('Dieses ZIP-Backup verwendet ein nicht unterstütztes Kompressionsformat.')
    }
    const nameStart = offset + 30
    const nameEnd = nameStart + nameLength
    const name = decoder.decode(bytes.slice(nameStart, nameEnd))
    const dataStart = nameEnd + extraLength
    const dataEnd = dataStart + compressedSize
    if (!name || dataEnd > bytes.length || dataStart < nameEnd) throw new Error('Die Backup-Datei ist beschädigt oder unvollständig.')
    if (Object.prototype.hasOwnProperty.call(files, name)) throw new Error('Die Backup-Datei enthält doppelte Dateieinträge.')
    const data = bytes.slice(dataStart, dataEnd)
    if (crc32(data) !== expectedCrc) throw new Error('Die Backup-Datei ist beschädigt: Eine Prüfsumme stimmt nicht.')
    files[name] = data
    offset = dataEnd
    entryCount++
    if (entryCount > 10000) throw new Error('Das Backup enthält ungewöhnlich viele Dateien.')
  }
  if (!files['backup.json']) throw new Error('In der Datei wurde keine gültige backup.json gefunden.')
  return files
}

async function readZip(file: File): Promise<Record<string, Uint8Array>> {
  return readZipBytes(new Uint8Array(await file.arrayBuffer()))
}

async function extractZipFromPdf(file: File): Promise<Uint8Array> {
  const { PDFDocument } = await import('@cantoo/pdf-lib')
  const pdf = await PDFDocument.load(new Uint8Array(await file.arrayBuffer()))
  const attachments = await pdf.getAttachments()
  const backupAttachment = attachments.find((attachment: { name: string }) =>
    attachment.name === 'reselling-manager-backup.zip'
  )
  if (!backupAttachment) {
    throw new Error('In dieser PDF wurde kein vollständiges Reselling-Manager-Backup gefunden. Verwende bitte die unveränderte Original-PDF.')
  }
  return new Uint8Array(backupAttachment.data)
}

function pdfSafeText(value: string): string {
  return value.normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/€/g, ' EUR ')
    .replace(/£/g, ' GBP ')
    .replace(/[–—•·]/g, '-')
    .replace(/[^\x20-\x7E]/g, '?')
}

async function createBackupPdf(archive: Blob, products: Product[], receiptCount: number): Promise<File> {
  const { PDFDocument, StandardFonts, rgb } = await import('@cantoo/pdf-lib')
  const pdf = await PDFDocument.create()
  pdf.setTitle('Reselling Manager - Vollstaendiges Backup')
  pdf.setSubject('Vollstaendige Datensicherung inklusive Originalbelege')
  pdf.setCreator('Reselling Manager')
  pdf.setCreationDate(new Date())
  const regular = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const pageSize: [number, number] = [595.28, 841.89]
  const margin = 46
  const maxWidth = pageSize[0] - margin * 2
  const ink = rgb(0.12, 0.15, 0.22)
  const muted = rgb(0.38, 0.42, 0.49)
  const accent = rgb(0.25, 0.32, 0.75)
  let page = pdf.addPage(pageSize)
  let y = 790

  const addPage = () => { page = pdf.addPage(pageSize); y = 790 }
  const write = (raw: string, size = 9, font = regular, color = ink, indent = 0) => {
    const text = pdfSafeText(raw)
    const words = text.split(/\s+/).filter(Boolean)
    const lineHeight = size + 4
    let line = ''
    const draw = (value: string) => {
      if (y < 54 + lineHeight) addPage()
      page.drawText(value, { x: margin + indent, y, size, font, color })
      y -= lineHeight
    }
    for (const word of words) {
      const candidate = line ? line + ' ' + word : word
      if (line && font.widthOfTextAtSize(candidate, size) > maxWidth - indent) {
        draw(line)
        line = word
      } else {
        line = candidate
      }
    }
    if (line) draw(line)
  }
  const gap = (amount = 6) => { y -= amount; if (y < 58) addPage() }

  write('RESELLING MANAGER', 9, bold, accent)
  gap(15)
  write('Vollstaendiges Backup', 23, bold, ink)
  write('Sicherung erstellt am: ' + new Date().toLocaleString('de-DE'), 9, regular, muted)
  gap(18)
  write('Dieses PDF enthaelt eine eingebettete Wiederherstellungsdatei. Zum Wiederherstellen dieses PDF in der Website unter Einstellungen > Backup hochladen auswaehlen.', 10, bold)
  gap(12)
  write('INHALT DER SICHERUNG', 10, bold, accent)
  write('Produkte: ' + products.length)
  write('Originalbelege im privaten Cloud-Speicher: ' + receiptCount)
  write('Gespeicherte Produktdaten, Verkaufsdaten, Kosten, Mengen, Kategorien, Plattformen und Bildquellen')
  write('Währung und Design des angemeldeten Kontos')
  gap(18)
  write('PRODUKTUEBERSICHT', 11, bold, accent)
  if (products.length === 0) write('Es waren keine Produkte gespeichert.')
  for (const [index, product] of products.entries()) {
    gap(4)
    write((index + 1) + '. ' + (product.name || 'Unbenanntes Produkt') + ' - ' + product.status, 10, bold)
    write('Kategorie: ' + (product.category || '-') + ' | Plattform: ' + (product.platform || '-') + ' | Menge: ' + (product.quantity || 1))
    write('Einkauf: ' + money(product.purchasePrice) + ' | Verkauf: ' + money(product.salePrice) + ' | Versand: ' + money(product.shipping) + ' | Gebuehren: ' + money(product.fees))
    write('Kaufdatum: ' + (product.purchaseDate || '-') + ' | Verkaufsdatum: ' + (product.saleDate || '-'))
  }
  gap(18)
  write('WICHTIG: Die Wiederherstellungsdatei liegt als PDF-Anhang mit dem Namen reselling-manager-backup.zip in diesem Dokument. Bitte dieses PDF unveraendert in Dateien sichern und beim Import wieder auswaehlen. Nicht drucken oder ueber einen PDF-Editor neu exportieren.', 9, bold)
  await pdf.attach(new Uint8Array(await archive.arrayBuffer()), 'reselling-manager-backup.zip', {
    mimeType: 'application/zip',
    description: 'Vollstaendige Wiederherstellungsdatei mit Produktdaten, Website-Einstellungen und Originalbelegen.',
    creationDate: new Date(),
    modificationDate: new Date(),
  })
  const bytes = await pdf.save()
  const fileName = 'reselling-manager-backup-' + new Date().toISOString().slice(0, 10) + '.pdf'
  return new File([bytes], fileName, { type: 'application/pdf' })
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Ein Beleg konnte nicht für das Backup gelesen werden.'))
    reader.readAsDataURL(blob)
  })
}

function dataUrlToBlob(dataUrl: string): Blob {
  const match = /^data:([^;,]*);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
  if (!match) throw new Error('Die Backup-Datei enthält einen ungültigen Beleg.')
  const binary = atob(match[2])
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: match[1] || 'application/octet-stream' })
}

function App() {
  const [section, setSection] = useState<Section>('Übersicht')
  const [dataError, setDataError] = useState('')
  const [authSession, setAuthSession] = useState<Session | null>(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [authBusy, setAuthBusy] = useState(false)
  const [authError, setAuthError] = useState('')
  const [cloudReady, setCloudReady] = useState(false)
  const [cloudLoadingError, setCloudLoadingError] = useState('')
  const [cloudSyncError, setCloudSyncError] = useState('')
  const [cloudSyncState, setCloudSyncState] = useState<'idle' | 'saving' | 'synced' | 'error'>('idle')
  const [cloudLoadRetry, setCloudLoadRetry] = useState(0)
  const [cloudSyncRetry, setCloudSyncRetry] = useState(0)
  const [products, setProducts] = useState<Product[]>([])
  const [folders, setFolders] = useState<{id:string;name:string}[]>([])
  const [activeFolder, setActiveFolder] = useState<string | null>(null)
  const loadedUserIdRef = useRef<string | null>(null)
  const syncedProductsRef = useRef<Product[]>([])
  const currentProductsRef = useRef<Product[]>([])
  const settingsSnapshotRef = useRef('')
  const currentSettingsRef = useRef<{ currency: string; theme: 'light' | 'dark' }>({ currency: 'EUR', theme: 'dark' })
  const syncQueueRef = useRef<Promise<void>>(Promise.resolve())
  const [search, setSearch] = useState('')
  const [searchExpanded, setSearchExpanded] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [filter, setFilter] = useState<'Alle' | Status>('Alle')
  const [categoryFilter, setCategoryFilter] = useState<ProductCategory | 'Alle'>('Alle')
  const [showForm, setShowForm] = useState(false)
  const [editing, setEditing] = useState<Product | null>(null)
  const [selling, setSelling] = useState<Product | null>(null)
  const [mobileNav, setMobileNav] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [backupBusy, setBackupBusy] = useState(false)
  const [pendingBackupFile, setPendingBackupFile] = useState<File | null>(null)
  const [currency, setCurrency] = useState<CurrencyCode>('EUR')
  const [exchangeRates, setExchangeRates] = useState<ExchangeRateSnapshot>(() => readCachedExchangeRates())
  const [exchangeRatesLoading, setExchangeRatesLoading] = useState(false)
  const [exchangeRatesError, setExchangeRatesError] = useState('')
  const [receiptProduct, setReceiptProduct] = useState<Product | null>(null)
  const [backupMessage, setBackupMessage] = useState('')
  const backupInput = useRef<HTMLInputElement>(null)
  const [theme, setTheme] = useState<'light' | 'dark'>('dark')
  const [workspaceReveal, setWorkspaceReveal] = useState(false)
  const [toastMessage, setToastMessage] = useState<{id:number;title:string;description:string;variant:'success'|'error'|'info'} | null>(null)
  const [toastClosing, setToastClosing] = useState(false)
  const [undoProduct, setUndoProduct] = useState<Product | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const undoTimerRef = useRef<number | null>(null)
  const toastIdRef = useRef(0)
  const searchClearTimerRef = useRef<number | null>(null)
  const [searchClearing, setSearchClearing] = useState(false)
  const [favoriteProductsByUser, setFavoriteProductsByUser] = useState<Record<string,string[]>>(() => {
    if (typeof window === 'undefined') return {}
    try {
      const parsed = JSON.parse(window.localStorage.getItem(FAVORITES_STORAGE_KEY) || '{}') as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      const result: Record<string,string[]> = {}
      for (const [key, value] of Object.entries(parsed)) {
        if (Array.isArray(value)) result[key] = value.filter((id): id is string => typeof id === 'string')
      }
      return result
    } catch { return {} }
  })

  activeCurrency = currency
  activeExchangeRates = exchangeRates.rates

  const userId = authSession?.user.id || null
  const favoriteIds = useMemo(() => new Set(userId ? favoriteProductsByUser[userId] || [] : []), [favoriteProductsByUser, userId])

  useEffect(() => {
    try { window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favoriteProductsByUser)) } catch { /* local preferences remain optional */ }
  }, [favoriteProductsByUser])

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current)
    if (searchClearTimerRef.current !== null) window.clearTimeout(searchClearTimerRef.current)
  }, [])

  useEffect(() => {
    const pressedButtons = new Set<HTMLButtonElement>()
    const releasePressedButtons = () => {
      pressedButtons.forEach(button => button.classList.remove('is-pressed'))
      pressedButtons.clear()
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      const target = event.target
      if (!(target instanceof Element)) return
      const button = target.closest<HTMLButtonElement>('.app-shell button:not(:disabled), .auth-screen button:not(:disabled)')
      if (!button || button.classList.contains('hold-confirm-button')) return
      button.classList.add('is-pressed')
      pressedButtons.add(button)
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('pointerup', releasePressedButtons, true)
    document.addEventListener('pointercancel', releasePressedButtons, true)
    window.addEventListener('blur', releasePressedButtons)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('pointerup', releasePressedButtons, true)
      document.removeEventListener('pointercancel', releasePressedButtons, true)
      window.removeEventListener('blur', releasePressedButtons)
      releasePressedButtons()
    }
  }, [])

  useEffect(() => {
    if (searchExpanded) searchInputRef.current?.focus()
  }, [searchExpanded])

  useEffect(() => {
    if (!cloudReady) return
    setWorkspaceReveal(true)
    const handoffTimer = window.setTimeout(() => setWorkspaceReveal(false), 420)
    return () => window.clearTimeout(handoffTimer)
  }, [cloudReady, userId])

  async function refreshExchangeRates() {
    setExchangeRatesLoading(true)
    setExchangeRatesError('')
    try {
      const latest = await fetchEcbReferenceRates()
      setExchangeRates(latest)
      saveCachedExchangeRates(latest)
    } catch (error) {
      setExchangeRatesError(error instanceof Error ? error.message : 'Wechselkurse konnten nicht aktualisiert werden.')
    } finally {
      setExchangeRatesLoading(false)
    }
  }
  useEffect(() => { void refreshExchangeRates() }, [])

  currentProductsRef.current = products
  currentSettingsRef.current = { currency, theme }

  useEffect(() => {
    void navigator.storage?.persist?.().catch(() => false)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    activeCurrency = currency
  }, [currency, theme])

  useEffect(() => {
    let active = true
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) return
      setAuthSession(session)
      setAuthLoading(false)
      setAuthBusy(false)
      setAuthError('')
    })
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return
      if (error) setAuthError('Deine Anmeldung konnte nicht wiederhergestellt werden: ' + error.message)
      setAuthSession(data.session)
      setAuthLoading(false)
    }).catch(error => {
      if (!active) return
      setAuthError(error instanceof Error ? error.message : 'Anmeldestatus konnte nicht geladen werden.')
      setAuthLoading(false)
    })
    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  async function signInWithGoogle() {
    setAuthBusy(true)
    setAuthError('')
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
          queryParams: { prompt: 'select_account' },
        },
      })
      if (error) throw error
    } catch (error) {
      setAuthError('Die Google-Anmeldung konnte nicht gestartet werden: ' + (error instanceof Error ? error.message : 'Unbekannter Fehler'))
      setAuthBusy(false)
    }
  }

  async function signOut() {
    setAuthError('')
    setDataError('')
    try {
      const { error } = await supabase.auth.signOut()
      if (error) throw error
      loadedUserIdRef.current = null
      syncedProductsRef.current = []
      setProducts([])
      setCloudReady(false)
      setCurrency('EUR')
      setTheme('dark')
      setSection('Übersicht')
    } catch (error) {
      setDataError('Abmeldung fehlgeschlagen: ' + (error instanceof Error ? error.message : 'Unbekannter Fehler'))
    }
  }

  useEffect(() => {
    if (!userId) {
      loadedUserIdRef.current = null
      syncedProductsRef.current = []
      settingsSnapshotRef.current = ''
      setProducts([])
      setCloudReady(false)
      setCloudLoadingError('')
      setCloudSyncState('idle')
      return
    }

    let active = true
    loadedUserIdRef.current = null
    setCloudReady(false)
    setCloudLoadingError('')
    setCloudSyncError('')
    setProducts([])
    syncedProductsRef.current = []

    async function loadAccountData() {
      const [productsResult, settingsResult, foldersResult] = await Promise.all([
        supabase.from('products').select('*').eq('user_id', userId).is('deleted_at', null).order('created_at', { ascending: false }),
        supabase.from('user_settings').select('*').eq('user_id', userId).maybeSingle(),
        supabase.from('product_folders').select('id,name').eq('user_id', userId).order('name'),
      ])
      if (productsResult.error) throw productsResult.error
      if (settingsResult.error) throw settingsResult.error
      if (foldersResult.error) throw foldersResult.error
      if (!active) return

      const rows = (productsResult.data || []) as CloudProductRow[]
      const settings = settingsResult.data || { currency: 'EUR', theme: 'dark' }
      const loadedProducts = rows.map(cloudRowToProduct)
      const loadedFolders = (foldersResult.data || []) as {id:string;name:string}[]
      const missingFolders = [...new Set(loadedProducts.map(p => p.category).filter(Boolean))].filter(name => !loadedFolders.some(f => f.name === name))
      let finalFolders = loadedFolders
      if (missingFolders.length) {
        const { data: createdFolders, error: createFoldersError } = await supabase.from('product_folders').insert(missingFolders.map(name => ({user_id:userId,name}))).select('id,name')
        if (createFoldersError) throw createFoldersError
        finalFolders = [...loadedFolders, ...((createdFolders || []) as {id:string;name:string}[])]
      }
      setFolders(finalFolders)
      setActiveFolder(null)

      syncedProductsRef.current = loadedProducts
      setProducts(loadedProducts)
      setCurrency(isSupportedCurrency(settings.currency) ? settings.currency : 'EUR')
      setTheme(settings.theme === 'light' ? 'light' : 'dark')
      settingsSnapshotRef.current = JSON.stringify({
        currency: isSupportedCurrency(settings.currency) ? settings.currency : 'EUR',
        theme: settings.theme === 'light' ? 'light' : 'dark',
      })
      loadedUserIdRef.current = userId
      setCloudReady(true)
      setCloudSyncState('synced')
      setCloudLoadingError('')
    }

    void loadAccountData().catch(error => {
      if (!active) return
      setCloudLoadingError(error instanceof Error ? error.message : 'Cloud-Daten konnten nicht geladen werden.')
      setCloudReady(false)
    })

    return () => { active = false }
  }, [userId, cloudLoadRetry])

  useEffect(() => {
    if (!userId || !cloudReady) return
    let active = true
    const refreshFromCloud = async () => {
      if (!navigator.onLine) return
      const localProductsAreClean = JSON.stringify(currentProductsRef.current) === JSON.stringify(syncedProductsRef.current)
      if (localProductsAreClean) {
        const { data, error } = await supabase.from('products')
          .select('*')
          .eq('user_id', userId)
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
        if (!active || error) return
        // Re-check after the request so an edit made while it was in flight is never discarded.
        if (JSON.stringify(currentProductsRef.current) === JSON.stringify(syncedProductsRef.current)) {
          const latest = ((data || []) as CloudProductRow[]).map(cloudRowToProduct)
          syncedProductsRef.current = latest
          setProducts(latest)
        }
      }

      const localSettings = { currency, theme }
      const localSettingsAreClean = JSON.stringify(localSettings) === settingsSnapshotRef.current
      if (localSettingsAreClean) {
        const { data, error } = await supabase.from('user_settings')
          .select('*')
          .eq('user_id', userId)
          .maybeSingle()
        if (!active || error || !data) return
        const latestSettings = {
          currency: isSupportedCurrency(data.currency) ? data.currency : 'EUR',
          theme: data.theme === 'light' ? 'light' as const : 'dark' as const,
        }
        const latestSerialized = JSON.stringify(latestSettings)
        const stillClean = JSON.stringify({ currency, theme }) === settingsSnapshotRef.current
        if (stillClean && latestSerialized !== settingsSnapshotRef.current) {
          settingsSnapshotRef.current = latestSerialized
          setCurrency(latestSettings.currency)
          setTheme(latestSettings.theme)
        }
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshFromCloud()
    }
    window.addEventListener('online', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      window.removeEventListener('online', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [userId, cloudReady, currency, theme])

  useEffect(() => {
    if (!userId || !cloudReady || loadedUserIdRef.current !== userId) return
    const snapshot = products
    const timer = window.setTimeout(() => {
      syncQueueRef.current = syncQueueRef.current.catch(() => undefined).then(async () => {
        if (loadedUserIdRef.current !== userId) return
        const previous = syncedProductsRef.current
        const previousById = new Map(previous.map(item => [item.id, item]))
        const nextById = new Map(snapshot.map(item => [item.id, item]))
        const changed = snapshot.filter(item => JSON.stringify(previousById.get(item.id)) !== JSON.stringify(item))
        const removed = previous.filter(item => !nextById.has(item.id)).map(item => item.id)
        if (!changed.length && !removed.length) return

        setCloudSyncState('saving')
        setCloudSyncError('')
        try {
          for (let index = 0; index < changed.length; index += 100) {
            const batch = changed.slice(index, index + 100).map(item => productToCloudRow(item, userId))
            const { error } = await supabase.from('products').upsert(batch, { onConflict: 'id' })
            if (error) throw error
          }
          if (removed.length) {
            const { error } = await supabase.from('products').update({ deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('user_id', userId).in('id', removed)
            if (error) throw error
          }
          const nextReceiptPaths = new Set(snapshot.flatMap(item => getReceiptAttachments(item).map(receipt => receipt.path)))
          const obsoleteReceiptPaths = [...new Set(previous.flatMap(item => getReceiptAttachments(item).map(receipt => receipt.path)))]
            .filter(path => !nextReceiptPaths.has(path))
          syncedProductsRef.current = snapshot
          setCloudSyncState('synced')
          setCloudSyncError('')
          // Remove receipt objects only after their product changes are confirmed in Postgres.
          await Promise.all(obsoleteReceiptPaths.map(path => deleteProductReceipt(path).catch(() => undefined)))

          // A different device may have changed unrelated rows while this batch was being
          // written. Re-read the account after the write so this device catches up too.
          const { data: latestRows, error: latestReadError } = await supabase.from('products')
            .select('*')
            .eq('user_id', userId)
            .is('deleted_at', null)
            .order('created_at', { ascending: false })
          if (!latestReadError && loadedUserIdRef.current === userId) {
            const latestProducts = ((latestRows || []) as CloudProductRow[]).map(cloudRowToProduct)
            if (JSON.stringify(currentProductsRef.current) === JSON.stringify(snapshot)) {
              syncedProductsRef.current = latestProducts
              setProducts(latestProducts)
            }
          }
        } catch (error) {
          setCloudSyncState('error')
          setCloudSyncError(error instanceof Error ? error.message : 'Änderungen konnten nicht synchronisiert werden.')
        }
      })
    }, 350)
    return () => window.clearTimeout(timer)
  }, [products, userId, cloudReady, cloudLoadRetry, cloudSyncRetry])

  useEffect(() => {
    if (!userId || !cloudReady || loadedUserIdRef.current !== userId) return
    const settings = { currency, theme }
    const serialized = JSON.stringify(settings)
    if (serialized === settingsSnapshotRef.current) return
    const timer = window.setTimeout(() => {
      syncQueueRef.current = syncQueueRef.current.catch(() => undefined).then(async () => {
        if (loadedUserIdRef.current !== userId) return
        try {
          const { error } = await supabase.from('user_settings').upsert({
            user_id: userId,
            currency,
            theme,
            updated_at: new Date().toISOString(),
          }, { onConflict: 'user_id' })
          if (error) throw error
          settingsSnapshotRef.current = serialized
          setCloudSyncState('synced')
          setCloudSyncError('')
        } catch (error) {
          setCloudSyncState('error')
          setCloudSyncError('Einstellungen konnten nicht synchronisiert werden: ' + (error instanceof Error ? error.message : 'Unbekannter Fehler'))
        }
      })
    }, 350)
    return () => window.clearTimeout(timer)
  }, [currency, theme, userId, cloudReady, cloudLoadRetry, cloudSyncRetry])

  useEffect(() => {
    if (!userId || !cloudReady || loadedUserIdRef.current !== userId) return
    let active = true
    const refreshProducts = async () => {
      // Do not overwrite edits which are still waiting to be sent from this device.
      if (JSON.stringify(currentProductsRef.current) !== JSON.stringify(syncedProductsRef.current)) return
      const { data, error } = await supabase.from('products').select('*').eq('user_id', userId).is('deleted_at', null).order('created_at', { ascending: false })
      if (!active || error) return
      const refreshed = ((data || []) as CloudProductRow[]).map(cloudRowToProduct)
      syncedProductsRef.current = refreshed
      setProducts(refreshed)
    }
    const channel = supabase.channel('reselling-products-' + userId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products', filter: 'user_id=eq.' + userId }, () => { void refreshProducts() })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'user_settings', filter: 'user_id=eq.' + userId }, async () => {
        // Never discard locally edited settings that have not yet reached Postgres.
        if (JSON.stringify(currentSettingsRef.current) !== settingsSnapshotRef.current) return
        const { data, error } = await supabase.from('user_settings').select('*').eq('user_id', userId).maybeSingle()
        if (!active || error || !data) return
        const nextSettings = {
          currency: isSupportedCurrency(data.currency) ? data.currency : 'EUR',
          theme: (data.theme === 'light' ? 'light' : 'dark') as 'light' | 'dark',
        }
        if (JSON.stringify(nextSettings) !== settingsSnapshotRef.current) {
          settingsSnapshotRef.current = JSON.stringify(nextSettings)
          setCurrency(nextSettings.currency)
          setTheme(nextSettings.theme)
        }
      })
      .subscribe()
    return () => {
      active = false
      void supabase.removeChannel(channel)
    }
  }, [userId, cloudReady])




  async function createBackup() {
    setBackupBusy(true)
    setBackupMessage('')
    try {
      if (!userId || loadedUserIdRef.current !== userId) throw new Error('Du musst angemeldet sein, um ein vollständiges Cloud-Backup zu erstellen.')
      const uniqueReceiptPaths = [...new Set(products.flatMap(product => getReceiptAttachments(product).map(receipt => receipt.path)))]
      const receipts: LocalReceiptRecord[] = []
      for (const [index, path] of uniqueReceiptPaths.entries()) {
        const blob = await readProductReceipt(path)
        if (!blob) throw new Error('Ein Originalbeleg konnte nicht geladen werden. Das Backup wurde nicht erstellt, damit keine Daten fehlen.')
        const fileName = path.split('/').pop()?.replace(/^[^-]+-/, '') || ('beleg-' + (index + 1))
        receipts.push({ id: path, blob, name: fileName, lastModified: Date.now() })
      }
      const entries: ZipEntry[] = []
      const archivePathById = new Map<string, string>()
      const receiptManifest: BackupReceiptV3[] = []
      for (const [index, receipt] of receipts.entries()) {
        const originalExtension = receipt.name.includes('.') ? receipt.name.split('.').pop()!.toLowerCase().replace(/[^a-z0-9]/g, '') : ''
        const typeExtension = receipt.blob.type === 'application/pdf' ? 'pdf' : receipt.blob.type.startsWith('image/') ? (receipt.blob.type.split('/')[1] || 'img').replace('jpeg', 'jpg') : ''
        const extension = originalExtension || typeExtension || 'bin'
        const archivePath = 'receipts/receipt-' + (index + 1) + '.' + extension
        archivePathById.set(receipt.id, archivePath)
        receiptManifest.push({ id: receipt.id, archivePath, name: receipt.name, type: receipt.blob.type || 'application/octet-stream', lastModified: receipt.lastModified })
        entries.push({ name: archivePath, bytes: new Uint8Array(await receipt.blob.arrayBuffer()) })
      }

      const backupProducts = products.map(product => {
        const attachments = getReceiptAttachments(product).map(receipt => {
          const archivePath = archivePathById.get(receipt.path)
          if (!archivePath) throw new Error('Ein zugeordneter Originalbeleg fehlt. Das Backup wurde nicht erstellt, damit es vollständig bleibt.')
          return { ...receipt, path: 'backup:' + archivePath }
        })
        return { ...product, receiptPath: attachments[0]?.path || '', receiptAttachments: attachments }
      })

      // Never put Supabase access/refresh tokens into a portable backup file.
      const storedValues: Record<string, string> = {
        [PRODUCTS_STORAGE_KEY]: JSON.stringify(backupProducts),
        'reselling-currency': currency,
        'reselling-theme': theme,
      }

      const manifest: ResellingBackupV3 = {
        format: 'reselling-manager-backup',
        version: 3,
        createdAt: new Date().toISOString(),
        products: backupProducts,
        localStorage: storedValues,
        receipts: receiptManifest,
      }
      entries.unshift({ name: 'backup.json', bytes: new TextEncoder().encode(JSON.stringify(manifest)) })
      const archive = makeZip(entries)
      const backupFile = await createBackupPdf(archive, products, receipts.length)
      setPendingBackupFile(backupFile)
      setBackupMessage('PDF-Backup fertig. Tippe jetzt auf „PDF in Dateien sichern“, um das iOS-Teilen-Menü zu öffnen.')
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') setBackupMessage('Speichern wurde abgebrochen. Es wurde keine Datei als gesichert bestätigt.')
      else setBackupMessage(error instanceof Error ? error.message : 'PDF-Backup konnte nicht erstellt werden.')
    } finally {
      setBackupBusy(false)
    }
  }

  async function shareBackupFile() {
    const file = pendingBackupFile
    if (!file) return
    if (!navigator.share || typeof navigator.canShare !== 'function' || !navigator.canShare({ files: [file] })) {
      setBackupMessage('Teilen von Dateien wird in diesem Browser nicht unterstützt. Nutze „PDF herunterladen“ und anschließend das Teilen-Menü der PDF in Safari.')
      return
    }
    try {
      // navigator.share must be invoked immediately in the tap handler, before any await.
      const shareResult = navigator.share({ files: [file], title: 'Reselling Manager Backup' })
      await shareResult
      setBackupMessage('Teilen-Menü geschlossen. Wähle dort „In Dateien sichern“, wenn du die PDF ablegen möchtest.')
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') setBackupMessage('Teilen abgebrochen. Die fertige PDF bleibt hier bereit.')
      else setBackupMessage('Das Teilen-Menü konnte nicht geöffnet werden. Nutze alternativ „PDF herunterladen“.')
    }
  }

  function downloadBackupFile() {
    if (!pendingBackupFile) return
    const url = URL.createObjectURL(pendingBackupFile)
    const link = document.createElement('a')
    link.href = url
    link.download = pendingBackupFile.name
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 60000)
    setBackupMessage('PDF-Download wurde gestartet. Auf dem iPhone kannst du die Datei anschließend in Safari über Teilen > In Dateien sichern ablegen.')
  }

  async function restoreBackup(file?: File) {
    if (!file) return
    setBackupBusy(true)
    setBackupMessage('')
    const createdPaths: string[] = []
    const previousProducts = syncedProductsRef.current
    const previousSettings = { currency, theme }
    let restoreDatabaseStarted = false
    let restoreCommitted = false
    try {
      let restoredProducts: Product[]
      const receiptFiles: Record<string, { name: string; type: string; bytes: Uint8Array; lastModified?: number }> = {}
      let storageSnapshot: Record<string, string> | null = null
      const lowerName = file.name.toLowerCase()

      if (lowerName.endsWith('.pdf') || file.type === 'application/pdf') {
        const archiveBytes = await extractZipFromPdf(file)
        const archive = readZipBytes(archiveBytes)
        const manifest = JSON.parse(new TextDecoder().decode(archive['backup.json'])) as Partial<ResellingBackupV3> & { version?: number }
        if (manifest.format !== 'reselling-manager-backup' || !Array.isArray(manifest.products)) throw new Error('Die PDF enthält keine gültigen Reselling-Manager-Produktdaten.')
        if (manifest.version !== 3 || !Array.isArray(manifest.receipts) || !manifest.localStorage || typeof manifest.localStorage !== 'object') {
          throw new Error('Die PDF enthält ein älteres oder unvollständiges Backupformat. Bitte die Original-PDF eines aktuellen Backups verwenden.')
        }
        restoredProducts = manifest.products
        storageSnapshot = manifest.localStorage
        for (const receipt of manifest.receipts) {
          if (!receipt || typeof receipt.archivePath !== 'string' || typeof receipt.name !== 'string' || typeof receipt.type !== 'string') {
            throw new Error('Die PDF enthält einen ungültigen Belegdatensatz.')
          }
          const data = archive[receipt.archivePath]
          if (!data) throw new Error('Ein Originalbeleg fehlt in der PDF. Deine bisherigen Daten bleiben unverändert.')
          receiptFiles[receipt.archivePath] = { name: receipt.name, type: receipt.type, bytes: data, lastModified: receipt.lastModified }
        }
      } else if (lowerName.endsWith('.zip') || file.type === 'application/zip' || file.type === 'application/x-zip-compressed') {
        const archive = await readZip(file)
        const manifestBytes = archive['backup.json']
        if (!manifestBytes) throw new Error('In der ZIP-Datei wurde keine backup.json gefunden.')
        const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as Partial<ResellingBackupV3> & { version?: number }
        if (manifest.format !== 'reselling-manager-backup' || !Array.isArray(manifest.products)) throw new Error('Diese ZIP-Datei ist kein gültiges Reselling-Manager-Backup.')
        restoredProducts = manifest.products
        if (manifest.version === 3) {
          if (!Array.isArray(manifest.receipts) || !manifest.localStorage || typeof manifest.localStorage !== 'object') throw new Error('Das Backup enthält unvollständige Speicherinformationen.')
          storageSnapshot = manifest.localStorage
          for (const receipt of manifest.receipts) {
            if (!receipt || typeof receipt.archivePath !== 'string' || typeof receipt.name !== 'string' || typeof receipt.type !== 'string') throw new Error('Das Backup enthält einen ungültigen Belegdatensatz.')
            const data = archive[receipt.archivePath]
            if (!data) throw new Error('Ein Originalbeleg fehlt im Backup. Deine bisherigen Daten bleiben unverändert.')
            receiptFiles[receipt.archivePath] = { name: receipt.name, type: receipt.type, bytes: data, lastModified: receipt.lastModified }
          }
        } else if (manifest.version === 2) {
          for (const product of restoredProducts) {
            const path = typeof product.receiptPath === 'string' && product.receiptPath.startsWith('backup:') ? product.receiptPath.slice(7) : ''
            if (!path) continue
            const data = archive[path]
            if (!data) throw new Error('Ein zugeordneter Beleg fehlt im Backup. Deine bisherigen Daten bleiben unverändert.')
            const extension = path.split('.').pop()?.toLowerCase() || 'bin'
            const type = extension === 'pdf' ? 'application/pdf' : extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg' : extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : 'application/octet-stream'
            receiptFiles[path] = { name: path.split('/').pop() || 'beleg', type, bytes: data }
          }
        } else {
          throw new Error('Diese ZIP-Datei verwendet eine nicht unterstützte Backup-Version.')
        }
      } else {
        const parsed = JSON.parse(await file.text()) as Partial<ResellingBackupV1>
        if (parsed.format !== 'reselling-manager-backup' || parsed.version !== 1 || !Array.isArray(parsed.products) || !parsed.receipts || typeof parsed.receipts !== 'object') {
          throw new Error('Diese Datei ist weder ein PDF-Backup noch ein gültiges älteres JSON-Backup.')
        }
        restoredProducts = parsed.products
        for (const [path, receipt] of Object.entries(parsed.receipts)) {
          if (!receipt || typeof receipt.data !== 'string' || typeof receipt.name !== 'string' || typeof receipt.type !== 'string') throw new Error('Das JSON-Backup enthält einen beschädigten Beleg.')
          const blob = dataUrlToBlob(receipt.data)
          receiptFiles[path] = { name: receipt.name, type: receipt.type, bytes: new Uint8Array(await blob.arrayBuffer()) }
        }
      }

      if (!restoredProducts.every(product => product && typeof product.id === 'string' && typeof product.name === 'string')) throw new Error('Das Backup enthält ungültige Produktdaten.')
      if (!window.confirm('Die Produkte aus dem Backup werden mit deinem aktuellen Cloud-Bestand zusammengeführt. Bestehende Produkte mit gleicher ID werden durch die Backup-Version aktualisiert. Andere Produkte bleiben erhalten. Möchtest du fortfahren?')) return

      if (!userId || loadedUserIdRef.current !== userId) throw new Error('Du musst angemeldet sein, um ein Backup wiederherzustellen.')
      const newPaths: Record<string, string> = {}
      for (const [archivePath, receipt] of Object.entries(receiptFiles)) {
        const fileOptions: FilePropertyBag = { type: receipt.type, lastModified: typeof receipt.lastModified === 'number' ? receipt.lastModified : Date.now() }
        const path = await uploadCloudReceipt(userId, new File([receipt.bytes], receipt.name, fileOptions))
        createdPaths.push(path)
        newPaths[archivePath] = path
      }

      const finalProducts = normalizeProductUnits(restoredProducts.map(product => {
        const attachments = getReceiptAttachments(product).map(receipt => {
          const oldPath = receipt.path
          const key = oldPath.startsWith('backup:') ? oldPath.slice(7) : oldPath
          if (key && receiptFiles[key] && !newPaths[key]) throw new Error('Ein Beleg konnte nicht wiederhergestellt werden.')
          if ((oldPath.startsWith('local:') || oldPath.startsWith('backup:')) && !newPaths[key]) throw new Error('Ein Beleg fehlt im Backup. Deine bisherigen Daten bleiben unverändert.')
          return { ...receipt, path: newPaths[key] || oldPath }
        })
        return { ...product, receiptPath: attachments[0]?.path || '', receiptAttachments: attachments }
      }))

      // Restore only app preferences. Never clear localStorage: the PKCE session
      // must survive. Compute imported values before writing because React state
      // updates do not take effect synchronously.
      const restoredSettings = { ...previousSettings }
      if (storageSnapshot) {
        const restoredCurrency = storageSnapshot['reselling-currency']
        const restoredTheme = storageSnapshot['reselling-theme']
        if (isSupportedCurrency(restoredCurrency)) restoredSettings.currency = restoredCurrency
        if (restoredTheme === 'light' || restoredTheme === 'dark') restoredSettings.theme = restoredTheme
      }

      restoreDatabaseStarted = true
      const { error: settingsWriteError } = await supabase.from('user_settings').upsert({
        user_id: userId,
        currency: restoredSettings.currency,
        theme: restoredSettings.theme,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id' })
      if (settingsWriteError) throw settingsWriteError

      const productRows = finalProducts.map(product => productToCloudRow(product, userId))
      if (productRows.length) {
        const { error } = await supabase.from('products').upsert(productRows, { onConflict: 'id' })
        if (error) throw error
      }
      // Merge the imported backup into the current account instead of deleting
      // records not present in this file. This also allows backups from multiple
      // devices to be restored one after another without losing earlier imports.
      const { data: mergedRows, error: readMergedError } = await supabase.from('products')
        .select('*')
        .eq('user_id', userId)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
      if (readMergedError) throw readMergedError
      const mergedProducts = ((mergedRows || []) as CloudProductRow[]).map(cloudRowToProduct)

      setCurrency(restoredSettings.currency)
      setTheme(restoredSettings.theme)
      syncedProductsRef.current = mergedProducts
      settingsSnapshotRef.current = JSON.stringify(restoredSettings)
      setProducts(mergedProducts)
      restoreCommitted = true
      const nextReceiptPaths = new Set(mergedProducts.flatMap(item => getReceiptAttachments(item).map(receipt => receipt.path)))
      const obsoleteReceiptPaths = [...new Set(previousProducts.flatMap(item => getReceiptAttachments(item).map(receipt => receipt.path)))]
        .filter(path => !nextReceiptPaths.has(path))
      await Promise.all(obsoleteReceiptPaths.map(path => deleteProductReceipt(path).catch(() => undefined)))
      setCloudSyncState('synced')
      const restoreMessage = 'Backup erfolgreich zusammengeführt: ' + finalProducts.length + ' Produkte importiert, ' + mergedProducts.length + ' Produkte insgesamt im Konto. ' + Object.keys(newPaths).length + ' Originalbelege wurden übertragen.'
      setBackupMessage(restoreMessage)
      showToast('Backup wiederhergestellt', finalProducts.length + ' Produkte wurden importiert.')
    } catch (error) {
      let rollbackFailed = false
      if (!restoreCommitted && restoreDatabaseStarted && userId) {
        try {
          if (previousProducts.length) {
            const { error: rollbackWriteError } = await supabase.from('products').upsert(
              previousProducts.map(product => productToCloudRow(product, userId)),
              { onConflict: 'id' },
            )
            if (rollbackWriteError) throw rollbackWriteError
          }
          const { data: rowsAfterRollback, error: rollbackReadError } = await supabase.from('products').select('id').eq('user_id', userId)
          if (rollbackReadError) throw rollbackReadError
          const previousIds = new Set(previousProducts.map(product => product.id))
          const insertedIds = (rowsAfterRollback || []).map((row: { id: string }) => row.id).filter((id: string) => !previousIds.has(id))
          if (insertedIds.length) {
            const { error: rollbackDeleteError } = await supabase.from('products').update({ deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('user_id', userId).in('id', insertedIds)
            if (rollbackDeleteError) throw rollbackDeleteError
          }
          const { error: settingsRollbackError } = await supabase.from('user_settings').upsert({
            user_id: userId,
            currency: previousSettings.currency,
            theme: previousSettings.theme,
            updated_at: new Date().toISOString(),
          }, { onConflict: 'user_id' })
          if (settingsRollbackError) throw settingsRollbackError
        } catch {
          rollbackFailed = true
        }
      }
      if (!restoreCommitted) await Promise.all(createdPaths.map(path => deleteProductReceipt(path).catch(() => undefined)))
      const detail = error instanceof Error ? error.message : 'Backup konnte nicht wiederhergestellt werden.'
      const restoreError = rollbackFailed ? detail + ' Zusätzlich konnte die vorherige Cloud-Version nicht vollständig automatisch wiederhergestellt werden. Bitte prüfe deine Daten, bevor du erneut importierst.' : detail
      setBackupMessage(restoreError)
      showToast('Backup-Wiederherstellung fehlgeschlagen', restoreError, 'error')
    } finally {
      setBackupBusy(false)
      if (backupInput.current) backupInput.current.value = ''
    }
  }

  const sold = products.filter(p => p.status === 'Verkauft')
  const stock = products.filter(p => p.status === 'Auf Lager')
  const revenue = sold.reduce((sum, p) => sum + p.salePrice, 0)
  const totalProfit = sold.reduce((sum, p) => sum + profit(p), 0)
  const investment = stock.reduce((sum, p) => sum + p.purchasePrice, 0)
  const stockUnits = stock.reduce((sum, p) => sum + (p.quantity || 1), 0)

  function showToast(title: string, description = '', variant: 'success'|'error'|'info' = 'success') {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    if (title !== 'Produkt gelöscht') {
      if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
      setUndoProduct(null)
    }
    toastIdRef.current += 1
    setToastClosing(false)
    setToastMessage({ id: toastIdRef.current, title, description, variant })
    toastTimerRef.current = window.setTimeout(dismissToast, 4200)
  }

  function dismissToast() {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current)
    undoTimerRef.current = null
    setUndoProduct(null)
    setToastClosing(true)
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null)
      setToastClosing(false)
      toastTimerRef.current = null
    }, 190)
  }

  function undoProductDelete() {
    if (!undoProduct) return
    const restored = undoProduct
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current)
    undoTimerRef.current = null
    setUndoProduct(null)
    setProducts(current => current.some(product => product.id === restored.id) ? current : [restored, ...current])
    showToast('Löschen rückgängig', restored.name + ' wurde wiederhergestellt.')
  }

  function toggleFavorite(product: Product) {
    if (!userId) return
    const wasFavorite = (favoriteProductsByUser[userId] || []).includes(product.id)
    setFavoriteProductsByUser(current => {
      const ids = current[userId] || []
      return { ...current, [userId]: wasFavorite ? ids.filter(id => id !== product.id) : [...ids, product.id] }
    })
    showToast(wasFavorite ? 'Aus Merkliste entfernt' : 'Zur Merkliste hinzugefügt', product.name, wasFavorite ? 'info' : 'success')
  }

  function clearSearch() {
    if (!search) return
    if (searchClearTimerRef.current !== null) window.clearTimeout(searchClearTimerRef.current)
    setSearchClearing(true)
    searchClearTimerRef.current = window.setTimeout(() => {
      setSearch('')
      setSearchClearing(false)
      setSearchExpanded(false)
      searchClearTimerRef.current = null
    }, 220)
  }

  const visibleProducts = useMemo(() => products.filter(p => {
    const matchesSearch = [p.name, p.category, p.platform].join(' ').toLowerCase().includes(search.toLowerCase())
    const matchesStatus = filter === 'Alle' || p.status === filter
    const matchesCategory = categoryFilter === 'Alle' || p.category === categoryFilter
    return matchesSearch && matchesStatus && matchesCategory
  }), [products, search, filter, categoryFilter])

  async function saveProduct(batch: Product[], invoiceFile?: File | null, productPhotoFile?: File | null, additionalReceiptFiles: Array<{file:File;label:string}> = [], invoiceLabel = 'Rechnung'): Promise<boolean> {
    if (batch.length === 0) return false
    setDataError('')
      let receiptPath = batch[0].receiptPath || ''
      let receiptAttachments = getReceiptAttachments(batch[0])

    try {
      if (!userId) throw new Error('Deine Sitzung ist abgelaufen. Bitte melde dich erneut an.')
      if (invoiceFile) {
        receiptPath = await uploadCloudReceipt(userId, invoiceFile)
        receiptAttachments = [...receiptAttachments.filter(item => item.path !== receiptPath), { id: crypto.randomUUID(), path: receiptPath, label: invoiceLabel, fileName: invoiceFile.name }]
      }
      for (const attachment of additionalReceiptFiles) {
        const path = await uploadCloudReceipt(userId, attachment.file)
        receiptAttachments.push({ id: crypto.randomUUID(), path, label: attachment.label, fileName: attachment.file.name })
        if (!receiptPath) receiptPath = path
      }
      if (productPhotoFile) {
        const extension = (productPhotoFile.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg'
        const photoPath = `${userId}/${crypto.randomUUID()}.${extension}`
        const { error: photoUploadError } = await supabase.storage.from('product-images').upload(photoPath, productPhotoFile, { contentType: productPhotoFile.type || 'image/jpeg', upsert: false })
        if (photoUploadError) throw photoUploadError
        const { data: photoUrlData } = supabase.storage.from('product-images').getPublicUrl(photoPath)
        batch = batch.map(product => ({ ...product, imageUrl: photoUrlData.publicUrl, imageAttribution: 'Eigenes Foto', imageLicense: '' }))
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Der Beleg oder das Produktfoto konnte nicht in der Cloud gespeichert werden.'
      setDataError(message)
      showToast('Speichern fehlgeschlagen', message, 'error')
      return false
    }

    const savedRows = batch.map(product => ({ ...product, receiptPath, receiptAttachments }))
    setProducts(current => editing
      ? current.map(product => product.id === savedRows[0].id ? savedRows[0] : product)
      : [...savedRows, ...current])

    setShowForm(false)
    setEditing(null)
    showToast(editing ? 'Produkt aktualisiert' : savedRows.length === 1 ? 'Produkt hinzugefügt' : savedRows.length + ' Produkte hinzugefügt', editing ? 'Deine Änderungen wurden übernommen.' : 'Dein Bestand wurde aktualisiert.')
    return true
  }

  function editProduct(product: Product) { setEditing(product); setShowForm(true) }
  function saveSale(values: { salePrice: number; shipping: number; fees: number; saleDate: string }) {
    if (!selling) return
    setProducts(current => current.map(item => item.id === selling.id
      ? { ...item, ...values, status: 'Verkauft' as Status }
      : item))
    showToast('Verkauf gespeichert', selling.name + ' ist jetzt in deiner Verkaufshistorie.')
    setSelling(null)
  }
  async function deleteProduct(id: string) {
    const deletedProduct = products.find(product => product.id === id)
    if (!deletedProduct) return
    setUndoProduct(deletedProduct)
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current)
    undoTimerRef.current = window.setTimeout(() => {
      setUndoProduct(null)
      undoTimerRef.current = null
    }, 4200)
    setProducts(current => current.filter(p => p.id !== id))
    showToast('Produkt gelöscht', deletedProduct.name, 'info')
  }
  function openNew() { setEditing(null); setShowForm(true) }
  async function createFolder() {
    const name = window.prompt('Name des neuen Ordners?')?.trim()
    if (!name || folders.some(f => f.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return
    const { data, error } = await supabase.from('product_folders').insert({ user_id:userId, name }).select('id,name').single()
    if (error) { setDataError('Ordner konnte nicht erstellt werden: '+error.message); showToast('Ordner nicht erstellt', error.message, 'error'); return }
    setFolders(current => [...current, data].sort((a,b)=>a.name.localeCompare(b.name,'de')))
    showToast('Ordner erstellt', data.name)
  }
  async function renameFolder(folder:{id:string;name:string}) {
    const name = window.prompt('Neuer Ordnername:', folder.name)?.trim()
    if (!name || name===folder.name || folders.some(f=>f.id!==folder.id&&f.name.toLocaleLowerCase()===name.toLocaleLowerCase())) return
    const { error } = await supabase.from('product_folders').update({name}).eq('id',folder.id).eq('user_id',userId)
    if (error) { setDataError('Ordner konnte nicht umbenannt werden: '+error.message); showToast('Umbenennen fehlgeschlagen', error.message, 'error'); return }
    setFolders(current=>current.map(f=>f.id===folder.id?{...f,name}:f))
    showToast('Ordner umbenannt', name)
    setProducts(current=>current.map(p=>p.category===folder.name?{...p,category:name}:p))
    if(activeFolder===folder.name)setActiveFolder(name)
  }
  async function deleteFolder(folder:{id:string;name:string}) {
    if (!window.confirm('Ordner „'+folder.name+'“ löschen? Die Produkte werden nach „Unsortiert“ verschoben.')) return
    const { error } = await supabase.from('product_folders').delete().eq('id',folder.id).eq('user_id',userId)
    if (error) { setDataError('Ordner konnte nicht gelöscht werden: '+error.message); showToast('Ordner nicht gelöscht', error.message, 'error'); return }
    setFolders(current=>current.filter(f=>f.id!==folder.id))
    showToast('Ordner gelöscht', folder.name + ' wurde entfernt.', 'info')
    setProducts(current=>current.map(p=>p.category===folder.name?{...p,category:'Unsortiert'}:p))
    if(activeFolder===folder.name)setActiveFolder(null)
  }


  const navItems: { label: Section; icon: typeof LayoutDashboard }[] = [
    { label: 'Übersicht', icon: LayoutDashboard },
    { label: 'Produkte', icon: Package },
    { label: 'Verkäufe', icon: ShoppingBag },
    { label: 'Auswertungen', icon: ChartNoAxesCombined },
    { label: 'Account Generator', icon: Sparkles },
  ]

  if (authLoading) {
    return <main className="auth-screen"><section className="auth-card auth-loading-card"><LoaderCircle size={28} className="spin"/><p>Anmeldestatus wird geprüft …</p></section></main>
  }
  if (!authSession) {
    return <AuthScreen busy={authBusy} error={authError} onGoogleSignIn={() => void signInWithGoogle()}/>
  }
  if (!cloudReady) {
    if (cloudLoadingError) {
      return <main className="auth-screen"><section className="auth-card auth-loading-card">
        <h1>Cloud-Daten konnten nicht geladen werden.</h1>
        <p className="auth-description">{cloudLoadingError}</p>
        <button className="auth-google-button" onClick={() => setCloudLoadRetry(value => value + 1)}>Erneut versuchen</button>
        <button className="auth-secondary-button" onClick={() => void signOut()}>Abmelden</button>
      </section></main>
    }
    return <main className="workspace-loading" aria-busy="true" aria-label="Workspace wird geladen">
      <div className="workspace-skeleton-shell">
        <aside className="workspace-skeleton-sidebar">
          <div className="skeleton-brand"><span className="skeleton-block skeleton-brand-mark"/><span className="skeleton-block skeleton-brand-name"/></div>
          <span className="skeleton-block skeleton-caption"/><span className="skeleton-block skeleton-nav-line"/><span className="skeleton-block skeleton-nav-line"/><span className="skeleton-block skeleton-nav-line"/><span className="skeleton-block skeleton-nav-line"/><span className="skeleton-block skeleton-sidebar-account"/>
        </aside>
        <section className="workspace-skeleton-content">
          <div className="skeleton-topbar"><span className="skeleton-block skeleton-topbar-line"/><span className="skeleton-block skeleton-topbar-avatar"/></div>
          <div className="skeleton-page">
            <div className="skeleton-heading"><span className="skeleton-block skeleton-title"/><span className="skeleton-block skeleton-subtitle"/></div>
            <div className="skeleton-metrics">{Array.from({length:4},(_,index)=><span className="skeleton-block skeleton-metric" key={index}/>)}</div>
            <div className="skeleton-panels"><span className="skeleton-block skeleton-panel-large"/><span className="skeleton-block skeleton-panel-small"/></div>
            <div className="skeleton-loading-label"><span className="organic-loader-dot"/><span className="shimmer-label">Dein persönlicher Workspace wird geladen …</span></div>
          </div>
        </section>
      </div>
    </main>
  }

  return (
    <div className="app-shell">
      {workspaceReveal && <div className="workspace-loading workspace-handoff-overlay" aria-hidden="true">
        <div className="workspace-skeleton-shell">
          <aside className="workspace-skeleton-sidebar">
            <div className="skeleton-brand"><span className="skeleton-block skeleton-brand-mark"/><span className="skeleton-block skeleton-brand-name"/></div>
            <span className="skeleton-block skeleton-caption"/><span className="skeleton-block skeleton-nav-line"/><span className="skeleton-block skeleton-nav-line"/><span className="skeleton-block skeleton-nav-line"/><span className="skeleton-block skeleton-nav-line"/><span className="skeleton-block skeleton-sidebar-account"/>
          </aside>
          <section className="workspace-skeleton-content">
            <div className="skeleton-topbar"><span className="skeleton-block skeleton-topbar-line"/><span className="skeleton-block skeleton-topbar-avatar"/></div>
            <div className="skeleton-page"><div className="skeleton-heading"><span className="skeleton-block skeleton-title"/><span className="skeleton-block skeleton-subtitle"/></div><div className="skeleton-metrics">{Array.from({length:4},(_,index)=><span className="skeleton-block skeleton-metric" key={index}/>)}</div><div className="skeleton-panels"><span className="skeleton-block skeleton-panel-large"/><span className="skeleton-block skeleton-panel-small"/></div></div>
          </section>
        </div>
      </div>}
      <aside id="app-sidebar" className={mobileNav ? 'sidebar sidebar-open' : 'sidebar'}>
        <div className="brand"><div className="brand-symbol">r.</div><span>resell<span className="brand-muted">manager</span></span><button className="mobile-close" onClick={() => setMobileNav(false)}><X size={18}/></button></div>
        <div className="nav-caption">MENÜ</div>
        <nav className="navigation">
          {navItems.map(({ label, icon: Icon }) => (
            <button key={label} className={section === label ? 'nav-link selected' : 'nav-link'} onClick={() => { setSection(label); setMobileNav(false) }}>
              <Icon size={18}/><span>{label}</span>{label === 'Produkte' && products.length > 0 && <span className="nav-count">{products.length}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-spacer"/>
        <button className={section === 'Einstellungen' ? 'nav-link selected' : 'nav-link'} onClick={() => setSection('Einstellungen')}><Settings size={18}/><span>Einstellungen</span></button>
        <button className="profile-card" onClick={() => { setSection(current => current === 'Einstellungen' ? 'Übersicht' : 'Einstellungen'); setMobileNav(false) }} title="Kontoeinstellungen öffnen oder schließen">
          <div className="profile-avatar">{(authSession?.user.user_metadata?.full_name || authSession?.user.email || 'R').toString().slice(0, 1).toUpperCase()}</div>
          <div className="profile-copy"><strong>{authSession?.user.user_metadata?.full_name || 'Mein Konto'}</strong><span>{authSession?.user.email}</span></div>
          <ChevronDown size={15} className="profile-chevron"/>
        </button>
      </aside>

      {mobileNav && <button className="mobile-backdrop" aria-label="Menü schließen" onClick={() => setMobileNav(false)}/>}

      <nav className="mobile-bottom-nav" aria-label="Hauptnavigation">
        {navItems.slice(0, 2).map(({ label, icon: Icon }) => (
          <button
            key={label}
            type="button"
            className={section === label ? 'mobile-bottom-link selected' : 'mobile-bottom-link'}
            aria-current={section === label ? 'page' : undefined}
            onClick={() => { setSection(label); setMobileNav(false) }}
          >
            <Icon size={20} strokeWidth={section === label ? 2.3 : 1.9}/>
            <span>{label}</span>
          </button>
        ))}
        <button
          type="button"
          className="mobile-bottom-add squash-toggle"
          aria-label="Produkt hinzufügen"
          title="Produkt hinzufügen"
          onClick={() => { setMobileNav(false); openNew() }}
        >
          <Plus size={25} strokeWidth={2.4}/>
        </button>
        {navItems.slice(2).map(({ label, icon: Icon }) => (
          <button
            key={label}
            type="button"
            className={section === label ? 'mobile-bottom-link selected' : 'mobile-bottom-link'}
            aria-current={section === label ? 'page' : undefined}
            onClick={() => { setSection(label); setMobileNav(false) }}
          >
            <Icon size={20} strokeWidth={section === label ? 2.3 : 1.9}/>
            <span>{label}</span>
          </button>
        ))}
      </nav>

      <main className="main-area">
        <header className="topbar">
          <button className={mobileNav ? 'mobile-menu is-open' : 'mobile-menu'} onClick={() => setMobileNav(value => !value)} aria-label={mobileNav ? 'Menü schließen' : 'Menü öffnen'} aria-expanded={mobileNav} aria-controls="app-sidebar"><span className="motion-icon-crossfade" key={mobileNav ? 'menu-close' : 'menu-open'}>{mobileNav ? <X size={19}/> : <Menu size={20}/>}</span></button>
          <div className="breadcrumbs"><span>Workspace</span><b>/</b><strong className="motion-text-swap" key={section}>{section}</strong></div>
          <div className="topbar-right"><span className={`local-status sync-${cloudSyncState}`} role="status" aria-live="polite" title={cloudSyncError || (cloudSyncState === 'saving' ? 'Änderungen werden gespeichert' : cloudSyncState === 'error' ? 'Die letzte Synchronisierung ist fehlgeschlagen' : 'Deine Daten sind in der Cloud gespeichert')}>
            <span className="sync-status-icon" key={`sync-icon-${cloudSyncState}`} aria-hidden="true">{cloudSyncState === 'saving' ? <LoaderCircle size={13} className="spin"/> : cloudSyncState === 'error' ? <AlertCircle size={13}/> : <CheckCircle2 size={13}/>}</span>
            <span className={cloudSyncState === 'saving' ? 'sync-state-label is-shimmering' : 'sync-state-label'} key={`sync-text-${cloudSyncState}`}>{cloudSyncState === 'saving' ? 'Synchronisiere …' : cloudSyncState === 'error' ? 'Sync-Fehler' : cloudSyncState === 'idle' ? 'Cloud verbunden' : 'Cloud aktuell'}</span>
          </span><button className="top-icon" aria-label="Hilfe" title="Hilfe" onClick={() => setShowHelp(true)}><CircleHelp size={18}/></button><button className="theme-toggle squash-toggle" aria-label={theme === 'dark' ? 'Helles Design aktivieren' : 'Dark Mode aktivieren'} title={theme === 'dark' ? 'Helles Design' : 'Dark Mode'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}><span className="motion-icon-crossfade" key={theme}>{theme === 'dark' ? <Sun size={16}/> : <Moon size={16}/>}</span></button><button className="top-avatar top-avatar-button" onClick={() => setSection(current => current === 'Einstellungen' ? 'Übersicht' : 'Einstellungen')} title="Einstellungen öffnen oder schließen" aria-expanded={section === 'Einstellungen'}>{(authSession?.user.user_metadata?.full_name || authSession?.user.email || 'R').toString().slice(0, 1).toUpperCase()}</button></div>
        </header>

        <div className="page-wrap">
          {dataError && <div className="app-alert error" role="alert">{dataError}</div>}
          {cloudSyncError && <div className="app-alert error" role="alert">Cloud-Synchronisierung fehlgeschlagen: {cloudSyncError} <button type="button" onClick={() => { setCloudSyncError(''); setCloudSyncRetry(value => value + 1) }}>Erneut versuchen</button></div>}
          {section === 'Übersicht' && (
            <>
              <div className="page-header motion-page-intro" key={section}><div className="page-header-copy"><div className="overline">DEIN BUSINESS AUF EINEN BLICK</div><h1>Übersicht</h1><p>Willkommen zurück. Hier ist dein aktueller Überblick.</p></div><button className="button-primary magnetic-button" onPointerMove={handleMagneticPointerMove} onPointerLeave={resetMagneticPointer} onClick={openNew}><Plus size={17}/> Produkt hinzufügen</button></div>
              <div className="metric-grid">
                <Metric icon={<Wallet size={19}/>} label="Gesamtgewinn" value={money(totalProfit)} detail="Aus abgeschlossenen Verkäufen" tone="violet"/>
                <Metric icon={<ArrowDownToLine size={19}/>} label="Umsatz" value={money(revenue)} detail="Erzielter Verkaufserlös" tone="blue"/>
                <Metric icon={<Package size={19}/>} label="Aktiver Bestand" value={String(stockUnits)} detail={`${money(investment)} Einkaufspreis im Lager`} tone="amber"/>
                <Metric icon={<CheckCircle2 size={19}/>} label="Verkaufte Produkte" value={String(sold.length)} detail="Erfolgreich abgeschlossen" tone="green"/>
              </div>
              <div className="dashboard-grid">
                <section className="panel performance-panel">
                  <div className="panel-title-row"><div><h2>Deine Performance</h2><p>Umsatz und Gewinn aus deinen Verkäufen</p></div><span className="range-label">GESAMTZEITRAUM</span></div>
                  {sold.length === 0 ? <EmptyState icon={<ChartNoAxesCombined size={22}/>} title="Noch keine Verkaufsdaten" text="Jedes einzelne Exemplar kann separat verkauft werden. Die Übersicht zeigt deine gesamten Kennzahlen."/> : <div className="performance-numbers"><div><span>Umsatz</span><strong className="number-pop" key={money(revenue)}>{money(revenue)}</strong></div><div><span>Gewinn</span><strong className={totalProfit >= 0 ? 'positive number-pop' : 'negative number-pop'} key={money(totalProfit)}>{money(totalProfit)}</strong></div><div><span>Ø Gewinn / Verkauf</span><strong className="number-pop" key={money(totalProfit / sold.length)}>{money(totalProfit / sold.length)}</strong></div></div>}
                  <div className="panel-divider"/><div className="mini-legend"><span><i className="legend-blue"/> Umsatz</span><span><i className="legend-violet"/> Gewinn</span></div>
                </section>
                <section className="panel quick-panel"><div className="panel-title-row"><div><h2>Schnellübersicht</h2><p>Deine offenen Bestände</p></div><Box size={18} className="muted-icon"/></div><div className="quick-row"><span>Stück auf Lager</span><strong>{stockUnits}</strong></div><div className="quick-row"><span>Verkaufte Produkte</span><strong>{sold.length}</strong></div><div className="quick-row"><span>Investiertes Kapital</span><strong>{money(investment)}</strong></div><button className="subtle-button" onClick={() => setSection('Produkte')}>Bestand ansehen <ArrowUpRight size={15}/></button></section>
              </div>
              <section className="panel recent-panel"><div className="panel-title-row"><div><h2>Zuletzt hinzugefügt</h2><p>Deine neuesten Produkte</p></div><button className="text-action" onClick={() => setSection('Produkte')}>Alle Produkte ansehen <ArrowUpRight size={14}/></button></div>
                {products.length === 0 ? <EmptyState icon={<Package size={22}/>} title="Dein Reselling startet hier" text="Lege dein erstes Produkt an und behalte Einkauf, Verkauf und Gewinn im Blick." action={<button className="button-secondary" onClick={openNew}><Plus size={15}/> Erstes Produkt anlegen</button>}/> : <ProductTable products={products.slice(0, 5)} onEdit={editProduct} onDelete={deleteProduct} onSell={setSelling} onReceipt={setReceiptProduct} favoriteIds={favoriteIds} onToggleFavorite={toggleFavorite}/>}
              </section>
            </>
          )}

          {section === 'Produkte' && (
            <>
              <div className="page-header motion-page-intro" key={section}><div className="page-header-copy"><div className="overline">INVENTAR VERWALTEN</div><h1>Produkte</h1><p>Verwalte deine Einkäufe, Bestände und Verkäufe.</p></div><button className="button-primary magnetic-button" onPointerMove={handleMagneticPointerMove} onPointerLeave={resetMagneticPointer} onClick={openNew}><Plus size={17}/> Produkt hinzufügen</button></div>
              <div className="panel inventory-panel">
                {!activeFolder ? <>
                  <div className="folder-toolbar"><div><h2>Deine Ordner</h2><p>Produkte nach deinen eigenen Kategorien organisiert.</p></div><button className="button-primary magnetic-button" onPointerMove={handleMagneticPointerMove} onPointerLeave={resetMagneticPointer} onClick={createFolder}><Plus size={16}/> Ordner erstellen</button></div>
                  <div className="folder-grid">{folders.map(folder=>{const items=products.filter(p=>p.category===folder.name);return <div className="folder-card" key={folder.id}><button className="folder-open" onClick={()=>{setActiveFolder(folder.name);setSearch('');setSearchExpanded(false);setFilter('Alle')}}><span className="folder-visual"><Package size={24}/></span><strong>{folder.name}</strong><small>{items.length} {items.length===1?'Produkt':'Produkte'}</small></button><FolderActions folder={folder} onRename={renameFolder} onDelete={deleteFolder}/></div>})}</div>
                  {folders.length===0&&<EmptyState icon={<Package size={22}/>} title="Noch keine Ordner" text="Erstelle deinen ersten Ordner, um dein Inventar übersichtlich zu organisieren."/>}
                </> : <>
                  <div className="folder-toolbar"><div><button className="text-action" onClick={()=>setActiveFolder(null)}>← Alle Ordner</button><h2>{activeFolder}</h2><p>{products.filter(p=>p.category===activeFolder).length} Produkte in diesem Ordner</p></div><button className="button-primary magnetic-button" onPointerMove={handleMagneticPointerMove} onPointerLeave={resetMagneticPointer} onClick={()=>{setEditing(null);setShowForm(true)}}><Plus size={16}/> Produkt hinzufügen</button></div>
                  <div className="inventory-toolbar">
                    <div className={(searchClearing ? 'search-box is-clearing' : 'search-box') + ' search-expand ' + (searchExpanded || search ? 'is-expanded' : '')}>
                      <button type="button" className="search-expand-trigger squash-toggle" aria-label={searchExpanded || search ? 'Suche geöffnet' : 'Suche öffnen'} aria-expanded={searchExpanded || Boolean(search)} onClick={() => { if (searchExpanded && !search) setSearchExpanded(false); else setSearchExpanded(true) }}><Search size={17}/></button>
                      <input ref={searchInputRef} value={search} onChange={e=>setSearch(e.target.value)} onKeyDown={e=>{if(e.key==='Escape'&&!search){setSearchExpanded(false);e.currentTarget.blur()}}} placeholder="Produkte suchen..." aria-label="Produkte suchen"/>
                      {search && <button type="button" className="search-clear" onClick={clearSearch} aria-label="Suche löschen" title="Suche löschen"><X size={14}/></button>}
                    </div>
                    <div className="filter-controls">
                      <div className={'tap-pill-control ' + (filter === 'Alle' ? 'filter-all' : filter === 'Auf Lager' ? 'filter-stock' : 'filter-sold')} role="group" aria-label="Produktstatus filtern">
                        <span className="tap-pill-indicator" aria-hidden="true"/>
                        {(['Alle','Auf Lager','Verkauft'] as const).map(option=><button type="button" key={option} className={filter===option?'tap-pill-option is-selected':'tap-pill-option'} aria-pressed={filter===option} onClick={()=>setFilter(option)}>{option}</button>)}
                      </div>
                    </div>
                  </div>
                  {products.filter(p=>p.category===activeFolder).filter(p=>[p.name,p.platform].join(' ').toLowerCase().includes(search.toLowerCase())).filter(p=>filter==='Alle'||p.status===filter).length ? <ProductTable products={products.filter(p=>p.category===activeFolder).filter(p=>[p.name,p.platform].join(' ').toLowerCase().includes(search.toLowerCase())).filter(p=>filter==='Alle'||p.status===filter)} onEdit={editProduct} onDelete={deleteProduct} onSell={setSelling} onReceipt={setReceiptProduct} favoriteIds={favoriteIds} onToggleFavorite={toggleFavorite}/> : <EmptyState icon={<Package size={22}/>} title="Ordner ist leer" text="Füge Produkte hinzu oder verschiebe bestehende Produkte über deren Bearbeiten-Menü in diesen Ordner."/>}
                </>}
              </div>
            </>
          )}

          {section === 'Verkäufe' && (
            <>
              <div className="page-header motion-page-intro" key={section}><div className="page-header-copy"><div className="overline">ABGESCHLOSSENE TRANSAKTIONEN</div><h1>Verkäufe</h1><p>Behalte Erlöse, Gebühren und tatsächliche Gewinne im Blick.</p></div></div>
              <div className="metric-grid compact-metrics"><Metric icon={<ShoppingBag size={19}/>} label="Verkäufe" value={String(sold.length)} detail="Abgeschlossene Verkäufe" tone="blue"/><Metric icon={<Wallet size={19}/>} label="Umsatz" value={money(revenue)} detail="Vor Abzug der Kosten" tone="violet"/><Metric icon={<TrendingUpIcon/>} label="Realisierter Gewinn" value={money(totalProfit)} detail="Nach erfassten Kosten" tone="green"/><Metric icon={<Truck size={19}/>} label="Gebühren & Versand" value={money(sold.reduce((s,p)=>s+p.fees+p.shipping,0))} detail="Erfasste Verkaufskosten" tone="amber"/></div>
              <section className="panel"><div className="panel-title-row"><div><h2>Verkaufshistorie</h2><p>Alle als verkauft markierten Produkte</p></div></div>{sold.length ? <ProductTable products={sold} onEdit={editProduct} onDelete={deleteProduct} onSell={setSelling} onReceipt={setReceiptProduct} favoriteIds={favoriteIds} onToggleFavorite={toggleFavorite}/> : <EmptyState icon={<ShoppingBag size={22}/>} title="Noch keine Verkäufe" text="Ändere bei einem Produkt den Status auf „Verkauft“, um es hier zu sehen." action={<button className="button-secondary" onClick={() => setSection('Produkte')}>Zu den Produkten</button>}/>}</section>
            </>
          )}

          {section === 'Auswertungen' && <section className="panel coming-panel"><div className="coming-icon"><Sparkles size={23}/></div><h2>Auswertungen</h2><p>Hier bauen wir deine Monatsübersichten, Gewinnentwicklung und Plattformvergleiche auf.</p><span className="coming-tag">WIRD ALS NÄCHSTES ERWEITERT</span></section>}
          {section === 'Account Generator' && <AccountGenerator accessToken={authSession.access_token}/>} 
          {section === 'Einstellungen' && <section className="panel settings-panel">
            <div className="settings-intro"><div><span className="overline">WORKSPACE & KONTO</span><h2>Einstellungen</h2><p>Verwalte deine persönlichen Anzeigeoptionen und Kontoeinstellungen.</p></div><span className="settings-account-pill">Google-Konto</span></div>
            <div className="setting-row settings-account-row"><div><strong>Angemeldet als</strong><span>{authSession?.user.email}</span></div><span className="setting-pill">Privater Workspace</span></div>
            <section className="settings-group">
              <div className="settings-group-heading"><span className="settings-group-icon"><SlidersHorizontal size={17}/></span><div><h3>Darstellung & Währung</h3><p>Deine Anzeigeoptionen werden mit deinem Konto synchronisiert.</p></div></div>
              <div className="setting-row"><div><strong>Anzeigewährung</strong><span>Deine Beträge werden intern in EUR gespeichert und für die Anzeige umgerechnet.</span></div><select className="currency-select" value={currency} onChange={e => setCurrency(e.target.value as CurrencyCode)} aria-label="Anzeigewährung">{CURRENCY_OPTIONS.map(option => <option key={option.code} value={option.code} disabled={option.code !== 'EUR' && !exchangeRates.rates[option.code]}>{option.label} ({option.code})</option>)}</select></div>
              <div className="fx-rate-row"><span>{exchangeRates.date ? `EZB-Referenzkurse · Stand ${new Date(exchangeRates.date + 'T12:00:00').toLocaleDateString('de-DE')}` : 'EZB-Referenzkurse werden geladen'}{exchangeRatesLoading ? ' · Aktualisierung läuft …' : ''}</span><button type="button" className="button-secondary fx-refresh-button" onClick={() => void refreshExchangeRates()} disabled={exchangeRatesLoading}><RefreshCw size={14} className={exchangeRatesLoading ? 'spin' : ''}/> Kurse aktualisieren</button></div>
              {exchangeRatesError && <p className="fx-rate-error" role="status">{exchangeRatesError} {exchangeRates.date ? 'Der zuletzt gespeicherte Kurs bleibt verfügbar.' : 'Bis zur Verbindung werden Beträge in EUR angezeigt.'}</p>}
              {currency !== 'EUR' && !exchangeRates.rates[currency] && <p className="fx-rate-error" role="status">Für {currency} ist aktuell kein Wechselkurs auf diesem Gerät vorhanden. Die Anzeige bleibt bis zum Kursabruf in EUR.</p>}
              <p className="fx-disclaimer">EZB-Referenzkurse dienen zur Orientierung. Bank-, Karten- und Plattformgebühren können abweichen.</p>
              <div className="setting-row"><div><strong>Erscheinungsbild</strong><span>Wechsle zwischen dunklem und hellem Design.</span></div><button className="setting-toggle" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={15}/> : <Moon size={15}/>} {theme === 'dark' ? 'Helles Design' : 'Dark Mode'}</button></div>
            </section>
            <section className="settings-group">
              <div className="settings-group-heading"><span className="settings-group-icon"><HardDrive size={17}/></span><div><h3>Datensicherung</h3><p>Produkte, Einstellungen und Originalbelege sichern oder wiederherstellen.</p></div></div>
              <div className="backup-section">
                <div className="backup-heading"><div><strong>Vollständiges Backup</strong><span>Erstelle eine PDF-Sicherung mit deinen Produkten und den zugehörigen Originalbelegen. Du kannst sie später auf einem anderen Gerät wiederherstellen.</span></div></div>
                <div className="backup-actions">
                  <button className="button-primary" onClick={() => void createBackup()} disabled={backupBusy}><ArrowDownToLine size={15}/>{backupBusy ? 'PDF wird erstellt …' : 'PDF-Backup erstellen'}</button>
                  <button className="button-secondary" onClick={() => backupInput.current?.click()} disabled={backupBusy}><FileUp size={15}/> Backup importieren</button>
                  <input ref={backupInput} type="file" accept=".pdf,application/pdf,.zip,application/zip,.json,application/json,application/octet-stream" hidden onChange={e => void restoreBackup(e.target.files?.[0])}/>
                </div>
                {pendingBackupFile && <div className="backup-actions"><button className="button-primary" onClick={() => void shareBackupFile()}><ArrowUpRight size={15}/> PDF in Dateien sichern / teilen</button><button className="button-secondary" onClick={downloadBackupFile}><ArrowDownToLine size={15}/> PDF herunterladen</button></div>}
                {backupMessage && <p className="backup-message" role="status">{backupMessage}</p>}
              </div>
            </section>
            <section className="settings-group settings-account-group"><div className="settings-group-heading"><span className="settings-group-icon"><Settings size={17}/></span><div><h3>Konto</h3><p>Beende die Sitzung auf diesem Gerät. Deine Cloud-Daten bleiben erhalten.</p></div></div><div className="setting-row settings-signout-row"><div><strong>Abmelden</strong><span>Du kannst dich jederzeit wieder mit Google anmelden.</span></div><button className="button-ghost" onClick={() => void signOut()}><LogOut size={15}/> Abmelden</button></div></section>
          </section>}
          <footer className="page-footer"><span className="footer-brand">Reselling Manager</span><span className="footer-separator" aria-hidden="true">·</span><span>Einfach den Überblick behalten</span><span className="footer-separator" aria-hidden="true">·</span><small>Version {APP_VERSION}</small></footer>
        </div>
      </main>

      {showForm && <ProductModal product={editing} folders={folders} defaultFolder={activeFolder || ''} onClose={() => {setShowForm(false);setEditing(null)}} onSave={saveProduct} exchangeRates={exchangeRates}/>}
      {selling && <SaleModal product={selling} onClose={() => setSelling(null)} onSave={saveSale}/>}
      {showHelp && <HelpModal onClose={() => setShowHelp(false)}/>}
      {receiptProduct && <ReceiptModal product={receiptProduct} onClose={() => setReceiptProduct(null)}/>}
      {toastMessage && <div key={toastMessage.id} className={`motion-toast motion-toast-${toastMessage.variant}${toastClosing ? ' is-closing' : ''}`} role={toastMessage.variant === 'error' ? 'alert' : 'status'} aria-live={toastMessage.variant === 'error' ? 'assertive' : 'polite'}>
        <span className={toastMessage.variant === 'success' ? 'motion-toast-icon is-confirmed' : 'motion-toast-icon'} aria-hidden="true">
          {toastMessage.variant === 'error' ? <AlertCircle size={20}/> : toastMessage.variant === 'success' ? <>
            <svg className="toast-success-check" viewBox="0 0 24 24"><path pathLength="1" d="M5 12.5l4.3 4.3L19 7"/></svg>
            <span className="toast-confetti"><i/><i/><i/><i/><i/><i/><i/><i/></span>
          </> : <CheckCircle2 size={20}/>}
        </span>
        <span className="motion-toast-copy"><strong>{toastMessage.title}</strong>{toastMessage.description && <small>{toastMessage.description}</small>}</span>
        {undoProduct && toastMessage.title === 'Produkt gelöscht' && <button type="button" className="motion-toast-undo" onClick={undoProductDelete}>Rückgängig</button>}
        <button type="button" className="motion-toast-close" onClick={dismissToast} aria-label="Meldung schließen"><X size={15}/></button>
      </div>}
    </div>
  )
}


function TrendingUpIcon() { return <ChartNoAxesCombined size={19}/> }

function AccountGenerator({ accessToken }: { accessToken: string }) {
  const [values, setValues] = useState({ salutation: '', firstName: '', lastName: '', street: '', houseNumber: '', postalCode: '', city: '', email: '', password: '', passwordConfirmation: '', consent: false })
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)

  const update = <K extends keyof typeof values>(name: K, value: typeof values[K]) => setValues(current => ({ ...current, [name]: value }))

  useEffect(() => {
    const receiveExtensionResult = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin || event.data?.source !== 'reselling-manager-otto-extension') return
      if (event.data.type === 'otto-registration:started') return
      if (event.data.type === 'otto-registration:success') {
        setMessage(event.data.message || 'Der OTTO-Account wurde erfolgreich erstellt.')
        setValues({ salutation: '', firstName: '', lastName: '', street: '', houseNumber: '', postalCode: '', city: '', email: '', password: '', passwordConfirmation: '', consent: false })
        setRunning(false)
      }
      if (event.data.type === 'otto-registration:error') {
        setError(event.data.message || 'Die OTTO-Registrierung konnte nicht abgeschlossen werden.')
        setRunning(false)
      }
    }
    window.addEventListener('message', receiveExtensionResult)
    return () => window.removeEventListener('message', receiveExtensionResult)
  }, [])

  function startRegistration(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    setMessage('')
    if (!values.salutation) { setError('Bitte wähle Frau oder Herr.'); return }
    if (values.password.length < 10) { setError('Bitte verwende ein Passwort mit mindestens 10 Zeichen.'); return }
    if (values.password !== values.passwordConfirmation) { setError('Die beiden Passwörter stimmen nicht überein.'); return }
    if (!values.consent) { setError('Bitte bestätige, dass du deine eigenen Daten verwendest.'); return }

    let extensionAcknowledged = false
    const acknowledge = (message: MessageEvent) => {
      if (message.source === window && message.origin === window.location.origin && message.data?.source === 'reselling-manager-otto-extension' && message.data?.type === 'otto-registration:started') extensionAcknowledged = true
    }
    window.addEventListener('message', acknowledge)
    setRunning(true)
    window.postMessage({ source: 'reselling-manager', type: 'otto-registration:start', registration: values }, window.location.origin)
    window.setTimeout(() => {
      window.removeEventListener('message', acknowledge)
      if (!extensionAcknowledged) {
        setRunning(false)
        setError('Die OTTO-Chrome-Erweiterung wurde nicht gefunden. Bitte installiere sie und lade diese Seite neu.')
      }
    }, 1800)
  }

  return <section className="account-generator">
    <div className="page-header account-generator-header"><div><div className="overline">REGISTRIERUNGS-ASSISTENT</div><h1>Account Generator</h1><p>Bereite deine OTTO-Registrierung mit deinen eigenen Angaben vor.</p></div><span className="account-provider">OTTO</span></div>
    <div className="account-generator-layout">
      <form className="panel account-generator-form" onSubmit={event => void startRegistration(event)}>
        <div className="account-form-heading"><div><h2>Deine Angaben</h2><p>Die Daten bleiben in diesem Formular und werden nicht im Reselling Manager gespeichert.</p></div><span><CheckCircle2 size={16}/> Privat</span></div>
        <div className="form-grid account-form-grid">
          <label className="field full"><span>Anrede *</span><select required value={values.salutation} onChange={event => update('salutation', event.target.value)}><option value="">Bitte wählen</option><option value="Frau">Frau</option><option value="Herr">Herr</option></select></label>
          <label className="field"><span>Vorname *</span><input required autoComplete="given-name" value={values.firstName} onChange={event => update('firstName', event.target.value)} placeholder="Max"/></label>
          <label className="field"><span>Nachname *</span><input required autoComplete="family-name" value={values.lastName} onChange={event => update('lastName', event.target.value)} placeholder="Mustermann"/></label>
          <label className="field full"><span>Straße *</span><input required autoComplete="address-line1" value={values.street} onChange={event => update('street', event.target.value)} placeholder="Musterstraße"/></label>
          <label className="field"><span>Hausnummer *</span><input required autoComplete="address-line2" value={values.houseNumber} onChange={event => update('houseNumber', event.target.value)} placeholder="12a"/></label>
          <label className="field"><span>Postleitzahl *</span><input required autoComplete="postal-code" value={values.postalCode} onChange={event => update('postalCode', event.target.value)} placeholder="10115"/></label>
          <label className="field full"><span>Ort *</span><input required autoComplete="address-level2" value={values.city} onChange={event => update('city', event.target.value)} placeholder="Berlin"/></label>
          <label className="field full"><span>E-Mail-Adresse *</span><input required type="email" autoComplete="email" value={values.email} onChange={event => update('email', event.target.value)} placeholder="du@beispiel.de"/></label>
          <label className="field"><span>Passwort *</span><input required type="password" minLength={10} autoComplete="new-password" value={values.password} onChange={event => update('password', event.target.value)} placeholder="Mindestens 10 Zeichen"/></label>
          <label className="field"><span>Passwort wiederholen *</span><input required type="password" minLength={10} autoComplete="new-password" value={values.passwordConfirmation} onChange={event => update('passwordConfirmation', event.target.value)} placeholder="Passwort wiederholen"/></label>
        </div>
        <label className="account-consent"><input required type="checkbox" checked={values.consent} onChange={event => update('consent', event.target.checked)}/><span>Ich bestätige, dass ich diesen Account ausschließlich für mich selbst und mit meinen eigenen Daten anlege.</span></label>
        {error && <p className="inline-error" role="alert">{error}</p>}
        {message && <p className="account-success" role="status">{message}</p>}
        <button className="button-primary account-start" type="submit" disabled={running}>{running ? 'Account wird erstellt …' : 'Account automatisch erstellen ✦'} <ExternalLink size={15}/></button>
      </form>
      <aside className="panel account-generator-info">
        <div className="account-info-icon"><Sparkles size={22}/></div><h2>So funktioniert es</h2>
        <ol><li><strong>Angaben prüfen</strong><span>Du kontrollierst Name, Adresse und E-Mail vor dem Start.</span></li><li><strong>Automatischer Ablauf</strong><span>Die installierte Chrome-Erweiterung füllt die OTTO-Registrierung in deinem eigenen Browser aus und übermittelt sie.</span></li><li><strong>Ergebnis erhalten</strong><span>Der Bereich zeigt dir unmittelbar, ob OTTO die Kontoerstellung bestätigt oder eine E-Mail-Bestätigung anfordert.</span></li></ol>
        <div className="account-privacy"><CheckCircle2 size={16}/><span>Keine Speicherung von Passwörtern oder Registrierungsdaten in Supabase</span></div>
      </aside>
    </div>
  </section>
}

const productCardPointerSamples = new WeakMap<HTMLElement, {x:number;y:number;time:number}>()

function handleProductCardPointerMove(event: React.PointerEvent<HTMLElement>) {
  if (event.pointerType !== 'mouse' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const element = event.currentTarget
  const now = performance.now()
  const previous = productCardPointerSamples.get(element)
  const rect = element.getBoundingClientRect()
  if (previous && rect.width && rect.height) {
    const elapsed = Math.max(8,Math.min(48,now-previous.time))
    const velocityX = (event.clientX-previous.x)/elapsed
    const velocityY = (event.clientY-previous.y)/elapsed
    const clamp = (value:number,min:number,max:number) => Math.max(min,Math.min(max,value))
    const tiltX = clamp(-velocityY*5.2,-5.5,5.5)
    const tiltY = clamp(velocityX*5.2,-6.5,6.5)
    const glowX = Math.max(0,Math.min(100,((event.clientX-rect.left)/rect.width)*100))
    const glowY = Math.max(0,Math.min(100,((event.clientY-rect.top)/rect.height)*100))
    element.style.setProperty('--tilt-x',tiltX+'deg')
    element.style.setProperty('--tilt-y',tiltY+'deg')
    element.style.setProperty('--glare-x',glowX+'%')
    element.style.setProperty('--glare-y',glowY+'%')
  }
  productCardPointerSamples.set(element,{x:event.clientX,y:event.clientY,time:now})
  element.classList.add('is-tilting')
}

function resetProductCardTilt(event: React.PointerEvent<HTMLElement>) {
  productCardPointerSamples.delete(event.currentTarget)
  event.currentTarget.classList.remove('is-tilting')
  event.currentTarget.style.removeProperty('--tilt-x')
  event.currentTarget.style.removeProperty('--tilt-y')
  event.currentTarget.style.removeProperty('--glare-x')
  event.currentTarget.style.removeProperty('--glare-y')
}

function handleMagneticPointerMove(event: React.PointerEvent<HTMLElement>) {
  if (event.pointerType !== 'mouse' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const rect = event.currentTarget.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const x = Math.max(-1,Math.min(1,(event.clientX-rect.left-rect.width/2)/(rect.width/2)))
  const y = Math.max(-1,Math.min(1,(event.clientY-rect.top-rect.height/2)/(rect.height/2)))
  event.currentTarget.style.setProperty('--magnetic-x',(x*5)+'px')
  event.currentTarget.style.setProperty('--magnetic-y',(y*4)+'px')
  event.currentTarget.classList.add('is-magnetic')
}

function resetMagneticPointer(event: React.PointerEvent<HTMLElement>) {
  event.currentTarget.classList.remove('is-magnetic')
  event.currentTarget.style.removeProperty('--magnetic-x')
  event.currentTarget.style.removeProperty('--magnetic-y')
}

function handleImageGroupPointerMove(event: React.PointerEvent<HTMLElement>) {
  if (event.pointerType !== 'mouse' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('.image-choice-thumb'))
  for (const item of items) {
    const rect = item.getBoundingClientRect()
    const distance = Math.abs(event.clientX - (rect.left + rect.width / 2))
    const proximity = Math.max(0, 1 - distance / 150)
    item.style.setProperty('--group-lift', `${proximity * 8}px`)
    item.style.setProperty('--group-scale', String(1 + proximity * 0.045))
  }
}

function resetImageGroupPointer(event: React.PointerEvent<HTMLElement>) {
  event.currentTarget.querySelectorAll<HTMLElement>('.image-choice-thumb').forEach(item => {
    item.style.removeProperty('--group-lift')
    item.style.removeProperty('--group-scale')
  })
}

function Metric({ icon, label, value, detail, tone }: { icon: React.ReactNode; label: string; value: string; detail: string; tone: string }) {
  return <div className="metric-card"><div className="metric-top"><span>{label}</span><div className={`metric-icon ${tone}`}>{icon}</div></div><strong className="metric-value number-pop" key={value}>{value}</strong><span className="metric-detail">{detail}</span></div>
}

function EmptyState({ icon, title, text, action }: { icon: React.ReactNode; title: string; text: string; action?: React.ReactNode }) {
  return <div className="empty-state"><div className="empty-icon">{icon}</div><strong>{title}</strong><p>{text}</p>{action}</div>
}

function productGroupKey(product: Product): string {
  const normalize = (value: string) => value.trim().toLocaleLowerCase('de-DE').replace(/\s+/g, ' ')
  return normalize(product.name) + '|' + normalize(product.category)
}

function HoldToConfirmButton({label,onConfirm,className,children,duration=1050}:{label:string;onConfirm:()=>void;className:string;children:React.ReactNode;duration?:number}) {
  const [holding,setHolding] = useState(false)
  const timerRef = useRef<number|null>(null)
  const holdingRef = useRef(false)
  const completedHoldRef = useRef(false)
  const hintId = useId()

  function cancelHold() {
    if(timerRef.current!==null) window.clearTimeout(timerRef.current)
    timerRef.current = null
    holdingRef.current = false
    setHolding(false)
  }

  function beginHold() {
    if(holdingRef.current || timerRef.current!==null) return
    completedHoldRef.current = false
    holdingRef.current = true
    setHolding(true)
    timerRef.current = window.setTimeout(()=>{
      timerRef.current = null
      holdingRef.current = false
      completedHoldRef.current = true
      setHolding(false)
      onConfirm()
    },duration)
  }

  function confirmAccessibleActivation() {
    cancelHold()
    if(window.confirm('Soll "' + label + '" wirklich gelöscht werden?')) onConfirm()
  }

  return <button type="button" className={"hold-confirm-button "+className+(holding?" is-holding":"")} aria-label={label+". Gedrückt halten, um endgültig zu löschen."} aria-describedby={hintId} title="Zum Löschen 1 Sekunde gedrückt halten. Loslassen bricht ab." style={{"--hold-duration":duration+"ms"} as React.CSSProperties}
    onPointerDown={event=>{if(event.button===0)beginHold()}}
    onPointerUp={cancelHold} onPointerLeave={cancelHold} onPointerCancel={cancelHold} onBlur={cancelHold}
    onKeyDown={event=>{if((event.key===" "||event.key==="Enter")&&!event.repeat){event.preventDefault();beginHold()}if(event.key==="Escape")cancelHold()}}
    onKeyUp={event=>{if(event.key===" "||event.key==="Enter"){const completed=completedHoldRef.current;cancelHold();if(completed)completedHoldRef.current=false;else confirmAccessibleActivation()}}}
    onClick={event=>{if(event.detail===0&&!completedHoldRef.current)confirmAccessibleActivation();completedHoldRef.current=false}}>
    <span className="hold-confirm-fill" aria-hidden="true"/>
    <span className="hold-confirm-content">{children}</span>
    <span id={hintId} className="interaction-visually-hidden">Gedrückt halten zum Löschen. Mit Tastatur oder Screenreader erscheint eine zusätzliche Sicherheitsabfrage.</span>
  </button>
}

function FolderActions({folder,onRename,onDelete}:{folder:{id:string;name:string};onRename:(folder:{id:string;name:string})=>void;onDelete:(folder:{id:string;name:string})=>void}) {
  const [open,setOpen] = useState(false)
  const [vertical,setVertical] = useState<"above"|"below">("below")
  const [horizontal,setHorizontal] = useState<"open-left"|"open-right">("open-left")
  const [origin,setOrigin] = useState("top right")
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  function toggleMenu() {
    if(open){setOpen(false);return}
    const rect = triggerRef.current?.getBoundingClientRect()
    if(rect){
      const above = window.innerHeight-rect.bottom < 156 && rect.top > 156
      const alignRight = window.innerWidth-rect.right < 184
      setVertical(above?"above":"below")
      setHorizontal(alignRight?"open-left":"open-right")
      setOrigin((above?"bottom":"top")+" "+(alignRight?"right":"left"))
    }
    setOpen(true)
  }

  useEffect(()=>{
    if(!open)return
    const onOutside=(event:PointerEvent)=>{if(wrapperRef.current&&!wrapperRef.current.contains(event.target as Node))setOpen(false)}
    const onKey=(event:KeyboardEvent)=>{if(event.key==="Escape"){setOpen(false);triggerRef.current?.focus()}}
    document.addEventListener("pointerdown",onOutside)
    document.addEventListener("keydown",onKey)
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
    return ()=>{
      document.removeEventListener("pointerdown",onOutside)
      document.removeEventListener("keydown",onKey)
    }
  },[open])

  return <div className="folder-actions" ref={wrapperRef}>
    <button ref={triggerRef} type="button" className="folder-actions-trigger squash-toggle" onClick={toggleMenu} aria-label={folder.name+" Optionen"} aria-haspopup="menu" aria-expanded={open} aria-controls={open?"folder-menu-"+folder.id:undefined}><MoreVertical size={17}/></button>
    {open&&<div id={"folder-menu-"+folder.id} ref={menuRef} className={"folder-actions-menu "+vertical+" "+horizontal} style={{transformOrigin:origin}} role="menu" aria-label={folder.name+" Optionen"}>
      <button type="button" role="menuitem" onClick={()=>{setOpen(false);onRename(folder)}}><Pencil size={14}/> Umbenennen</button>
      <button type="button" role="menuitem" className="folder-menu-delete" onClick={()=>{setOpen(false);onDelete(folder)}}><Trash2 size={14}/> Löschen</button>
    </div>}
  </div>
}

function ProductTable({ products, onEdit, onDelete, onSell, onReceipt, favoriteIds, onToggleFavorite }: { products: Product[]; onEdit: (p: Product) => void; onDelete: (id: string) => void; onSell: (p: Product) => void; onReceipt: (p: Product) => void; favoriteIds: ReadonlySet<string>; onToggleFavorite: (p: Product) => void }) {
  const groupCounts = new Map<string, number>()
  for (const item of products) {
    const key = item.groupId || item.id
    groupCounts.set(key, (groupCounts.get(key) || 0) + 1)
  }
  const groupPositions = new Map<string, number>()

  return <div className="inventory-card-list">
    {products.map(product => {
      const groupKey = product.groupId || product.id
      const groupTotal = groupCounts.get(groupKey) || 1
      const groupPosition = (groupPositions.get(groupKey) || 0) + 1
      groupPositions.set(groupKey, groupPosition)
      const isSold = product.status === 'Verkauft'
      const isFavorite = favoriteIds.has(product.id)
      return <article className="inventory-product-card motion-mask-reveal" key={product.id} onPointerMove={handleProductCardPointerMove} onPointerLeave={resetProductCardTilt}>
        <div className="inventory-product-main">
          <div className="inventory-product-thumb">
            {product.imageUrl ? <img src={product.imageUrl} alt={product.name}/> : <Tag size={25}/>}
          </div>
          <div className="inventory-product-copy">
            <div className="inventory-product-heading">
              <h3>{product.name}</h3>
              <span className={isSold ? 'status-badge sold' : 'status-badge stock'}>{product.status}</span>
              <button type="button" className={isFavorite ? 'favorite-button is-liked' : 'favorite-button'} onClick={() => onToggleFavorite(product)} aria-pressed={isFavorite} aria-label={isFavorite ? product.name + ' aus Merkliste entfernen' : product.name + ' merken'} title={isFavorite ? 'Aus Merkliste entfernen' : 'Produkt merken'}>
                <span className="liquid-heart" aria-hidden="true"><Heart size={16} className="favorite-heart-outline"/><Heart size={16} className="favorite-heart-fill"/></span>
                <span className="favorite-heart-ripple" aria-hidden="true"/>
                <span className="favorite-heart-particles" aria-hidden="true"><i/><i/><i/><i/></span>
              </button>
            </div>
            <p>{product.category || 'Ohne Kategorie'}{product.platform ? ' · ' + product.platform : ''}</p>
            {groupTotal > 1 && <span className="inventory-unit-label">Exemplar {groupPosition} von {groupTotal}</span>}
            {product.purchaseDate && <span className="inventory-date-label">Einkauf: {new Date(product.purchaseDate + 'T12:00:00').toLocaleDateString('de-DE')}</span>}
            {getReceiptAttachments(product).map(receipt => <button key={receipt.id} className="inventory-receipt-link" type="button" onClick={() => onReceipt({ ...product, receiptPath: receipt.path, receiptLabel: receipt.label })}><FileText size={14}/> {receipt.label}</button>)}
          </div>
        </div>
        <div className="inventory-product-stats">
          <div><span>Einkauf</span><strong className="number-pop" key={money(product.purchasePrice)}>{money(product.purchasePrice)}</strong></div>
          <div><span>Verkauf</span><strong className="number-pop" key={isSold ? money(product.salePrice) : 'empty-sale'}>{isSold ? money(product.salePrice) : '–'}</strong></div>
          <div><span>Gewinn</span><strong key={isSold ? money(profit(product)) : 'empty-profit'} className={(isSold ? (profit(product) >= 0 ? 'positive' : 'negative') : 'table-muted') + ' number-pop'}>{isSold ? money(profit(product)) : '–'}</strong></div>
        </div>
        <div className="inventory-product-actions">
          <button type="button" className="inventory-action-primary" onClick={() => onSell(product)}>
            <DollarSign size={16}/>{isSold ? 'Verkauf bearbeiten' : 'Verkauf eintragen'}
          </button>
          <button type="button" className="inventory-action-secondary" onClick={() => onEdit(product)}><Pencil size={16}/> Bearbeiten</button>
          <HoldToConfirmButton className="inventory-action-delete" label={product.name + ' löschen'} onConfirm={() => onDelete(product.id)}><Trash2 size={16}/></HoldToConfirmButton>
        </div>
      </article>
    })}
  </div>
}

function ReceiptModal({ product, onClose }: { product: Product; onClose: () => void }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let activeUrl = ''
    readProductReceipt(product.receiptPath).then(blob => {
      if (!blob) { setError('Der gespeicherte Beleg wurde nicht gefunden.'); return }
      activeUrl = URL.createObjectURL(blob)
      setUrl(activeUrl)
    }).catch(() => setError('Der Beleg konnte nicht geöffnet werden.'))
    return () => { if (activeUrl) URL.revokeObjectURL(activeUrl) }
  }, [product.receiptPath])
  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}><section className="modal-card receipt-modal"><div className="modal-header"><div><span className="overline">{product.receiptLabel || 'RECHNUNG'}</span><h2>{product.name}</h2><p>Der Beleg wird sicher aus deinem privaten Cloud-Speicher geladen.</p></div><button className="modal-close" onClick={onClose}><X size={19}/></button></div>{error ? <p className="receipt-error">{error}</p> : url ? <iframe className="receipt-frame" src={url} title={'Beleg für ' + product.name}/> : <div className="receipt-loading"><LoaderCircle className="spin" size={20}/> Beleg wird geöffnet …</div>}<div className="modal-actions"><button className="button-ghost" onClick={onClose}>Schließen</button>{url && <a className="button-primary receipt-download" href={url} target="_blank" rel="noreferrer">In neuem Tab öffnen <ExternalLink size={14}/></a>}</div></section></div>
}


function SaleModal({ product, onClose, onSave }: {
  product: Product
  onClose: () => void
  onSave: (values: { salePrice: number; shipping: number; fees: number; saleDate: string }) => void
}) {
  const [salePrice, setSalePrice] = useState(product.salePrice > 0 ? String(product.salePrice) : '')
  const [shipping, setShipping] = useState(String(product.shipping || 0))
  const [fees, setFees] = useState(String(product.fees || 0))
  const [saleDate, setSaleDate] = useState(product.saleDate || new Date().toISOString().slice(0, 10))
  const [error, setError] = useState('')
  const estimated = Number(salePrice || 0) - product.purchasePrice - Number(shipping || 0) - Number(fees || 0)

  function submit(event: React.FormEvent) {
    event.preventDefault()
    if (salePrice.trim() === '' || !Number.isFinite(Number(salePrice)) || Number(salePrice) <= 0) {
      setError('Bitte gib einen gültigen Verkaufspreis ein.')
      return
    }
    onSave({ salePrice: Number(salePrice), shipping: Number(shipping || 0), fees: Number(fees || 0), saleDate })
  }

  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}><form className="modal-card sale-modal" onSubmit={submit}>
    <div className="modal-header"><div><span className="overline">INVENTAR · VERKAUF</span><h2>{product.status === 'Verkauft' ? 'Verkauf bearbeiten' : 'Produkt verkaufen'}</h2><p>{product.name}</p></div><button type="button" className="modal-close" onClick={onClose}><X size={19}/></button></div>
    <div className="form-grid sale-form-grid">
      <div className="sale-product-summary full"><span>Einkaufspreis</span><strong>{money(product.purchasePrice)}</strong></div>
      <label className={error ? 'field full motion-field-error' : 'field full'}><span>Verkaufspreis gesamt (€) *</span><input autoFocus required type="number" min="0.01" step="0.01" value={salePrice} onChange={event => setSalePrice(event.target.value)} placeholder="z. B. 149,99"/></label>
      <label className="field"><span>Versandkosten (€)</span><input type="number" min="0" step="0.01" value={shipping} onChange={event => setShipping(event.target.value)}/></label>
      <label className="field"><span>Plattformgebühren (€)</span><input type="number" min="0" step="0.01" value={fees} onChange={event => setFees(event.target.value)}/></label>
      <label className="field full"><span>Verkaufsdatum</span><input type="date" value={saleDate} onChange={event => setSaleDate(event.target.value)}/></label>
      <div className="profit-preview full"><div><span>Voraussichtlicher Gewinn</span><small>Verkaufspreis − Einkaufspreis − Versand − Gebühren</small></div><strong className={estimated >= 0 ? 'positive' : 'negative'}>{money(estimated)}</strong></div>
      {error && <p className="inline-error full">{error}</p>}
    </div>
    <div className="modal-actions"><button type="button" className="button-ghost" onClick={onClose}>Abbrechen</button><button type="submit" className="button-primary">Verkauf speichern</button></div>
  </form></div>
}

function ProductModal({ product, folders, defaultFolder, onClose, onSave, exchangeRates }: {
  product: Product | null
  folders: {id:string;name:string}[]
  defaultFolder: string
  onClose: () => void
  onSave: (products: Product[], invoiceFile?: File | null, productPhotoFile?: File | null, additionalReceiptFiles?: Array<{file:File;label:string}>, invoiceLabel?: string) => Promise<boolean>
  exchangeRates: ExchangeRateSnapshot
}) {
  const [name, setName] = useState(product?.name || '')
  const [category, setCategory] = useState<ProductCategory | ''>(product?.category || defaultFolder)
  const [platform, setPlatform] = useState(product?.platform || '')
  const [purchasePrice, setPurchasePrice] = useState(product?.purchasePrice.toString() || '')
  const [purchaseCurrency, setPurchaseCurrency] = useState<CurrencyCode>('EUR')
  const [purchaseDate, setPurchaseDate] = useState(product?.purchaseDate || new Date().toISOString().slice(0,10))
  const [quantity, setQuantity] = useState(String(product?.quantity || 1))
  const [imageUrl, setImageUrl] = useState(product?.imageUrl || '')
  const [imageAttribution, setImageAttribution] = useState(product?.imageAttribution || '')
  const [imageLicense, setImageLicense] = useState(product?.imageLicense || '')
  const [productPhotoFile, setProductPhotoFile] = useState<File | null>(null)
  const [receiptPath, setReceiptPath] = useState(product?.receiptPath || '')
  const [receiptUrl, setReceiptUrl] = useState('')
  const [invoiceFile, setInvoiceFile] = useState<File | null>(null)
  const [invoiceLabel, setInvoiceLabel] = useState('Rechnung')
  const [additionalReceiptFiles, setAdditionalReceiptFiles] = useState<Array<{file:File;label:string}>>([])
  const [receiptDetectionBusy, setReceiptDetectionBusy] = useState(false)
  const [receiptDragActive, setReceiptDragActive] = useState(false)
  const [invoiceLines, setInvoiceLines] = useState<InvoiceDraftLine[]>([])
  const [showForm, setShowForm] = useState(Boolean(product))
  const [scanBusy, setScanBusy] = useState(false)
  const [scanProgress, setScanProgress] = useState(0)
  const [scanStage, setScanStage] = useState('')
  const [scanError, setScanError] = useState('')
  const [ocrText, setOcrText] = useState('')
  const [imageResults, setImageResults] = useState<ProductImageResult[]>([])
  const [imageBusy, setImageBusy] = useState(false)
  const [imageOptionsVisible, setImageOptionsVisible] = useState(false)
  const [imageError, setImageError] = useState('')
  const [saving, setSaving] = useState(false)
  const modalSurfaceRef = useRef<HTMLDivElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const productPhotoInput = useRef<HTMLInputElement>(null)
  const receiptInput = useRef<HTMLInputElement>(null)
  const selectedLines = invoiceLines.filter(line => line.selected)
  const selectedLineTotal = selectedLines.reduce((sum, line) => sum + Number(line.amount || 0), 0)
  const selectedLineTotalEur = convertAmountToEur(selectedLineTotal, purchaseCurrency, exchangeRates)
  const selectedLineQuantity = selectedLines.reduce((sum, line) => sum + Math.max(1, Number(line.quantity || 1)), 0)
  const purchasePriceInEur = convertAmountToEur(Number(purchasePrice || 0), purchaseCurrency, exchangeRates)
  const availableCurrencies = CURRENCY_OPTIONS.filter(option => option.code === 'EUR' || Boolean(exchangeRates.rates[option.code]))

  useEffect(() => {
    const surface = modalSurfaceRef.current
    if (!surface) return
    surface.focus({ preventScroll: true })
    surface.classList.add('is-focus-staged')
    const clearStage = window.setTimeout(() => surface.classList.remove('is-focus-staged'), 900)
    return () => window.clearTimeout(clearStage)
  }, [])

  useEffect(() => {
    let objectUrl = ''
    if (!receiptPath) { setReceiptUrl(''); return }
    readProductReceipt(receiptPath).then(file => {
      if (!file) return
      objectUrl = URL.createObjectURL(file)
      setReceiptUrl(objectUrl)
    }).catch(() => setReceiptUrl(''))
    return () => { if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [receiptPath])

  async function loadImages(query: string, keepCurrent = false) {
    if (!query.trim()) return
    setImageBusy(true)
    setImageError('')
    try {
      const results = await searchProductImages(query)
      setImageResults(results)
      if (!keepCurrent && results.length > 0) {
        setImageUrl(results[0].url)
        setImageAttribution(results[0].creator)
        setImageLicense(results[0].license)
      }
      if (!results.length) setImageError('Kein passendes frei kommerziell nutzbares Bild gefunden. Du kannst Google Bilder öffnen oder später ein eigenes Bild hochladen.')
    } catch (error) {
      setImageError(error instanceof Error ? error.message : 'Bildsuche fehlgeschlagen.')
    } finally {
      setImageBusy(false)
    }
  }

  function updateInvoiceLine(id: string, patch: Partial<InvoiceDraftLine>) {
    setInvoiceLines(current => current.map(line => line.id === id ? { ...line, ...patch } : line))
  }

  async function toggleLineImageOptions(line: InvoiceDraftLine) {
    if (line.showImageOptions) {
      updateInvoiceLine(line.id, { showImageOptions: false })
      return
    }
    updateInvoiceLine(line.id, { showImageOptions: true })
    if (!line.imageOptions.length && !line.imageLoading) {
      updateInvoiceLine(line.id, { imageLoading: true })
      try {
        const results = await searchProductImages(line.description)
        setInvoiceLines(current => current.map(item => item.id === line.id ? {
          ...item,
          imageOptions: results,
          imageLoading: false,
          imageUrl: item.imageUrl || results[0]?.url || '',
          imageAttribution: item.imageAttribution || results[0]?.creator || '',
          imageLicense: item.imageLicense || results[0]?.license || '',
        } : item))
      } catch {
        updateInvoiceLine(line.id, { imageLoading: false })
      }
    }
  }

  async function handleReceiptAttachment(file?: File) {
    if (!file) return
    setAdditionalReceiptFiles(current => [...current, { file, label: detectReceiptLabel(file.name) }])
    setScanError('')
    setShowForm(true)
    setReceiptDetectionBusy(true)
    try {
      const extracted = await readInvoiceSource(file, () => undefined)
      const label = detectReceiptLabel(file.name, extracted.text || '')
      setAdditionalReceiptFiles(current => current.map(item => item.file === file ? { ...item, label } : item))
    } catch {
      // Filename detection remains available if local OCR cannot read the document.
    } finally {
      setReceiptDetectionBusy(false)
    }
  }

  function handleReceiptDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setReceiptDragActive(false)
    const files = Array.from(event.dataTransfer.files || []).filter(file =>
      file.type === 'application/pdf' || file.type.startsWith('image/') || /\\.(pdf|jpe?g|png|webp|heic)$/i.test(file.name)
    )
    if (!files.length) {
      setScanError('Bitte ziehe eine PDF- oder Bilddatei hierher.')
      return
    }
    setScanError('')
    files.forEach(file => { void handleReceiptAttachment(file) })
  }

  async function handleInvoiceFile(file?: File) {
    if (!file) return
    setInvoiceFile(file)
    setShowForm(true)
    setScanBusy(true)
    setScanError('')
    setScanProgress(0)
    setScanStage('Beleg wird vorbereitet')
    setInvoiceLines([])
    try {
      const extracted = await readInvoiceSource(file, (progress, stage) => {
        setScanProgress(Math.round(progress * 100))
        setScanStage(stage)
      })
      setScanStage('Produktnamen werden mit EAN und Produktdatenbank abgeglichen')
      const verifiedLines = await enrichInvoiceProductNames(extracted.lineItems)
      const verifiedExtraction = {
        ...extracted,
        lineItems: verifiedLines,
        name: verifiedLines[0]?.description || extracted.name,
      }
      setOcrText(verifiedExtraction.text)
      setInvoiceLabel(detectReceiptLabel(file.name, verifiedExtraction.text || ''))
      if (verifiedExtraction.date) setPurchaseDate(verifiedExtraction.date)
      if (verifiedExtraction.lineItems.length > 1 || verifiedExtraction.lineItems.some(line =>
        line.confidence < 0.72 || line.productVerification === 'name' || (line.barcode && !line.productVerified)
      )) {
        const initialLines: InvoiceDraftLine[] = verifiedExtraction.lineItems.map(line => ({
          ...line,
          selected: line.productVerification === 'barcode' || (!line.barcode && !line.productVerification && line.confidence >= 0.72),
          imageUrl: '',
          imageAttribution: '',
          imageLicense: '',
          imageOptions: [],
          imageLoading: true,
          showImageOptions: false,
        }))
        setInvoiceLines(initialLines)
        setName(verifiedExtraction.name || initialLines[0].description)
        setQuantity(String(verifiedExtraction.quantity || 1))
        setPurchasePrice(String(verifiedExtraction.amount ?? initialLines.reduce((sum, line) => sum + line.amount, 0)))
        const withImages = await Promise.all(initialLines.map(async line => {
          try {
            const results = await searchProductImages(line.description)
            return {
              ...line,
              imageOptions: results,
              imageUrl: results[0]?.url || '',
              imageAttribution: results[0]?.creator || '',
              imageLicense: results[0]?.license || '',
              imageLoading: false,
            }
          } catch {
            return { ...line, imageLoading: false }
          }
        }))
        setInvoiceLines(withImages)
      } else {
        const firstLine = verifiedExtraction.lineItems[0]
        const productName = firstLine?.description || verifiedExtraction.name
        setInvoiceLines([])
        if (productName) setName(productName)
        if (firstLine) {
          setPurchasePrice(firstLine.amount.toFixed(2))
          setQuantity(String(firstLine.quantity || 1))
        } else if (verifiedExtraction.amount !== null) {
          setPurchasePrice(verifiedExtraction.amount.toFixed(2))
          setQuantity(String(verifiedExtraction.quantity || 1))
        }
        if (productName) await loadImages(productName)
        else setImageError('Der Produktname war auf dem Beleg nicht eindeutig. Bitte trage ihn selbst ein.')
      }
      setScanStage('Automatische Auswertung abgeschlossen')
    } catch (error) {
      setScanError(error instanceof Error ? error.message : 'Der Beleg konnte nicht gelesen werden.')
    } finally {
      setScanBusy(false)
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault()
    if (invoiceLines.length > 0) {
      if (!selectedLines.length || !exchangeRates.rates[purchaseCurrency] || selectedLines.some(line => !line.description.trim() || Number(line.quantity) < 1 || Number(line.amount) <= 0)) return
    } else if (!name.trim() || purchasePrice === '' || !Number.isFinite(Number(purchasePrice)) || !exchangeRates.rates[purchaseCurrency] || Number(quantity) < 1) {
      return
    }

    setSaving(true)
    const common = {
      category,
      platform,
      salePrice: product?.salePrice || 0,
      shipping: product?.shipping || 0,
      fees: product?.fees || 0,
      purchaseDate,
      saleDate: product?.saleDate || '',
      status: product?.status || 'Auf Lager' as Status,
      receiptPath,
      receiptAttachments: product?.receiptAttachments || [],
    }

    let products: Product[]
    if (invoiceLines.length > 0) {
      products = selectedLines.flatMap(line => {
        const count = Math.max(1, Math.floor(Number(line.quantity) || 1))
        const groupId = crypto.randomUUID()
        const unitPrices = splitMoneyAmount(convertAmountToEur(Number(line.amount || 0), purchaseCurrency, exchangeRates), count)
        return Array.from({ length: count }, (_, index) => ({
          id: crypto.randomUUID(),
          groupId,
          name: line.description.trim(),
          ...common,
          salePrice: 0,
          shipping: 0,
          fees: 0,
          status: 'Auf Lager' as Status,
          purchasePrice: unitPrices[index],
          quantity: 1,
          imageUrl: line.imageUrl,
          imageAttribution: line.imageAttribution,
          imageLicense: line.imageLicense,
        }))
      })
    } else if (product) {
      products = [{
        id: product.id,
        groupId: product.groupId || product.id,
        name: name.trim(),
        ...common,
        purchasePrice: purchasePriceInEur,
        quantity: 1,
        imageUrl,
        imageAttribution,
        imageLicense,
      }]
    } else {
      const count = Math.max(1, Math.floor(Number(quantity) || 1))
      const groupId = crypto.randomUUID()
      products = Array.from({ length: count }, () => ({
        id: crypto.randomUUID(),
        groupId,
        name: name.trim(),
        ...common,
        salePrice: 0,
        shipping: 0,
        fees: 0,
        status: 'Auf Lager' as Status,
        purchasePrice: purchasePriceInEur,
        quantity: 1,
        imageUrl,
        imageAttribution,
        imageLicense,
      }))
    }

    void onSave(products, invoiceFile, productPhotoFile, additionalReceiptFiles, invoiceLabel).then(saved => {
      if (saved) onClose()
    }).finally(() => setSaving(false))
  }

  const selection = !showForm && !product

  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !saving) onClose() }}><div ref={modalSurfaceRef} tabIndex={-1} aria-label={product ? 'Produkt bearbeiten' : 'Produkt hinzufügen'} className="modal-card product-modal-card motion-focus-stage">
    <div className="modal-header"><div><span className="overline">{product ? 'INVENTAR' : 'NEUES INVENTAR'}</span><h2>{product ? 'Produkt bearbeiten' : 'Produkt hinzufügen'}</h2><p>{product ? 'Passe Produktdaten, Stückzahl und Beleg an.' : 'Starte mit einem Kassenbon, einer Rechnung oder der manuellen Erfassung.'}</p></div><button className="modal-close" onClick={onClose} disabled={saving}><X size={19}/></button></div>
    <div className="invoice-entry">
      <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={e => { void handleInvoiceFile(e.target.files?.[0]); e.currentTarget.value = '' }}/>
      <input ref={fileInput} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" hidden onChange={e => { void handleInvoiceFile(e.target.files?.[0]); e.currentTarget.value = '' }}/>
      <input ref={receiptInput} type="file" multiple accept="application/pdf,image/jpeg,image/png,image/webp,image/heic" hidden onChange={e => { Array.from(e.target.files || []).forEach(file => { void handleReceiptAttachment(file) }); e.currentTarget.value = '' }}/>
      {selection && <div className="invoice-choice-grid">
        <button type="button" className="invoice-choice featured" onClick={() => setShowForm(true)}><span className="invoice-choice-icon"><Pencil size={22}/></span><strong>Manuell erfassen</strong><small>Produktdaten selbst eingeben</small><span className="choice-cta">Manuell starten <ExternalLink size={13}/></span></button>
        <button type="button" className="invoice-choice" onClick={() => cameraInput.current?.click()}><span className="invoice-choice-icon"><Camera size={22}/></span><strong>Rechnung scannen</strong><small>Kamera öffnen und Beleg fotografieren</small><span className="choice-cta">Kamera starten <ExternalLink size={13}/></span></button>
        <button type="button" className="invoice-choice" onClick={() => fileInput.current?.click()}><span className="invoice-choice-icon"><FileUp size={22}/></span><strong>Datei hochladen</strong><small>PDF oder Bild auswählen</small><span className="choice-cta">Datei wählen <ExternalLink size={13}/></span></button>
      </div>}
      {!selection && <div className="invoice-toolbar"><div className="invoice-file-status">{invoiceFile ? <><FileText size={16}/><span>{invoiceLabel}: {invoiceFile.name}</span></> : getReceiptAttachments(product || {}).length ? <><FileText size={16}/><span>{getReceiptAttachments(product || {}).length} gespeicherte Rechnung(en)</span></> : <><FileText size={16}/><span>Noch keine Rechnung angehängt</span></>}{additionalReceiptFiles.map((item,index)=><span key={index} className="receipt-pending-name">{item.label}: {item.file.name}</span>)}{receiptDetectionBusy && <small>Händler wird erkannt …</small>}</div><div className="invoice-toolbar-actions"><button type="button" onClick={() => cameraInput.current?.click()}><Camera size={14}/> Scannen</button><button type="button" onClick={() => fileInput.current?.click()}><FileUp size={14}/> Scan-Datei</button><button type="button" onClick={() => receiptInput.current?.click()}><FileText size={14}/> Weitere Rechnung</button></div></div>}
      {scanBusy && <div className="scan-progress"><div className="scan-progress-top"><span><RefreshCw size={14} className="spin"/> {scanStage}</span><strong>{scanProgress}%</strong></div><div className="progress-track"><i style={{width: scanProgress + '%'}}/></div><small>Die lokale KI analysiert Belegtext und Tabellenpositionen. Das Modell wird einmalig geladen (mehrere hundert MB) und danach im Browser zwischengespeichert. Deine Rechnung wird nicht an einen KI-Dienst hochgeladen.</small></div>}
      {scanError && <div className="inline-error">{scanError}</div>}
    </div>
    {showForm && <form onSubmit={submit}><div className="form-grid">
      {invoiceLines.length === 0 && <div
        className={'receipt-dropzone' + (receiptDragActive ? ' is-dragging' : '')}
        role="button"
        tabIndex={0}
        aria-label="Rechnung per Drag and Drop hinzufügen oder Datei auswählen"
        onClick={() => receiptInput.current?.click()}
        onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); receiptInput.current?.click() } }}
        onDragEnter={event => { event.preventDefault(); setReceiptDragActive(true) }}
        onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setReceiptDragActive(true) }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setReceiptDragActive(false) }}
        onDrop={handleReceiptDrop}
      >
        <span className="receipt-dropzone-icon"><FileUp size={17}/></span>
        <span className="receipt-dropzone-copy"><strong>Rechnung hier ablegen</strong><small>PDF oder Bild per Drag & Drop hinzufügen</small></span>
        <span className="receipt-dropzone-action">Datei auswählen</span>
      </div>}
      {invoiceLines.length > 0 ? <div className="invoice-lines-panel full">
        <div className="invoice-currency-row"><label className="field"><span>Währung auf dem Beleg</span><select value={purchaseCurrency} onChange={e => setPurchaseCurrency(e.target.value as CurrencyCode)}>{availableCurrencies.map(option => <option key={option.code} value={option.code}>{option.code} · {option.label}</option>)}</select></label><span>Erkannte Beträge werden mit dem EZB-Referenzkurs in EUR umgerechnet.</span></div>
        <div className="invoice-lines-heading"><div><strong>{invoiceLines.length} erkannte Positionen</strong><small>Sichere Positionen sind vorausgewählt. Unsichere Erkennungen musst du aktiv auswählen. Prüfe Namen, Stückzahl und Gesamtpreis je Position.</small></div><span>{selectedLines.length} ausgewählt</span></div>
        {invoiceLines.map(line => <div className="invoice-line-card" key={line.id}>
          <div className="invoice-line-top"><label className="motion-checkbox invoice-select-check"><input type="checkbox" aria-label={line.description + ' auswählen'} checked={line.selected} onChange={e => updateInvoiceLine(line.id,{selected:e.target.checked})}/><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 10.3l3.6 3.5 7.4-7.5"/></svg></label><input className="invoice-line-name" value={line.description} onChange={e => updateInvoiceLine(line.id,{description:e.target.value})} aria-label="Artikelname"/><span className={line.productVerification === 'name' ? 'invoice-confidence review' : line.confidence >= 0.72 ? 'invoice-confidence good' : 'invoice-confidence review'}>{line.productVerification === 'barcode' ? 'EAN bestätigt' : line.productVerification === 'name' ? 'Katalogtreffer prüfen' : line.confidence >= 0.72 ? 'Sicher' : 'Bitte prüfen'} · {Math.round(line.confidence * 100)}%</span></div>
          <div className="invoice-line-bottom">
            <label><span>Stück</span><input type="number" min="1" step="1" value={line.quantity} onChange={e => updateInvoiceLine(line.id,{quantity:Number(e.target.value)})}/></label>
            <label><span>Gesamtpreis ({purchaseCurrency})</span><input type="number" min="0" step="0.01" value={line.amount} onChange={e => updateInvoiceLine(line.id,{amount:Number(e.target.value)})}/></label>
            <div className="invoice-line-image">
              {line.imageUrl ? <img src={line.imageUrl} alt={line.description}/> : <span className="invoice-line-no-image"><ImagePlus size={16}/></span>}
              <div><small>{line.imageAttribution ? 'Bild: ' + line.imageAttribution : line.imageLoading ? 'Bild wird gesucht …' : 'Kein Bild gefunden'}</small><button type="button" onClick={() => void toggleLineImageOptions(line)}>{line.showImageOptions ? 'Auswahl schließen' : 'Bild ändern'}</button></div>
            </div>
          </div>
          {line.showImageOptions && <div className="invoice-line-options" onPointerMove={handleImageGroupPointerMove} onPointerLeave={resetImageGroupPointer}>
            {line.imageLoading ? <small>Bildsuche läuft …</small> : line.imageOptions.map(option => <button type="button" key={option.id} className={line.imageUrl === option.url ? 'image-choice-thumb chosen' : 'image-choice-thumb'} onClick={() => updateInvoiceLine(line.id,{imageUrl:option.url,imageAttribution:option.creator,imageLicense:option.license,showImageOptions:false})}><img src={option.thumbnail} alt={option.title}/></button>)}
            <a href={googleImagesUrl(line.description)} target="_blank" rel="noreferrer">Google Bilder öffnen <ExternalLink size={12}/></a>
          </div>}
        </div>)}
        <div className="invoice-lines-total"><span>Ausgewählte Artikel · {selectedLineQuantity} Stück</span><strong>{money(selectedLineTotalEur)}</strong></div>
      </div> : <>
        <label className="field full"><span>Produktname *</span><input autoFocus required value={name} onChange={e=>setName(e.target.value)} placeholder="z. B. Pokémon ETB – Hidden Fates"/></label>
        <label className="field"><span>{product ? 'Stück' : 'Stückzahl *'}</span><input required type="number" min="1" step="1" disabled={Boolean(product)} value={product ? '1' : quantity} onChange={e=>setQuantity(e.target.value)}/></label>
        <label className="field"><span>{'Einkaufspreis je Stück (' + purchaseCurrency + ') *'}</span><input required type="number" min="0" step="0.01" inputMode="decimal" value={purchasePrice} onChange={e=>setPurchasePrice(e.target.value)} placeholder="0,00"/></label>
      </>}
      <details className="product-extra-details full">
        <summary>Weitere Angaben (optional)</summary>
        <div className="form-grid product-extra-grid">
          {invoiceLines.length === 0 && <label className="field"><span>Einkaufswährung</span><select value={purchaseCurrency} onChange={e=>setPurchaseCurrency(e.target.value as CurrencyCode)}>{availableCurrencies.map(option => <option key={option.code} value={option.code}>{option.code} · {option.label}</option>)}</select></label>}
          <label className="field"><span>Ordner</span><select value={category} onChange={e=>setCategory(e.target.value)}><option value="">Unsortiert</option>{folders.map(option => <option key={option.id} value={option.name}>{option.name}</option>)}</select></label>
          <label className="field"><span>Einkaufsdatum</span><input type="date" value={purchaseDate} onChange={e=>setPurchaseDate(e.target.value)}/></label>
          <label className="field"><span>Gekauft bei</span><select value={platform} onChange={e=>setPlatform(e.target.value)}><option value="">Nicht angegeben</option><option>eBay</option><option>Kleinanzeigen</option><option>Vinted</option><option>Cardmarket</option><option>Facebook Marketplace</option><option>Sonstige</option></select></label>
          {invoiceLines.length === 0 && <div className="product-image-optional full">
            <span>Produktfoto (optional)</span>
            <input ref={productPhotoInput} type="file" accept="image/*" hidden onChange={e => {const file=e.target.files?.[0]; if(file){setProductPhotoFile(file);setImageUrl('');setImageAttribution('Eigenes Foto');setImageLicense('');setImageOptionsVisible(false)} e.currentTarget.value=''}}/>
            {productPhotoFile ? <div className="selected-image"><img src={URL.createObjectURL(productPhotoFile)} alt="Eigenes Produktfoto"/><div><strong>{productPhotoFile.name}</strong><small>Eigenes Foto · wird beim Speichern hochgeladen</small><button type="button" onClick={() => {setProductPhotoFile(null);if(product) setImageUrl(product.imageUrl || '');else setImageUrl('')}}>Auswahl entfernen</button></div></div> : imageUrl ? <div className="selected-image"><img src={imageUrl} alt="Produktbild"/><div><strong>Produktbild ausgewählt</strong><small>{imageAttribution ? 'Bildnachweis: ' + imageAttribution : 'Bild automatisch gewählt'}{imageLicense ? ' · ' + imageLicense : ''}</small><button type="button" onClick={() => {setImageUrl('');setImageAttribution('');setImageLicense('')}}>Entfernen</button></div></div> : <div className="image-empty"><ImagePlus size={18}/><span>{imageError || 'Noch kein Produktfoto hinterlegt.'}</span></div>}
            <div className="image-search-row"><button type="button" className="button-secondary" onClick={() => productPhotoInput.current?.click()}><ImagePlus size={14}/> Eigenes Foto auswählen</button><button type="button" className="button-secondary" disabled={!name.trim() || imageBusy} onClick={() => {setImageOptionsVisible(v=>!v); if (!imageResults.length) void loadImages(name,true)}}>{imageBusy ? <RefreshCw size={14} className="spin"/> : <Search size={14}/>} {imageOptionsVisible ? 'Auswahl schließen' : 'Produktfoto suchen'}</button>{name.trim() && <a href={googleImagesUrl(name)} target="_blank" rel="noreferrer">Google Bilder <ExternalLink size={12}/></a>}</div>
            {imageOptionsVisible && <div className="image-suggestions" onPointerMove={handleImageGroupPointerMove} onPointerLeave={resetImageGroupPointer}>{imageResults.map(item => <button type="button" key={item.id} className={imageUrl===item.url ? 'image-choice-thumb chosen' : 'image-choice-thumb'} onClick={() => {setImageUrl(item.url);setImageAttribution(item.creator);setImageLicense(item.license);setImageOptionsVisible(false)}}><img src={item.thumbnail} alt={item.title}/><span>{item.creator || item.title}</span></button>)}</div>}
          </div>}
          {invoiceLines.length === 0 && purchaseCurrency !== 'EUR' && purchasePrice !== '' && <p className="currency-preview full" role="status">Wird gespeichert als {formatBaseAmount(purchasePriceInEur, 'EUR', exchangeRates.rates)} · EZB-Referenzkurs vom {exchangeRates.date ? new Date(exchangeRates.date + 'T12:00:00').toLocaleDateString('de-DE') : 'letzten verfügbaren Banktag'}</p>}
        </div>
      </details>
      <div className="form-note full"><Package size={15}/> Das Produkt wird zunächst als Bestand gespeichert. Den Verkauf kannst du später direkt im Inventar eintragen.</div>
      {ocrText && <details className="ocr-details full"><summary>Erkannten Rechnungstext anzeigen</summary><pre>{ocrText.slice(0, 8000)}</pre></details>}
    </div><div className="modal-actions"><button type="button" className="button-ghost" onClick={onClose} disabled={saving}>Abbrechen</button><button type="submit" className={saving ? 'button-primary action-progress-button is-progress' : 'button-primary action-progress-button'} aria-busy={saving} disabled={saving || scanBusy || (invoiceLines.length > 0 && selectedLines.length === 0)}>{saving ? <LoaderCircle size={15} className="spin"/> : null}{saving ? 'Speichert …' : product ? 'Änderungen speichern' : invoiceLines.length > 0 ? selectedLines.length + ' Positionen hinzufügen' : 'Produkt speichern'}</button></div></form>}
  </div></div>
}



type GoogleTokenResponse = { access_token?: string; error?: string; expires_in?: number }
type GoogleTokenClient = { requestAccessToken: (options?: { prompt?: string }) => void }
type GoogleIdentity = {
  accounts: {
    oauth2: {
      revoke?: (token: string, callback: () => void) => void
      initTokenClient: (options: {
        client_id: string
        scope: string
        callback: (response: GoogleTokenResponse) => void
        error_callback?: (error: { type?: string; message?: string }) => void
      }) => GoogleTokenClient
    }
  }
}

function HelpModal({ onClose }: { onClose: () => void }) {
  return <div className="modal-backdrop help-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}><section className="modal-card help-card">
    <div className="modal-header"><div><span className="overline">RESSELLMANAGER GUIDE</span><h2>Wie können wir helfen?</h2><p>Die wichtigsten Funktionen auf einen Blick.</p></div><button className="modal-close" onClick={onClose}><X size={19}/></button></div>
    <div className="help-content">
      <div className="help-item"><span><FileUp size={18}/></span><div><strong>Rechnung intelligent erfassen</strong><p>Die lokale Florence-2-KI liest Text und Tabellenpositionen im Browser aus. Positionen werden anhand von Tabellenstruktur und Summen geprüft. Unsichere Treffer musst du vor dem Speichern auswählen. Falls die KI auf dem Gerät nicht läuft, springt die normale Browser-Texterkennung ein. Beim ersten Einsatz wird das KI-Modell einmalig aus dem Internet geladen (mehrere hundert MB).</p></div></div>
      <div className="help-item"><span><ImagePlus size={18}/></span><div><strong>Produktbilder</strong><p>Nach der Rechnungserkennung wird automatisch das bestplatzierte kommerziell nutzbare Bild von Openverse ausgewählt. Über „Bild ändern“ kannst du andere Bilder ansehen. Google Bilder öffnet eine separate Suche; deren erstes Ergebnis kann die App nicht automatisch auslesen.</p></div></div>
      <div className="help-item"><span><Moon size={18}/></span><div><strong>Dark Mode</strong><p>Über das Mond-/Sonnensymbol oben kannst du jederzeit zwischen dunklem und hellem Erscheinungsbild wechseln.</p></div></div>
      <div className="help-item"><span><HardDrive size={18}/></span><div><strong>Cloud-Daten</strong><p>Deine Produkte, Einstellungen und Originalbelege werden deinem Konto zugeordnet und zwischen deinen Geräten synchronisiert. Erstelle trotzdem regelmäßig ein PDF-Backup. Für die Bildsuche wird nur der erkannte Produktname an Openverse übermittelt.</p></div></div>
    </div>
    <div className="modal-actions"><button className="button-primary" onClick={onClose}>Alles klar</button></div>
  </section></div>
}

export default App
