import { describe, expect, it } from 'vitest'
import { convert, UnitConversionError } from '../../src/mcp/tools/units.ts'

describe('convert', () => {
  it.each([
    [1, 'km', 'm', 1000],
    [1, 'mi', 'km', 1.609344],
    [12, 'in', 'ft', 1],
    [1, 'lb', 'kg', 0.45359237],
    [1, 'gal', 'l', 3.785411784],
    [100, 'km/h', 'm/s', 27.77777778],
    [1, 'gib', 'mib', 1024],
    [1, 'gb', 'mb', 1000],
    [0.1 + 0.2, 'm', 'm', 0.3],
  ])('%d %s -> %s', (value, from, to, expected) => {
    expect(convert(value, from, to).value).toBe(expected)
  })

  it('converts temperatures', () => {
    expect(convert(100, 'c', 'f')).toEqual({ value: 212, dimension: 'temperature' })
    expect(convert(32, 'F', 'C').value).toBe(0)
    expect(convert(0, 'k', 'c').value).toBe(-273.15)
  })

  it('is case and whitespace insensitive', () => {
    expect(convert(1, ' KM ', 'M').value).toBe(1000)
  })

  it('rejects unknown units, mixed dimensions and impossible values', () => {
    expect(() => convert(1, 'parsec', 'm')).toThrow(UnitConversionError)
    expect(() => convert(1, 'kg', 'm')).toThrow(/different|Cannot convert/)
    expect(() => convert(1, 'c', 'kg')).toThrow(UnitConversionError)
    expect(() => convert(-500, 'c', 'k')).toThrow(/absolute zero/)
    expect(() => convert(Number.NaN, 'm', 'km')).toThrow(/finite/)
  })
})
