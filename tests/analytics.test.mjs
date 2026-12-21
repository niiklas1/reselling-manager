import test from 'node:test'
import assert from 'node:assert/strict'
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
} from '../src/lib/analytics.ts'

const row = (overrides = {}) => ({
  id: 'one',
  name: 'Konsole',
  category: 'Elektronik',
  platform: 'eBay',
  purchasePrice: 200,
  salePrice: 280,
  shipping: 8,
  fees: 12,
  purchaseDate: '2026-03-01',
  saleDate: '2026-03-10',
  status: 'Verkauft',
  ...overrides,
})

test('analytics period uses inclusive date windows and an equally long prior period', () => {
  const period = getAnalyticsPeriod('7d', new Date(2026, 2, 10, 15))
  assert.deepEqual(
    [period.from, period.to, period.previousFrom, period.previousTo, period.days],
    ['2026-03-04', '2026-03-10', '2026-02-25', '2026-03-03', 7],
  )
})

test('all-time period starts at the first dated sale and does not invent a comparison', () => {
  const period = getAnalyticsPeriod('all', new Date(2026, 2, 10), [
    row({ saleDate: '2025-11-02' }),
    row({ id: 'two', saleDate: '2026-02-01' }),
  ])
  assert.equal(period.from, '2025-11-02')
  assert.equal(period.to, '2026-03-10')
  assert.equal(period.previousFrom, null)
  assert.equal(period.previousTo, null)
})

test('sales filtering applies status, date, platform and category consistently', () => {
  const sales = [
    row(),
    row({ id: 'two', platform: 'Kleinanzeigen', category: 'Haushalt' }),
    row({ id: 'three', status: 'Auf Lager' }),
    row({ id: 'four', saleDate: '2026-02-28' }),
  ]
  const result = filterSalesByPeriod(sales, '2026-03-01', '2026-03-31', 'eBay', 'Elektronik')
  assert.deepEqual(result.map(item => item.id), ['one'])
})

test('profit includes purchase cost, shipping and fees, and average uses sold records', () => {
  const summary = summarizeSales([
    row(),
    row({ id: 'two', salePrice: 100, purchasePrice: 90, shipping: 0, fees: 5 }),
  ])
  assert.equal(summary.count, 2)
  assert.equal(summary.revenue, 380)
  assert.equal(summary.purchaseCost, 290)
  assert.equal(summary.shipping, 8)
  assert.equal(summary.fees, 17)
  assert.equal(summary.profit, 65)
  assert.equal(summary.averageProfit, 32.5)
  assert.equal(summary.margin, 65 / 380 * 100)
})

test('missing sale date falls back to purchase date and is detectable for transparency', () => {
  const legacy = row({ saleDate: '' })
  assert.deepEqual(getAnalyticsSaleDate(legacy), { date: '2026-03-01', usedPurchaseDate: true })
  assert.equal(hasMissingSaleDates([legacy]), true)
  assert.equal(hasMissingSaleDates([row()]), false)
})

test('trend fills empty dates and groups daily revenue and profit', () => {
  const trend = buildSalesTrend([
    row({ saleDate: '2026-03-10' }),
    row({ id: 'two', saleDate: '2026-03-12', salePrice: 100, purchasePrice: 70, shipping: 5, fees: 5 }),
  ], '2026-03-10', '2026-03-12', 'day')
  assert.equal(trend.length, 3)
  assert.deepEqual(trend.map(point => point.count), [1, 0, 1])
  assert.deepEqual(trend.map(point => point.revenue), [280, 0, 100])
  assert.deepEqual(trend.map(point => point.profit), [60, 0, 20])
})

test('trend groups rows by Monday week buckets and calendar months', () => {
  const sales = [
    row({ saleDate: '2026-03-02' }),
    row({ id: 'two', saleDate: '2026-03-08' }),
    row({ id: 'three', saleDate: '2026-04-02' }),
  ]
  const weekly = buildSalesTrend(sales, '2026-03-02', '2026-03-10', 'week')
  assert.equal(weekly.length, 2)
  assert.equal(weekly[0].count, 2)
  const monthly = buildSalesTrend(sales, '2026-03-01', '2026-04-30', 'month')
  assert.equal(monthly.length, 2)
  assert.deepEqual(monthly.map(point => point.count), [2, 1])
})

test('platform and product breakdowns are sorted by profit', () => {
  const sales = [
    row(),
    row({ id: 'two', platform: 'Kleinanzeigen', salePrice: 150, purchasePrice: 140, fees: 0, shipping: 0 }),
    row({ id: 'three', name: 'Tablet', salePrice: 400, purchasePrice: 250, fees: 10, shipping: 10 }),
  ]
  assert.deepEqual(groupSalesBy(sales, 'platform').map(item => item.label), ['eBay', 'Kleinanzeigen'])
  assert.deepEqual(groupSalesByProduct(sales).map(item => item.label), ['Tablet', 'Konsole'])
})

test('comparison handles zero baselines without displaying fabricated percentages', () => {
  assert.equal(compareMetric(120, 100), 20)
  assert.equal(compareMetric(0, 100), -100)
  assert.equal(compareMetric(50, 0), null)
})

test('interval selection prevents unreadable daily timelines for long periods', () => {
  assert.equal(chooseAnalyticsInterval('7d', 7), 'day')
  assert.equal(chooseAnalyticsInterval('30d', 30), 'day')
  assert.equal(chooseAnalyticsInterval('90d', 90), 'week')
  assert.equal(chooseAnalyticsInterval('ytd', 100), 'month')
})
