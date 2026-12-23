import { KledoError } from './errors.js'

interface PaginatedEnvelopeData {
  current_page: number
  last_page: number
  per_page: number
  total: number
  data: readonly unknown[]
}

export function assertConsistentPagination(page: PaginatedEnvelopeData): void {
  const expectedLastPage = Math.max(1, Math.ceil(page.total / page.per_page))
  const pageOffset = (page.current_page - 1) * page.per_page
  const coveredRecords = pageOffset + page.data.length
  const inconsistent =
    page.last_page !== expectedLastPage ||
    page.current_page > page.last_page ||
    page.data.length > page.per_page ||
    coveredRecords > page.total ||
    (page.current_page < page.last_page && page.data.length !== page.per_page) ||
    (page.current_page === page.last_page && coveredRecords !== page.total)

  if (inconsistent) {
    throw new KledoError('SCHEMA_MISMATCH', 'Kledo returned inconsistent pagination data')
  }
}
