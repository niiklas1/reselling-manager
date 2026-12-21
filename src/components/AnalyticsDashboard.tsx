import { useMemo, useState } from 'react'
import {
  ArrowDownRight, ArrowUpRight, CalendarDays, ChartNoAxesCombined, Download,
  Package, Percent, ShoppingBag, Tag, TrendingUp, Wallet,
} from 'lucide-react'
import {
  buildSalesTrend,
  chooseAnalyticsInterval,
  compareMetric,
  filterSalesByPeriod,
  getAnalyticsPeriod,
  getAnalyticsSaleDate,
  groupSalesBy,
  groupSalesByProduct,
  hasMissingSaleDates,
  summarizeSales,
  type AnalyticsProduct,
  type AnalyticsRange,
  type SalesSummary,
} from '../lib/analytics'

type AnalyticsDashboardProps = {
  products: AnalyticsProduct[]
  formatMoney: (value: number) => string
  onAddProduct: () => void
}

const RANGE_OPTIONS: Array<{ value: AnalyticsRange; label: string }> = [
  { value: '7d', label: '7 Tage' },
  { value: '30d', label: '30 Tage' },
  { value: '90d', label: '90 Tage' },
  { value: 'ytd', label: 'Dieses Jahr' },
  { value: 'all', label: 'Gesamt' },
]

function parseDate(value: string): Date {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day, 12, 0, 0, 0)
}

function displayPeriod(from: string, to: string): string {
  const start = parseDate(from)
  const end = parseDate(to)
  const sameYear = start.getFullYear() === end.getFullYear()
  const left = start.toLocaleDateString('de-DE', { day: '2-digit', month: 'short' })
  const right = end.toLocaleDateString('de-DE', { day: '2-digit', month: 'short', ...(sameYear ? { year: 'numeric' } : { year: 'numeric' }) })
  return left + ' – ' + right
}

function formatChange(current: number, previous: number, range: AnalyticsRange): { label: string; tone: 'positive' | 'negative' | 'neutral'; icon: 'up' | 'down' | 'none' } {
  if (range === 'all') return { label: 'Gesamter Erfassungszeitraum', tone: 'neutral', icon: 'none' }
  const change = compareMetric(current, previous)
  if (change === null) {
    return current > 0
      ? { label: 'Neu im Zeitraum', tone: 'positive', icon: 'up' }
      : { label: 'Keine Vergleichsdaten', tone: 'neutral', icon: 'none' }
  }
  if (Math.abs(change) < 0.05) return { label: 'Unverändert zur Vorperiode', tone: 'neutral', icon: 'none' }
  return {
    label: (change > 0 ? '+' : '') + change.toLocaleString('de-DE', { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + '% zur Vorperiode',
    tone: change > 0 ? 'positive' : 'negative',
    icon: change > 0 ? 'up' : 'down',
  }
}

function Delta({ current, previous, range }: { current: number; previous: number; range: AnalyticsRange }) {
  const change = formatChange(current, previous, range)
  return <span className={'analytics-delta ' + change.tone}>
    {change.icon === 'up' ? <ArrowUpRight size={13}/> : change.icon === 'down' ? <ArrowDownRight size={13}/> : null}
    {change.label}
  </span>
}

function AnalyticsKpi({ icon, label, value, detail, current, previous, range, tone }: {
  icon: React.ReactNode
  label: string
  value: string
  detail: string
  current: number
  previous: number
  range: AnalyticsRange
  tone: 'violet' | 'green' | 'blue' | 'amber'
}) {
  return <article className="analytics-kpi">
    <div className="analytics-kpi-top">
      <span>{label}</span>
      <span className={'analytics-kpi-icon ' + tone}>{icon}</span>
    </div>
    <strong className="analytics-kpi-value">{value}</strong>
    <div className="analytics-kpi-bottom">
      <Delta current={current} previous={previous} range={range}/>
      <span>{detail}</span>
    </div>
  </article>
}

function TrendChart({ points, metric, formatMoney }: {
  points: ReturnType<typeof buildSalesTrend>
  metric: 'revenue' | 'profit'
  formatMoney: (value: number) => string
}) {
  const width = 760
  const height = 278
  const plot = { left: 94, right: 742, top: 20, bottom: 220 }
  const values = points.map(point => point[metric])
  const minValue = metric === 'profit' ? Math.min(0, ...values) : 0
  const rawMaxValue = Math.max(0, ...values)
  const maxValue = rawMaxValue === minValue ? minValue + 1 : rawMaxValue
  const spread = maxValue - minValue || 1
  const y = (value: number) => plot.bottom - ((value - minValue) / spread) * (plot.bottom - plot.top)
  const x = (index: number) => points.length <= 1
    ? (plot.left + plot.right) / 2
    : plot.left + index / (points.length - 1) * (plot.right - plot.left)
  const coords = points.map((point, index) => ({ x: x(index), y: y(point[metric]), point }))
  const linePath = coords.map((point, index) => (index === 0 ? 'M' : 'L') + point.x.toFixed(2) + ' ' + point.y.toFixed(2)).join(' ')
  const zeroY = y(0)
  const areaPath = coords.length
    ? linePath + ' L ' + coords[coords.length - 1].x.toFixed(2) + ' ' + zeroY.toFixed(2) + ' L ' + coords[0].x.toFixed(2) + ' ' + zeroY.toFixed(2) + ' Z'
    : ''
  const ticks = Array.from({ length: 5 }, (_, index) => maxValue - index * spread / 4)
  const labelIndexes = new Set(points.length <= 6
    ? points.map((_, index) => index)
    : Array.from({ length: 6 }, (_, index) => Math.round(index * (points.length - 1) / 5)))

  if (!points.length) return <div className="analytics-chart-empty">Für diesen Zeitraum liegen keine datierten Verkäufe vor.</div>

  return <>
    <svg className="analytics-trend-svg" viewBox={'0 0 ' + width + ' ' + height} role="img" aria-label={(metric === 'revenue' ? 'Umsatz' : 'Gewinn') + ' im Zeitverlauf'}>
      <defs>
        <linearGradient id="analyticsTrendFill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={metric === 'revenue' ? '#7c67ed' : '#36b28b'} stopOpacity=".25"/>
          <stop offset="100%" stopColor={metric === 'revenue' ? '#7c67ed' : '#36b28b'} stopOpacity=".015"/>
        </linearGradient>
      </defs>
      {ticks.map((tick, index) => <g key={index}>
        <line x1={plot.left} x2={plot.right} y1={y(tick)} y2={y(tick)} className="analytics-chart-gridline"/>
        <text x={plot.left - 12} y={y(tick) + 4} textAnchor="end" className="analytics-chart-axis-label">{formatMoney(tick)}</text>
      </g>)}
      {metric === 'profit' && minValue < 0 && <line x1={plot.left} x2={plot.right} y1={zeroY} y2={zeroY} className="analytics-chart-zero"/>}
      <path d={areaPath} fill="url(#analyticsTrendFill)"/>
      <path d={linePath} className={'analytics-chart-line ' + metric}/>
      {coords.map((point, index) => <g key={point.point.key}>
        <circle cx={point.x} cy={point.y} r={labelIndexes.has(index) ? 4 : 2.5} className="analytics-chart-dot">
          <title>{point.point.label}: {formatMoney(point.point[metric])} · {point.point.count} Verkäufe</title>
        </circle>
        {labelIndexes.has(index) && <text x={point.x} y={plot.bottom + 27} textAnchor="middle" className="analytics-chart-axis-label">{point.point.label}</text>}
      </g>)}
    </svg>
    <div className="analytics-chart-sr" aria-live="polite">
      {points.map(point => point.label + ': ' + formatMoney(point[metric]) + ', ' + point.count + ' Verkäufe').join('; ')}
    </div>
  </>
}

function BreakdownList({ title, description, items, formatMoney, emptyText }: {
  title: string
  description: string
  items: ReturnType<typeof groupSalesBy>
  formatMoney: (value: number) => string
  emptyText: string
}) {
  const profitMax = Math.max(1, ...items.map(item => Math.abs(item.profit)))
  return <section className="analytics-card analytics-breakdown-card">
    <div className="analytics-card-heading"><div><h2>{title}</h2><p>{description}</p></div><Tag size={17}/></div>
    {items.length ? <div className="analytics-breakdown-list">
      {items.slice(0, 5).map((item, index) => <div className="analytics-breakdown-item" key={item.key}>
        <div className="analytics-breakdown-label">
          <span className="analytics-rank">{String(index + 1).padStart(2, '0')}</span>
          <strong title={item.label}>{item.label}</strong>
          <span className="analytics-breakdown-count">{item.count} {item.count === 1 ? 'Verkauf' : 'Verkäufe'}</span>
        </div>
        <div className="analytics-bar-track"><span className={item.profit < 0 ? 'is-negative' : ''} style={{ width: Math.abs(item.profit) / profitMax * 100 + '%' }}/></div>
        <div className={'analytics-breakdown-value ' + (item.profit < 0 ? 'is-negative' : '')}>{formatMoney(item.profit)}</div>
      </div>)}
    </div> : <div className="analytics-inline-empty">{emptyText}</div>}
  </section>
}

function exportRows(rows: AnalyticsProduct[], from: string, to: string) {
  const quote = (value: unknown) => '"' + String(value ?? '').replace(/"/g, '""') + '"'
  const headers = ['Verkaufsdatum', 'Produkt', 'Plattform', 'Kategorie', 'Umsatz', 'Einkaufspreis', 'Versand', 'Gebühren', 'Gewinn']
  const body = rows.map(product => {
    const saleDate = getAnalyticsSaleDate(product).date || ''
    const profit = product.salePrice - product.purchasePrice - product.shipping - product.fees
    return [
      saleDate, product.name, product.platform, product.category, product.salePrice,
      product.purchasePrice, product.shipping, product.fees, profit,
    ].map(quote).join(';')
  })
  const csv = '\uFEFF' + [headers.map(quote).join(';'), ...body].join('\r\n')
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'reselling-auswertung-' + from + '-bis-' + to + '.csv'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export default function AnalyticsDashboard({ products, formatMoney, onAddProduct }: AnalyticsDashboardProps) {
  const [range, setRange] = useState<AnalyticsRange>('30d')
  const [platform, setPlatform] = useState('Alle')
  const [category, setCategory] = useState('Alle')
  const [chartMetric, setChartMetric] = useState<'revenue' | 'profit'>('revenue')

  const sold = useMemo(() => products.filter(product => product.status === 'Verkauft'), [products])
  const period = useMemo(() => getAnalyticsPeriod(range, new Date(), sold), [range, sold])
  const platformOptions = useMemo(() => Array.from(new Set(sold.map(product => product.platform?.trim() || 'Ohne Plattform'))).sort((a, b) => a.localeCompare(b, 'de-DE')), [sold])
  const categoryOptions = useMemo(() => Array.from(new Set(sold.map(product => product.category?.trim() || 'Ohne Kategorie'))).sort((a, b) => a.localeCompare(b, 'de-DE')), [sold])

  const currentSales = useMemo(
    () => filterSalesByPeriod(sold, period.from, period.to, platform, category),
    [sold, period.from, period.to, platform, category],
  )
  const previousSales = useMemo(
    () => period.previousFrom && period.previousTo
      ? filterSalesByPeriod(sold, period.previousFrom, period.previousTo, platform, category)
      : [],
    [sold, period.previousFrom, period.previousTo, platform, category],
  )
  const current: SalesSummary = useMemo(() => summarizeSales(currentSales), [currentSales])
  const previous: SalesSummary = useMemo(() => summarizeSales(previousSales), [previousSales])
  const interval = chooseAnalyticsInterval(range, period.days)
  const trend = useMemo(
    () => buildSalesTrend(currentSales, period.from, period.to, interval),
    [currentSales, period.from, period.to, interval],
  )
  const platforms = useMemo(() => groupSalesBy(currentSales, 'platform'), [currentSales])
  const categories = useMemo(() => groupSalesBy(currentSales, 'category'), [currentSales])
  const topProducts = useMemo(() => groupSalesByProduct(currentSales).slice(0, 6), [currentSales])
  const costTotal = current.purchaseCost + current.shipping + current.fees
  const maxCost = Math.max(1, costTotal)
  const usesFallbackDates = currentSales.some(product => getAnalyticsSaleDate(product).usedPurchaseDate)
  const hasOlderMissingDates = hasMissingSaleDates(sold)
  const bestPlatform = platforms[0]
  const bestProduct = topProducts[0]
  const isEmpty = current.count === 0
  const dateLabel = range === 'all' ? 'Gesamter Erfassungszeitraum' : displayPeriod(period.from, period.to)

  const summaryText = isEmpty
    ? 'Sobald du Produkte als verkauft markierst und Verkaufspreise einträgst, entsteht hier deine Auswertung.'
    : current.profit >= 0
      ? 'Du hast ' + current.count + ' ' + (current.count === 1 ? 'Verkauf' : 'Verkäufe') + ' erfasst und daraus ' + formatMoney(current.profit) + ' Gewinn erzielt.'
      : 'Deine erfassten Verkäufe liegen in diesem Zeitraum bei ' + formatMoney(Math.abs(current.profit)) + ' Verlust. Prüfe besonders Einkaufspreise, Gebühren und Versand.'

  return <div className="analytics-page">
    <div className="page-header analytics-page-header motion-page-intro" key="analytics">
      <div className="page-header-copy">
        <div className="overline">ZAHLEN, TRENDS & PROFITABILITÄT</div>
        <h1>Auswertungen</h1>
        <p>Erkenne, womit du Umsatz machst und wo dein Gewinn entsteht.</p>
      </div>
      <button className="button-secondary analytics-export" type="button" onClick={() => exportRows(currentSales, period.from, period.to)} disabled={!currentSales.length}>
        <Download size={16}/> CSV exportieren
      </button>
    </div>

    <section className="analytics-controls" aria-label="Auswertungen filtern">
      <div className="analytics-range-control">
        <span className="analytics-control-label"><CalendarDays size={14}/> Zeitraum</span>
        <div className="analytics-range-tabs" role="group" aria-label="Zeitraum wählen">
          {RANGE_OPTIONS.map(option => <button
            key={option.value}
            type="button"
            className={range === option.value ? 'is-active' : ''}
            aria-pressed={range === option.value}
            onClick={() => setRange(option.value)}
          >{option.label}</button>)}
        </div>
        <span className="analytics-period-caption">{dateLabel}{range !== 'all' ? ' · Vergleich mit Vorperiode' : ''}</span>
      </div>
      <div className="analytics-filter-controls">
        <label><span>Plattform</span><select value={platform} onChange={event => setPlatform(event.target.value)}><option value="Alle">Alle Plattformen</option>{platformOptions.map(option => <option key={option} value={option}>{option}</option>)}</select></label>
        <label><span>Kategorie</span><select value={category} onChange={event => setCategory(event.target.value)}><option value="Alle">Alle Kategorien</option>{categoryOptions.map(option => <option key={option} value={option}>{option}</option>)}</select></label>
      </div>
    </section>

    <div className="analytics-kpi-grid">
      <AnalyticsKpi icon={<Wallet size={18}/>} label="Umsatz" value={formatMoney(current.revenue)} detail="Erfasste Verkaufspreise" current={current.revenue} previous={previous.revenue} range={range} tone="violet"/>
      <AnalyticsKpi icon={<TrendingUp size={18}/>} label="Realisierter Gewinn" value={formatMoney(current.profit)} detail="Nach Einkauf, Versand & Gebühren" current={current.profit} previous={previous.profit} range={range} tone="green"/>
      <AnalyticsKpi icon={<ShoppingBag size={18}/>} label="Verkäufe" value={String(current.count)} detail="Abgeschlossene Produktverkäufe" current={current.count} previous={previous.count} range={range} tone="blue"/>
      <AnalyticsKpi icon={<Percent size={18}/>} label="Ø Gewinn pro Verkauf" value={formatMoney(current.averageProfit)} detail={current.count ? current.margin.toLocaleString('de-DE', { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + '% Gewinnmarge' : 'Noch keine Verkäufe'} current={current.averageProfit} previous={previous.averageProfit} range={range} tone="amber"/>
    </div>

    <div className="analytics-lead-insight">
      <span className="analytics-insight-icon"><ChartNoAxesCombined size={17}/></span>
      <div><strong>{isEmpty ? 'Deine Auswertung startet mit dem ersten Verkauf' : current.profit >= 0 ? 'Dein Ergebnis im gewählten Zeitraum' : 'Dein Ergebnis braucht einen genaueren Blick'}</strong><p>{summaryText}</p></div>
      {isEmpty && <button type="button" className="analytics-insight-action" onClick={onAddProduct}><Package size={14}/> Produkt erfassen</button>}
    </div>

    <div className="analytics-primary-grid">
      <section className="analytics-card analytics-trend-card">
        <div className="analytics-card-heading analytics-trend-heading">
          <div><span className="analytics-section-eyebrow">ENTWICKLUNG</span><h2>Umsatz & Gewinn im Zeitverlauf</h2><p>{dateLabel} · {current.count} {current.count === 1 ? 'Verkauf' : 'Verkäufe'}</p></div>
          <div className="analytics-chart-switch" role="group" aria-label="Kennzahl im Diagramm">
            <button type="button" className={chartMetric === 'revenue' ? 'is-active' : ''} aria-pressed={chartMetric === 'revenue'} onClick={() => setChartMetric('revenue')}>Umsatz</button>
            <button type="button" className={chartMetric === 'profit' ? 'is-active' : ''} aria-pressed={chartMetric === 'profit'} onClick={() => setChartMetric('profit')}>Gewinn</button>
          </div>
        </div>
        <div className="analytics-chart-summary">
          <strong>{formatMoney(chartMetric === 'revenue' ? current.revenue : current.profit)}</strong>
          <span>{chartMetric === 'revenue' ? 'Umsatz im Zeitraum' : 'Gewinn im Zeitraum'}</span>
        </div>
        <div className="analytics-chart-plot">
          {current.count ? <TrendChart points={trend} metric={chartMetric} formatMoney={formatMoney}/> : <div className="analytics-chart-empty">Für diesen Zeitraum liegen noch keine datierten Verkäufe vor.</div>}
        </div>
        <div className="analytics-chart-footer"><span><i className={'analytics-chart-legend ' + chartMetric}/>{chartMetric === 'revenue' ? 'Umsatz' : 'Realisierter Gewinn'}</span><small>{interval === 'day' ? 'Tageswerte' : interval === 'week' ? 'Wochenwerte' : 'Monatswerte'}</small></div>
      </section>

      <section className="analytics-card analytics-cost-card">
        <div className="analytics-card-heading"><div><span className="analytics-section-eyebrow">KOSTENBLICK</span><h2>Wohin dein Geld fließt</h2><p>Erfasste Kosten der Verkäufe</p></div><Wallet size={17}/></div>
        <div className="analytics-cost-total"><strong>{formatMoney(costTotal)}</strong><span>Gesamtkosten</span></div>
        {[
          { label: 'Einkaufspreise', value: current.purchaseCost, className: 'purchase' },
          { label: 'Versand', value: current.shipping, className: 'shipping' },
          { label: 'Gebühren', value: current.fees, className: 'fees' },
        ].map(item => <div className="analytics-cost-row" key={item.className}>
          <div className="analytics-cost-label"><span><i className={item.className}/>{item.label}</span><strong>{formatMoney(item.value)}</strong></div>
          <div className="analytics-cost-track"><span className={item.className} style={{ width: item.value / maxCost * 100 + '%' }}/></div>
        </div>)}
        <div className="analytics-cost-foot"><span>Umsatz</span><strong>{formatMoney(current.revenue)}</strong></div>
        <div className="analytics-cost-foot is-profit"><span>Verbleibender Gewinn</span><strong>{formatMoney(current.profit)}</strong></div>
      </section>
    </div>

    <div className="analytics-secondary-grid">
      <BreakdownList title="Gewinn nach Plattform" description="Welche Verkaufskanäle sich am meisten lohnen" items={platforms} formatMoney={formatMoney} emptyText="In diesem Zeitraum gibt es noch keine Plattformdaten."/>
      <BreakdownList title="Gewinn nach Kategorie" description="Welche Produktgruppen den größten Ertrag bringen" items={categories} formatMoney={formatMoney} emptyText="Noch keine Kategorien vorhanden."/>
    </div>

    <section className="analytics-card analytics-products-card">
      <div className="analytics-card-heading"><div><span className="analytics-section-eyebrow">PRODUKTANALYSE</span><h2>Deine profitabelsten Produkte</h2><p>Sortiert nach realisiertem Gewinn im gewählten Zeitraum</p></div><Package size={17}/></div>
      {topProducts.length ? <div className="analytics-table-wrap">
        <table className="analytics-products-table">
          <thead><tr><th>Produkt</th><th>Verkäufe</th><th>Umsatz</th><th>Marge</th><th>Gewinn</th></tr></thead>
          <tbody>{topProducts.map((item, index) => <tr key={item.key}>
            <td><span className="analytics-product-rank">{String(index + 1).padStart(2, '0')}</span><strong>{item.label}</strong></td>
            <td>{item.count}</td>
            <td>{formatMoney(item.revenue)}</td>
            <td><span className="analytics-margin-pill">{item.margin.toLocaleString('de-DE', { maximumFractionDigits: 1, minimumFractionDigits: 1 })}%</span></td>
            <td className={item.profit < 0 ? 'is-negative' : 'is-positive'}>{formatMoney(item.profit)}</td>
          </tr>)}</tbody>
        </table>
      </div> : <div className="analytics-inline-empty">Sobald Verkäufe vorliegen, erscheinen hier deine profitabelsten Produkte.</div>}
    </section>

    {(bestPlatform || bestProduct) && <section className="analytics-takeaways">
      <div className="analytics-takeaway"><span className="analytics-takeaway-icon"><TrendingUp size={16}/></span><div><small>STÄRKSTE PLATTFORM</small><strong>{bestPlatform?.label || 'Noch keine Daten'}</strong><p>{bestPlatform ? formatMoney(bestPlatform.profit) + ' Gewinn aus ' + bestPlatform.count + ' Verkäufen' : 'Noch keine Daten'}</p></div></div>
      <div className="analytics-takeaway"><span className="analytics-takeaway-icon"><Package size={16}/></span><div><small>PROFITABELSTES PRODUKT</small><strong>{bestProduct?.label || 'Noch keine Daten'}</strong><p>{bestProduct ? formatMoney(bestProduct.profit) + ' Gewinn · ' + bestProduct.count + (bestProduct.count === 1 ? ' Verkauf' : ' Verkäufe') : 'Noch keine Daten'}</p></div></div>
    </section>}

    <p className="analytics-data-note">
      Grundlage sind als „Verkauft“ markierte Produkte. Umsatz entspricht dem eingetragenen Verkaufspreis; Gewinn = Verkaufspreis − Einkaufspreis − Versand − Gebühren. Steuern und nicht erfasste Zusatzkosten sind nicht enthalten.
      {usesFallbackDates && ' Bei einzelnen älteren Verkäufen ohne Verkaufsdatum wurde ersatzweise das Einkaufsdatum verwendet.'}
      {!usesFallbackDates && hasOlderMissingDates && ' Ältere Verkäufe ohne Verkaufsdatum können bei zeitlichen Auswertungen anhand des Einkaufsdatums zugeordnet werden.'}
    </p>
  </div>
}
