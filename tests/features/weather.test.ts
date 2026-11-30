import { assertEquals } from '@std/assert'
import '../init.ts'

import type { LastWeather } from '../../src/types/local.ts'
import type { SimpleWeather } from '../../src/types/shared.ts'
import type { Weather } from '../../src/types/sync.ts'

const weatherMarkup = `
    <main id="interface">
        <a id="weather" class="wait init" rel="noreferrer">
            <p id="description" data-hide="weatherdesc">
                <span id="current"><span id="current-desc"></span><span id="current-temp"><span
                            id="current-a"
                        ></span><span class="temp" id="current-temp-a"><span class="temp-value"></span><span
                                class="temp-unit"
                            ></span></span><span id="current-b"></span><span
                            class="temp"
                            id="current-temp-b"
                        ><span class="temp-value"></span><span
                                class="temp-unit"
                            ></span></span></span></span><span id="forecast"><span id="forecast-a"></span><span
                        class="temp"
                    ><span class="temp-value"></span><span class="temp-unit"></span></span><span
                        id="forecast-b"
                    ></span></span><span id="dotContainer"></span>
            </p>

            <div id="tempContainer" data-hide="weathericon">
                <svg class="weather-icon" aria-hidden="true">
                    <use href="src/assets/interface/weather-sprites.svg#weather-day-overcastclouds"></use>
                </svg>
                <span class="temp"><span class="temp-value"></span><span class="temp-unit"></span></span>
            </div>
        </a>
    </main>
    <dialog id="contextmenu"></dialog>
    <button id="b_interface-quotes-refresh"></button>
`

document.body.innerHTML = weatherMarkup

const { requestNewWeather, weatherCacheControl } = await import('../../src/scripts/features/weather/request.ts')
const { SYNC_DEFAULT } = await import('../../src/scripts/defaults.ts')
const { storage } = await import('../../src/scripts/storage.ts')

const ONE_HOUR = 3600000

const validWeatherPayload: SimpleWeather = {
    meta: {
        url: 'https://www.accuweather.com/en/fr/paris/623/weather-forecast/623',
        lang: 'en',
        provider: 'accuweather',
    },
    geo: {
        lat: 48.8566,
        lon: 2.3522,
        city: 'Paris',
        country: 'FR',
    },
    now: {
        icon: 'clearsky',
        temp: 21,
        feels: 20,
        description: 'clear sky',
    },
    sun: {
        rise: [7, 30],
        set: [18, 45],
    },
    daily: [
        { time: '2026-11-30', high: 23, low: 12 },
        { time: '2026-12-01', high: 24, low: 13 },
    ],
}

const failureCases: { label: string; respond: () => Promise<Response> }[] = [
    {
        label: '200 with empty body',
        respond: () => Promise.resolve(new Response('', { status: 200, headers: { 'content-length': '0' } })),
    },
    {
        label: '503 error response',
        respond: () => Promise.resolve(Response.json({ error: 'Service unavailable' }, { status: 503 })),
    },
    {
        label: 'network rejection',
        respond: () => Promise.reject(new TypeError('Failed to fetch')),
    },
    {
        label: '200 with malformed JSON missing now',
        respond: () => Promise.resolve(Response.json({ meta: { url: 'https://example.com' } })),
    },
]

testWeather('Initial weather startup without cache resolves cleanly when fetch fails', async (weather, requests) => {
    setMockFetch(requests, failureCases[0].respond)

    await weatherCacheControl(weather)

    assertEquals(requests.length, 1)
    assertEquals((await storage.local.get('lastWeather')).lastWeather, undefined)
    assertEquals(document.getElementById('weather')?.classList.contains('wait'), true)
    assertEquals(document.getElementById('current-desc')?.innerText, '')
})

for (const [index, failure] of failureCases.entries()) {
    testWeather(
        `Stale cached weather renders when weather request fails (${failure.label})`,
        async (weather, requests) => {
            const staleWeather = createCachedWeather(Date.now() - ONE_HOUR - 60000)
            storage.local.set({ lastWeather: staleWeather })
            setMockFetch(requests, failure.respond)

            await weatherCacheControl(weather, staleWeather)

            assertEquals(requests.length, 1)
            assertEquals((await storage.local.get('lastWeather')).lastWeather, staleWeather)
            assertEquals(document.getElementById('current-desc')?.innerText, 'Partly cloudy. ')
            assertEquals(document.querySelector('#current-temp-a .temp-value')?.textContent, '12°')
            assertEquals(document.querySelector('#tempContainer .temp-value')?.textContent, '12°')

            if (index === 0) {
                assertEquals(document.getElementById('weather')?.classList.contains('wait'), false)
            }
        },
    )
}

testWeather('Stale cached weather updates storage and DOM on valid 200 response', async (weather, requests) => {
    const staleWeather = createCachedWeather(Date.now() - ONE_HOUR - 60000)
    storage.local.set({ lastWeather: staleWeather })
    setMockFetch(requests, () => Promise.resolve(Response.json(validWeatherPayload)))

    await weatherCacheControl(weather, staleWeather)

    const stored = (await storage.local.get('lastWeather')).lastWeather

    assertEquals(requests.length, 1)
    assertEquals(stored?.temp, 21)
    assertEquals(stored?.description, 'clear sky')
    assertEquals(document.getElementById('current-desc')?.innerText, 'Clear sky. ')
    assertEquals(document.querySelector('#current-temp-a .temp-value')?.textContent, '21°')
    assertEquals(document.querySelector('#tempContainer .temp-value')?.textContent, '21°')
})

testWeather('Fresh cached weather renders without calling fetch', async (weather, requests) => {
    const freshWeather = createCachedWeather(Date.now() - 60000)
    storage.local.set({ lastWeather: freshWeather })
    setMockFetch(requests, () => Promise.resolve(Response.json(validWeatherPayload)))

    await weatherCacheControl(weather, freshWeather)

    assertEquals(requests, [])
    assertEquals(document.getElementById('current-desc')?.innerText, 'Partly cloudy. ')
    assertEquals(document.querySelector('#current-temp-a .temp-value')?.textContent, '12°')
})

testWeather('Partial responses missing meta or daily entries do not throw', async (weather, requests) => {
    const staleWeather = createCachedWeather(Date.now() - ONE_HOUR - 60000)

    setMockFetch(
        requests,
        () =>
            Promise.resolve(
                Response.json({
                    now: validWeatherPayload.now,
                    daily: [],
                }),
            ),
    )

    const emptyDailyResult = await requestNewWeather(weather, staleWeather)

    assertEquals(emptyDailyResult?.temp, 21)
    assertEquals(emptyDailyResult?.link, '')
    assertEquals(emptyDailyResult?.forecasted_high, staleWeather.forecasted_high)

    setMockFetch(
        requests,
        () =>
            Promise.resolve(
                Response.json({
                    now: validWeatherPayload.now,
                    daily: [validWeatherPayload.daily[0]],
                }),
            ),
    )

    const singleDailyResult = await requestNewWeather(weather, staleWeather)

    assertEquals(singleDailyResult?.temp, 21)
    assertEquals(singleDailyResult?.link, '')
})

for (const failure of failureCases) {
    testWeather(`requestNewWeather returns undefined on ${failure.label}`, async (weather, requests) => {
        setMockFetch(requests, failure.respond)

        const result = await requestNewWeather(weather)

        assertEquals(requests.length, 1)
        assertEquals(result, undefined)
    })
}

function createCachedWeather(timestamp: number): LastWeather {
    return {
        timestamp,
        forecasted_timestamp: timestamp,
        forecasted_high: 15,
        feels_like: 11,
        temp: 12,
        sunrise: 0,
        sunset: 0,
        icon_id: 'fewclouds',
        description: 'partly cloudy',
        link: 'https://www.accuweather.com/',
    }
}

function setMockFetch(requests: string[], respond: () => Promise<Response>): void {
    globalThis.fetch = (input) => {
        requests.push(input instanceof Request ? input.url : input.toString())
        return respond()
    }
}

function testWeather(name: string, run: (weather: Weather, requests: string[]) => Promise<void>): void {
    Deno.test({
        name,
        sanitizeOps: false,
        sanitizeResources: false,
        fn: async () => {
            const sync = structuredClone(SYNC_DEFAULT)
            const requests: string[] = []
            const originalFetch = globalThis.fetch

            sync.weather.geolocation = 'off'
            sync.weather.city = 'Paris'

            localStorage.clear()
            storage.type.init()
            await storage.sync.set(sync)

            document.body.innerHTML = weatherMarkup

            try {
                await run(sync.weather, requests)
            } finally {
                globalThis.fetch = originalFetch
            }
        },
    })
}
