export type AnalyticsRange = '7d' | '30d' | '90d' | 'ytd' | 'all'
export type AnalyticsInterval = 'day' | 'week' | 'month'

export type AnalyticsProduct = {
  id: string
  name: string
  category?: string
  platform?: string
  purchasePrice: number
  salePrice: number
  shipping: number
  fees: number
  purchaseDate?: string
  saleDate?: string
  status: string
}

export type AnalyticsPeriod = {
  from: string
  to: string
  previousFrom: string | null
  previousTo: string | null
  days: number
}

export type SalesSummary = {
  count: number
  revenue: number
  purchaseCost: number
  shipping: number
  fees: number
  profit: number
  averageProfit: number
  margin: number
}

export type SalesBreakdown = {
  key: string
  label: string
  count: number
  revenue: number
  profit: number
  margin: number
}

export type SalesTrendPoint = {
  key: string
  label: string
  revenue: number
  profit: number
  count: number
}

function parseLocalDate(value?: string): Date | null {
  if (!value || !/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day, 12, 0, 0, 0)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : null
}

function dateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return year + '-' + month + '-' + day
}

function addDays(date: Date, amount: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount, 12, 0, 0, 0)
}

function daysBetween(start: Date, end: Date): number {
  const startUtc = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())
  const endUtc = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate())
  return Math.max(1, Math.round((endUtc - startUtc) / 86_400_000) + 1)
}

export function getAnalyticsSaleDate(product: Pick<AnalyticsProduct, 'saleDate' | 'purchaseDate'>): { date: string | null; usedPurchaseDate: boolean } {
  const saleDate = parseLocalDate(product.saleDate)
  if (saleDate) return { date: dateKey(saleDate), usedPurchaseDate: false }
  const purchaseDate = parseLocalDate(product.purchaseDate)
  if (purchaseDate) return { date: dateKey(purchaseDate), usedPurchaseDate: true }
  return { date: null, usedPurchaseDate: false }
}

export function getAnalyticsPeriod(range: AnalyticsRange, now = new Date(), sales: AnalyticsProduct[] = []): AnalyticsPeriod {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0)
  let start: Date
  let previousFrom: Date | null = null
  let previousTo: Date | null = null

  if (range === 'all') {
    const dates = sales
      .filter(product => product.status === 'Verkauft')
      .map(product => parseLocalDate(getAnalyticsSaleDate(product).date || '')).filter((date): date is Date => date !== null)
      .sort((a, b) => a.getTime() - b.getTime())
    start = dates[0] || addDays(today, -29)
  } else if (range === 'ytd') {
    start = new Date(today.getFullYear(), 0, 1, 12, 0, 0, 0)
  } else {
    const days = range === '7d' ? 7 : range === '30d' ? 30 : 90
    start = addDays(today, -(days - 1))
  }

  const days = daysBetween(start, today)
  if (range !== 'all') {
    previousTo = addDays(start, -1)
    previousFrom = addDays(previousTo, -(days - 1))
  }

  return {
    from: dateKey(start),
    to: dateKey(today),
    previousFrom: previousFrom ? dateKey(previousFrom) : null,
    previousTo: previousTo ? dateKey(previousTo) : null,
    days,
  }
}

export function filterSalesByPeriod(
  products: AnalyticsProduct[],
  from: string,
  to: string,
  platform = 'Alle',
  category = 'Alle',
): AnalyticsProduct[] {
  return products.filter(product => {
    if (product.status !== 'Verkauft') return false
    const saleDate = getAnalyticsSaleDate(product).date
    if (!saleDate || saleDate < from || saleDate > to) return false
    if (platform !== 'Alle' && (product.platform?.trim() || 'Ohne Plattform') !== platform) return false
    if (category !== 'Alle' && (product.category?.trim() || 'Ohne Kategorie') !== category) return false
    return true
  })
}

export function summarizeSales(products: AnalyticsProduct[]): SalesSummary {
  const revenue = products.reduce((sum, product) => sum + finiteMoney(product.salePrice), 0)
  const purchaseCost = products.reduce((sum, product) => sum + finiteMoney(product.purchasePrice), 0)
  const shipping = products.reduce((sum, product) => sum + finiteMoney(product.shipping), 0)
  const fees = products.reduce((sum, product) => sum + finiteMoney(product.fees), 0)
  const profit = revenue - purchaseCost - shipping - fees
  return {
    count: products.length,
    revenue,
    purchaseCost,
    shipping,
    fees,
    profit,
    averageProfit: products.length ? profit / products.length : 0,
    margin: revenue ? profit / revenue * 100 : 0,
  }
}

function finiteMoney(value: number): number {
  return Number.isFinite(value) ? value : 0
}

export function compareMetric(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null
  return (current - previous) / Math.abs(previous) * 100
}

export function chooseAnalyticsInterval(range: AnalyticsRange, days: number): AnalyticsInterval {
  if (range === 'ytd' || days > 120) return 'month'
  if (range === '90d' || days > 45) return 'week'
  return 'day'
}

export function buildSalesTrend(
  products: AnalyticsProduct[],
  from: string,
  to: string,
  interval: AnalyticsInterval,
): SalesTrendPoint[] {
  const start = parseLocalDate(from)
  const end = parseLocalDate(to)
  if (!start || !end || start > end) return []

  const bucketStart = (date: Date): Date => {
    if (interval === 'month') return new Date(date.getFullYear(), date.getMonth(), 1, 12)
    if (interval === 'week') {
      const mondayOffset = (date.getDay() + 6) % 7
      return addDays(date, -mondayOffset)
    }
    return date
  }
  const bucketEnd = (date: Date): Date => {
    if (interval === 'month') return new Date(date.getFullYear(), date.getMonth() + 1, 0, 12)
    if (interval === 'week') return addDays(date, 6)
    return date
  }
  const buckets = new Map<string, SalesTrendPoint>()
  let cursor = bucketStart(start)
  while (cursor <= end) {
    const key = dateKey(cursor)
    const label = interval === 'month'
      ? cursor.toLocaleDateString('de-DE', { month: 'short', year: '2-digit' })
      : interval === 'week'
        ? 'KW ab ' + cursor.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })
        : cursor.toLocaleDateString('de-DE', { day: '2-digit', month: 'short' })
    buckets.set(key, { key, label, revenue: 0, profit: 0, count: 0 })
    cursor = interval === 'month'
      ? new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1, 12)
      : addDays(cursor, interval === 'week' ? 7 : 1)
  }

  for (const product of products) {
    const productDate = parseLocalDate(getAnalyticsSaleDate(product).date || '')
    if (!productDate || productDate < start || productDate > end) continue
    const key = dateKey(bucketStart(productDate))
    const bucket = buckets.get(key)
    if (!bucket) continue
    const revenue = finiteMoney(product.salePrice)
    bucket.revenue += revenue
    bucket.profit += revenue - finiteMoney(product.purchasePrice) - finiteMoney(product.shipping) - finiteMoney(product.fees)
    bucket.count += 1
  }

  return Array.from(buckets.values()).sort((a, b) => a.key.localeCompare(b.key))
}

export function groupSalesBy(
  products: AnalyticsProduct[],
  dimension: 'platform' | 'category',
): SalesBreakdown[] {
  const groups = new Map<string, AnalyticsProduct[]>()
  for (const product of products) {
    const value = (dimension === 'platform' ? product.platform : product.category)?.trim()
    const label = value || (dimension === 'platform' ? 'Ohne Plattform' : 'Ohne Kategorie')
    const rows = groups.get(label) || []
    rows.push(product)
    groups.set(label, rows)
  }
  return Array.from(groups.entries()).map(([label, rows]) => {
    const summary = summarizeSales(rows)
    return {
      key: label.toLocaleLowerCase('de-DE'),
      label,
      count: summary.count,
      revenue: summary.revenue,
      profit: summary.profit,
      margin: summary.margin,
    }
  }).sort((a, b) => b.profit - a.profit || b.revenue - a.revenue)
}

export function groupSalesByProduct(products: AnalyticsProduct[]): SalesBreakdown[] {
  const groups = new Map<string, AnalyticsProduct[]>()
  for (const product of products) {
    const label = product.name.trim() || 'Unbenanntes Produkt'
    const key = label.toLocaleLowerCase('de-DE') + '|' + (product.platform || '').toLocaleLowerCase('de-DE')
    const rows = groups.get(key) || []
    rows.push(product)
    groups.set(key, rows)
  }
  return Array.from(groups.entries()).map(([key, rows]) => {
    const summary = summarizeSales(rows)
    return {
      key,
      label: rows[0].name.trim() || 'Unbenanntes Produkt',
      count: summary.count,
      revenue: summary.revenue,
      profit: summary.profit,
      margin: summary.margin,
    }
  }).sort((a, b) => b.profit - a.profit || b.revenue - a.revenue)
}

export function hasMissingSaleDates(products: AnalyticsProduct[]): boolean {
  return products.some(product => product.status === 'Verkauft' && !parseLocalDate(product.saleDate))
}
