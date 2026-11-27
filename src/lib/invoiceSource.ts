import { readInvoiceFile, type InvoiceExtraction } from './invoiceScanner.ts'

type Progress = (value: number, stage: string) => void

/**
 * Physical receipt source adapter.
 * Scanning is local in the browser; mail files are deliberately not accepted.
 */
export async function readInvoiceSource(file: File, onProgress: Progress): Promise<InvoiceExtraction> {
  const name = file.name.toLowerCase()
  if (name.endsWith('.eml') || file.type === 'message/rfc822') {
    throw new Error('E-Mail-Dateien werden nicht importiert. Bitte lade den Kassenbon oder die Rechnung als PDF oder Bild hoch.')
  }
  return readInvoiceFile(file, onProgress)
}
