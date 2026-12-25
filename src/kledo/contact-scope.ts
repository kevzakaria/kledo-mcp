import type { JsonValue } from '../domain/json.js'
import type { KledoQueryInput } from '../tools/schemas.js'

// PT or CV with an optional dot, or P.T. and C.V. with both dots. Whitespace must follow.
// Attached forms such as PT.Name or PTPN can be part of a real name and stay as typed.
const legalPrefix = /^(?:PT\.?|CV\.?|P\.\s*T\.|C\.\s*V\.)\s+/i
const minimumNameCharacters = 3

/** The contact search text sent to Kledo, without one leading legal prefix. */
export function contactSearchText({
  search,
  normalizeSupplierName,
}: KledoQueryInput): string | undefined {
  if (!search || normalizeSupplierName === false) return search
  const name = search.replace(legalPrefix, '')
  // A very short remainder would match unrelated contacts, so keep the typed text.
  return (name.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < minimumNameCharacters ? search : name
}

/**
 * Warnings that help a client pick supplier contactIds from one contact page.
 * Rows stay as Kledo sent them. Warnings carry IDs only, never names.
 */
export function contactQueryWarnings(
  input: KledoQueryInput,
  contacts: ReadonlyArray<Record<string, JsonValue>>,
): string[] {
  const seen = new Map<string, string>()
  const repeated = new Set<string>()
  const conflicting = new Set<string>()
  for (const contact of contacts) {
    const id = String(contact.id)
    const typeIds = Array.isArray(contact.typeIds) ? [...contact.typeIds].sort() : []
    const details = JSON.stringify({ ...contact, typeIds })
    const previous = seen.get(id)
    if (previous === undefined) seen.set(id, details)
    else if (previous === details) repeated.add(id)
    else conflicting.add(id)
  }

  const warnings: string[] = []
  if (repeated.size)
    warnings.push(`Repeated contact IDs on this page. Count each once. ${[...repeated].join(', ')}`)
  if (conflicting.size)
    warnings.push(
      `Contact IDs with conflicting details on this page. Check them with the user. ${[...conflicting].join(', ')}`,
    )
  if (contactSearchText(input) !== input.search)
    warnings.push(
      'This search left out the leading PT or CV, so matches can include other companies and roles. Have the user confirm the supplier contact IDs. Set normalizeSupplierName to false to search the text as typed.',
    )
  const customersOnly = contacts.length > 0 && contacts.every(({ isVendor }) => isVendor === false)
  if (!input.search || customersOnly) return warnings

  const filters = input.filters ?? []
  warnings.push(
    [
      'Matches cover this search text only. Before a supplier report, read every page, try other spellings and have the user confirm the exact contact IDs.',
      ...(filters.some(({ field, value }) => field === 'archived' && value === true)
        ? []
        : ['Archived contacts may be missing. Add the archived eq true filter to include them.']),
      ...(filters.some(({ field }) => field === 'typeId')
        ? ['Contacts with several types may be missing. Remove the typeId filter and read isVendor.']
        : []),
    ].join(' '),
  )
  return warnings
}
