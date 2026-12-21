import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

type Dimension = 'length' | 'mass' | 'volume' | 'temperature' | 'speed' | 'data'

/** Linear units: factor to the dimension's base unit (m, kg, L, m/s, byte). */
const LINEAR_UNITS: Record<
  string,
  { dimension: Exclude<Dimension, 'temperature'>; factor: number }
> = {
  mm: { dimension: 'length', factor: 0.001 },
  cm: { dimension: 'length', factor: 0.01 },
  m: { dimension: 'length', factor: 1 },
  km: { dimension: 'length', factor: 1000 },
  in: { dimension: 'length', factor: 0.0254 },
  ft: { dimension: 'length', factor: 0.3048 },
  yd: { dimension: 'length', factor: 0.9144 },
  mi: { dimension: 'length', factor: 1609.344 },
  mg: { dimension: 'mass', factor: 0.000001 },
  g: { dimension: 'mass', factor: 0.001 },
  kg: { dimension: 'mass', factor: 1 },
  t: { dimension: 'mass', factor: 1000 },
  oz: { dimension: 'mass', factor: 0.028349523125 },
  lb: { dimension: 'mass', factor: 0.45359237 },
  ml: { dimension: 'volume', factor: 0.001 },
  l: { dimension: 'volume', factor: 1 },
  m3: { dimension: 'volume', factor: 1000 },
  'fl-oz': { dimension: 'volume', factor: 0.0295735295625 },
  cup: { dimension: 'volume', factor: 0.2365882365 },
  gal: { dimension: 'volume', factor: 3.785411784 },
  'm/s': { dimension: 'speed', factor: 1 },
  'km/h': { dimension: 'speed', factor: 1 / 3.6 },
  mph: { dimension: 'speed', factor: 0.44704 },
  kn: { dimension: 'speed', factor: 1852 / 3600 },
  b: { dimension: 'data', factor: 1 },
  kb: { dimension: 'data', factor: 1000 },
  mb: { dimension: 'data', factor: 1e6 },
  gb: { dimension: 'data', factor: 1e9 },
  tb: { dimension: 'data', factor: 1e12 },
  kib: { dimension: 'data', factor: 1024 },
  mib: { dimension: 'data', factor: 1024 ** 2 },
  gib: { dimension: 'data', factor: 1024 ** 3 },
  tib: { dimension: 'data', factor: 1024 ** 4 },
}

const TEMPERATURE_UNITS = ['c', 'f', 'k'] as const
type TemperatureUnit = (typeof TEMPERATURE_UNITS)[number]

export const SUPPORTED_UNITS = [...Object.keys(LINEAR_UNITS), ...TEMPERATURE_UNITS]

export class UnitConversionError extends Error {
  override name = 'UnitConversionError'
}

function isTemperature(unit: string): unit is TemperatureUnit {
  return (TEMPERATURE_UNITS as readonly string[]).includes(unit)
}

function toKelvin(value: number, unit: TemperatureUnit): number {
  if (unit === 'c') return value + 273.15
  if (unit === 'f') return ((value - 32) * 5) / 9 + 273.15
  return value
}

function fromKelvin(value: number, unit: TemperatureUnit): number {
  if (unit === 'c') return value - 273.15
  if (unit === 'f') return ((value - 273.15) * 9) / 5 + 32
  return value
}

/** Round to 10 significant digits to hide binary floating point noise (0.30000000000000004). */
function tidy(value: number): number {
  return Number.parseFloat(value.toPrecision(10))
}

export function convert(
  value: number,
  from: string,
  to: string,
): { value: number; dimension: Dimension } {
  const source = from.trim().toLowerCase()
  const target = to.trim().toLowerCase()
  if (!Number.isFinite(value)) throw new UnitConversionError('value must be a finite number')

  if (isTemperature(source) || isTemperature(target)) {
    if (!isTemperature(source) || !isTemperature(target)) {
      throw new UnitConversionError(`Cannot convert ${from} to ${to}: different dimensions`)
    }
    const kelvin = toKelvin(value, source)
    if (kelvin < 0) throw new UnitConversionError('Temperature is below absolute zero')
    return { value: tidy(fromKelvin(kelvin, target)), dimension: 'temperature' }
  }

  const a = LINEAR_UNITS[source]
  const b = LINEAR_UNITS[target]
  if (!a) throw new UnitConversionError(`Unknown unit: ${from}`)
  if (!b) throw new UnitConversionError(`Unknown unit: ${to}`)
  if (a.dimension !== b.dimension) {
    throw new UnitConversionError(
      `Cannot convert ${from} (${a.dimension}) to ${to} (${b.dimension})`,
    )
  }
  return { value: tidy((value * a.factor) / b.factor), dimension: a.dimension }
}

export function registerUnitTools(server: McpServer): void {
  server.registerTool(
    'convert_units',
    {
      title: 'Convert units',
      description: `Convert a value between units of length, mass, volume, temperature, speed or data size. Supported units: ${SUPPORTED_UNITS.join(', ')}.`,
      inputSchema: z.object({
        value: z.number().describe('The value to convert'),
        from: z.string().min(1).max(10).describe('Source unit, e.g. "km" or "f"'),
        to: z.string().min(1).max(10).describe('Target unit, e.g. "mi" or "c"'),
      }),
      outputSchema: z.object({
        value: z.number(),
        unit: z.string(),
        dimension: z.string(),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ value, from, to }) => {
      try {
        const result = convert(value, from, to)
        const output = { value: result.value, unit: to, dimension: result.dimension }
        return {
          content: [{ type: 'text', text: `${value} ${from} = ${result.value} ${to}` }],
          structuredContent: output,
        }
      } catch (error) {
        if (error instanceof UnitConversionError) {
          return { isError: true, content: [{ type: 'text', text: error.message }] }
        }
        throw error
      }
    },
  )
}
