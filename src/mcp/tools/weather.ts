import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { requireScopes, SCOPES } from '../../auth/scopes.ts'

export interface WeatherDeps {
  /** `fetch` used for upstream calls; injectable for tests. */
  fetch: typeof fetch
  weatherApiUrl: string
  geocodingApiUrl: string
}

const WEATHER_CODES: Record<number, string> = {
  0: 'clear sky',
  1: 'mainly clear',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'fog',
  48: 'depositing rime fog',
  51: 'light drizzle',
  53: 'moderate drizzle',
  55: 'dense drizzle',
  61: 'slight rain',
  63: 'moderate rain',
  65: 'heavy rain',
  71: 'slight snow',
  73: 'moderate snow',
  75: 'heavy snow',
  80: 'rain showers',
  81: 'heavy rain showers',
  82: 'violent rain showers',
  95: 'thunderstorm',
  96: 'thunderstorm with hail',
  99: 'thunderstorm with heavy hail',
}

const geocodingSchema = z.object({
  results: z
    .array(
      z.object({
        name: z.string(),
        latitude: z.number(),
        longitude: z.number(),
        country: z.string().optional(),
        timezone: z.string().optional(),
      }),
    )
    .optional(),
})

const forecastSchema = z.object({
  timezone: z.string().optional(),
  current: z.object({
    time: z.string(),
    temperature_2m: z.number(),
    relative_humidity_2m: z.number(),
    wind_speed_10m: z.number(),
    weather_code: z.number(),
  }),
})

export class UpstreamError extends Error {
  override name = 'UpstreamError'
}

export interface CurrentWeather {
  location: string
  latitude: number
  longitude: number
  time: string
  temperatureC: number
  humidityPercent: number
  windSpeedKmh: number
  conditions: string
}

const UPSTREAM_TIMEOUT_MS = 8000

/**
 * Calls the upstream weather API. Note what is *not* sent: the MCP client's access token. The
 * MCP spec forbids token passthrough — if an upstream API needs credentials, use a separate
 * credential issued for that API (an API key in a secret, or a token from its own AS).
 */
async function getJson(deps: WeatherDeps, url: URL, signal: AbortSignal): Promise<unknown> {
  const response = await deps.fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'mcp-server-kit' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
  })
  if (!response.ok) throw new UpstreamError(`Weather service answered HTTP ${response.status}`)
  return response.json()
}

export async function fetchCurrentWeather(
  deps: WeatherDeps,
  query: {
    location?: string | undefined
    latitude?: number | undefined
    longitude?: number | undefined
  },
  signal: AbortSignal,
): Promise<CurrentWeather> {
  let place: { name: string; latitude: number; longitude: number }
  if (query.latitude !== undefined && query.longitude !== undefined) {
    place = {
      name: `${query.latitude.toFixed(3)}, ${query.longitude.toFixed(3)}`,
      latitude: query.latitude,
      longitude: query.longitude,
    }
  } else if (query.location) {
    const url = new URL('/v1/search', deps.geocodingApiUrl)
    url.search = new URLSearchParams({
      name: query.location,
      count: '1',
      format: 'json',
    }).toString()
    const { results } = geocodingSchema.parse(await getJson(deps, url, signal))
    const match = results?.[0]
    if (!match) throw new UpstreamError(`Unknown location: ${query.location}`)
    place = {
      name: match.country ? `${match.name}, ${match.country}` : match.name,
      latitude: match.latitude,
      longitude: match.longitude,
    }
  } else {
    throw new UpstreamError('Provide either location or latitude and longitude')
  }

  const url = new URL('/v1/forecast', deps.weatherApiUrl)
  url.search = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: 'temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code',
    timezone: 'auto',
  }).toString()
  const { current } = forecastSchema.parse(await getJson(deps, url, signal))

  return {
    location: place.name,
    latitude: place.latitude,
    longitude: place.longitude,
    time: current.time,
    temperatureC: current.temperature_2m,
    humidityPercent: current.relative_humidity_2m,
    windSpeedKmh: current.wind_speed_10m,
    conditions: WEATHER_CODES[current.weather_code] ?? `code ${current.weather_code}`,
  }
}

export function registerWeatherTools(server: McpServer, deps: WeatherDeps): void {
  server.registerTool(
    'get_weather',
    {
      title: 'Current weather',
      description:
        'Current temperature, humidity, wind and conditions for a city name or a latitude/longitude pair.',
      inputSchema: z.object({
        location: z.string().min(1).max(100).optional().describe('City name, e.g. "Berlin"'),
        latitude: z.number().min(-90).max(90).optional(),
        longitude: z.number().min(-180).max(180).optional(),
      }),
      outputSchema: z.object({
        location: z.string(),
        latitude: z.number(),
        longitude: z.number(),
        time: z.string(),
        temperatureC: z.number(),
        humidityPercent: z.number(),
        windSpeedKmh: z.number(),
        conditions: z.string(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
      scopeChallenge: requireScopes(SCOPES.weatherRead),
    },
    async (args, ctx) => {
      try {
        const weather = await fetchCurrentWeather(deps, args, ctx.mcpReq.signal)
        return {
          content: [
            {
              type: 'text',
              text: `${weather.location}: ${weather.temperatureC}°C, ${weather.conditions}, humidity ${weather.humidityPercent}%, wind ${weather.windSpeedKmh} km/h (${weather.time})`,
            },
          ],
          structuredContent: { ...weather },
        }
      } catch (error) {
        if (error instanceof UpstreamError || error instanceof z.ZodError) {
          const message =
            error instanceof z.ZodError ? 'Unexpected weather service response' : error.message
          return { isError: true, content: [{ type: 'text', text: message }] }
        }
        throw error
      }
    },
  )
}
