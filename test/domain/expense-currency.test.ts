import { describe, expect, it } from 'vitest'

import { loadKledoProcessConfig } from '../../src/config.js'
import { normalizeEntityItem, normalizeTransactionExtras } from '../../src/kledo/entities.js'

const options = { expenseBaseCurrency: 'SGD' }
const doc = { id: 1, currency_id: '0', currency_rate: '1.0000', amount_after_tax: '42.125', due: 0 }

describe('tenant-scoped expense currency', () => {
  it('validates the opt-in code at startup', () => {
    const config = (value: string) =>
      loadKledoProcessConfig({
        KLEDO_API_BASE_URL: 'https://example.invalid/',
        KLEDO_API_TOKEN: 'fixture',
        KLEDO_EXPENSE_BASE_CURRENCY: value,
      })
    expect(config(' sgd ').expenseBaseCurrency).toBe('SGD')
    expect(config('').expenseBaseCurrency).toBeUndefined()
    expect(() => config('ZZZ')).toThrow(/ISO/)
  })

  it('requires an opt-in and does not change other document types', () => {
    expect(normalizeEntityItem('expense', doc).total).toEqual({ amount: '42.125', currency: null })
    expect(normalizeEntityItem('purchase_invoice', doc, options).total).toMatchObject({
      currency: null,
    })
  })

  it.each([
    [{ currency_source_id: '0' }, 'SGD'],
    [{ currency_code: 'usd' }, 'USD'],
    [{ currency_id: 3, currency: { id: 3, code: 'EUR' } }, 'EUR'],
    [{ currency_id: 3 }, null],
    [{ currency_id: null }, null],
    [{ currency_rate: null }, null],
    [{ currency_rate: '1.1' }, null],
    [{ currency_source_id: 2 }, null],
    [{ currency: { id: 3, code: 'EUR' } }, null],
    [{ currency_code: 'USD', currency: { code: 'EUR' } }, null],
    [{ currency_code: '?' }, null],
    [{ currency_code: 'ZZZ' }, null],
  ] as const)('uses only supported evidence for %j', (fields, currency) => {
    const result = normalizeEntityItem('expense', { ...doc, ...fields }, options)
    expect(result.total).toMatchObject({ amount: '42.125', currency })
    expect(result.remaining).toMatchObject({ amount: '0', currency })
  })

  it('keeps foreign or converted lines separate', () => {
    const line = { qty: 1, price: '12' }
    const items = [line, { ...line, currency_id: 4 }, { ...line, currency_id: 0, currency_rate: 2 }]
    const { lineItems } = normalizeTransactionExtras({ ...doc, items }, undefined, options)
    expect(lineItems.map((item) => item.unitPrice)).toEqual([
      { amount: '12', currency: 'SGD' },
      { amount: '12', currency: null, currencyId: '4' },
      { amount: '12', currency: null },
    ])
  })
})
