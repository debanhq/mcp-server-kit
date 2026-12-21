import { describe, expect, it } from 'vitest'
import { fetchCurrentWeather, UpstreamError } from '../../src/mcp/tools/weather.ts'

function fakeApi(
  calls: Request[],
  geocodingResults: unknown[] = [{ name: 'Oslo', latitude: 59.9, longitude: 10.7 }],
) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    calls.push(request)
    if (new URL(request.url).pathname === '/v1/search')
      return Response.json({ results: geocodingResults })
    return Response.json({
      current: {
        time: 't',
        temperature_2m: -2,
        relative_humidity_2m: 90,
        wind_speed_10m: 5,
        weather_code: 71,
      },
    })
  }
}

const deps = (calls: Request[], results?: unknown[]) => ({
  fetch: fakeApi(calls, results),
  weatherApiUrl: 'https://weather.test',
  geocodingApiUrl: 'https://geo.test',
})

describe('fetchCurrentWeather', () => {
  it('geocodes a city name and reads current conditions', async () => {
    const calls: Request[] = []
    const weather = await fetchCurrentWeather(
      deps(calls),
      { location: 'Oslo' },
      new AbortController().signal,
    )
    expect(weather).toMatchObject({ location: 'Oslo', temperatureC: -2, conditions: 'slight snow' })
    expect(calls.map((c) => new URL(c.url).host)).toEqual(['geo.test', 'weather.test'])
  })

  it('never forwards credentials upstream', async () => {
    const calls: Request[] = []
    await fetchCurrentWeather(
      deps(calls),
      { latitude: 1, longitude: 2 },
      new AbortController().signal,
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]?.headers.get('authorization')).toBeNull()
    expect(calls[0]?.headers.get('cookie')).toBeNull()
  })

  it('reports unknown locations and missing input', async () => {
    const signal = new AbortController().signal
    await expect(
      fetchCurrentWeather(deps([], []), { location: 'Nowhere' }, signal),
    ).rejects.toThrow(UpstreamError)
    await expect(fetchCurrentWeather(deps([]), {}, signal)).rejects.toThrow(/Provide either/)
  })

  it('stops when the MCP request is cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.throwIfAborted()
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })
    await expect(
      fetchCurrentWeather(
        { fetch: slowFetch, weatherApiUrl: 'https://w.test', geocodingApiUrl: 'https://g.test' },
        { latitude: 0, longitude: 0 },
        controller.signal,
      ),
    ).rejects.toThrow()
  })
})
