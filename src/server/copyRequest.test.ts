import { describe, expect, it } from 'vitest'
import { copyRequest } from './copyRequest'

describe('copyRequest', () => {
  it('keeps the body of a request another server runtime supplied', async () => {
    // srvx hands handlers a Request-shaped wrapper that `new Request(request)` cannot read.
    const request = {
      body: new Response('{"proof":true}').body,
      headers: new Headers(),
      method: 'POST',
      signal: new AbortController().signal,
      url: 'https://stl.quest.test/api/auth/native-auth-token/exchange',
    } as Request

    const copied = copyRequest(request, request.url, new Headers({ origin: 'https://stl.quest.test' }))

    expect(copied).toBeInstanceOf(Request)
    expect(copied.headers.get('origin')).toBe('https://stl.quest.test')
    expect(await copied.text()).toBe('{"proof":true}')
  })
})
