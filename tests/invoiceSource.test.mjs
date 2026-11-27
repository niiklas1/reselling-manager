import test from 'node:test'
import assert from 'node:assert/strict'
import { readInvoiceSource } from '../src/lib/invoiceSource.ts'

test('does not accept email files as an invoice source', async () => {
  const file = new File(['Subject: Order\n\nThanks for your purchase'], 'order.eml', { type: 'message/rfc822' })
  await assert.rejects(
    () => readInvoiceSource(file, () => undefined),
    /E-Mail-Dateien werden nicht importiert/
  )
})
