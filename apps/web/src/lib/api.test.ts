import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { NoticeError, notice } from '../i18n/notice'
import { access, api, authorizedFetch, streamRun, uploadLibraryFile } from './api'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

/** Serves /api/access with a numbered token and sends every other path to `answer`. */
function serve(answer: (path: string, token: string | null) => Response | Promise<Response>) {
  const calls: { path: string; token: string | null }[] = []
  let issued = 0
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input), token = new Headers(init?.headers).get('X-RMHTC-Token')
    if (path === '/api/access') return Response.json({ token: `token-${++issued}` })
    calls.push({ path, token })
    return answer(path, token)
  }) as typeof fetch
  return calls
}
const failure = async (action: () => Promise<unknown>) => {
  try { await action() } catch (error) { return error }
  assert.fail('expected a failure')
}
const noticeOf = (error: unknown) => { assert.ok(error instanceof NoticeError, String(error)); return error.notice }
const connection = notice('common', 'errors.connection'), requestFailed = notice('common', 'errors.requestFailed')

test('a 401 gets one new token and one repeat, for JSON calls and file uploads alike', async () => {
  const calls = serve((_path, token) => Number(token?.slice(6)) % 2 === 0 ? Response.json({ id: 'doc' }) : new Response('{}', { status: 401 }))
  await access(true)
  assert.deepEqual(await api('/ping'), { id: 'doc' })
  assert.deepEqual(calls.map((call) => call.token), ['token-1', 'token-2'])
  assert.equal((await authorizedFetch('/ping')).status, 200)
  assert.equal(calls.length, 3)
  await access(true)
  assert.deepEqual(await uploadLibraryFile(new File(['x'], 'a.txt')), { id: 'doc' })
  assert.deepEqual(calls.slice(3).map((call) => call.token), ['token-3', 'token-4'])
})

test('a reply that is not JSON never shows its parser message', async () => {
  serve(() => new Response('<html>Bad gateway</html>', { status: 502 }))
  assert.deepEqual(noticeOf(await failure(() => api('/ping'))), requestFailed)
  serve(() => new Response('<html>captive portal</html>', { status: 200 }))
  assert.deepEqual(noticeOf(await failure(() => api('/ping'))), connection)
  serve(() => new Response(null, { status: 503 }))
  const empty = await failure(() => api('/ping'))
  assert.deepEqual(noticeOf(empty), requestFailed)
  assert.equal((empty as { status: number }).status, 503)
})

test('a network failure becomes the connection notice for calls, uploads and streams', async () => {
  serve(() => { throw new TypeError('Failed to fetch') })
  assert.deepEqual(noticeOf(await failure(() => api('/ping'))), connection)
  assert.deepEqual(noticeOf(await failure(() => uploadLibraryFile(new File(['x'], 'a.txt')))), connection)
  assert.deepEqual(noticeOf(await failure(() => streamRun('/runs/1', 0, new AbortController().signal, () => {}))), connection)
})

test('a failed token request is a connection notice, and an abort stays an abort', async () => {
  await access(true).catch(() => {})
  globalThis.fetch = (async () => { throw new TypeError('Failed to fetch') }) as typeof fetch
  assert.deepEqual(noticeOf(await failure(() => api('/ping'))), connection)
  serve(() => { throw new DOMException('aborted', 'AbortError') })
  const controller = new AbortController()
  controller.abort()
  const aborted = await failure(() => authorizedFetch('/ping', { signal: controller.signal }))
  assert.ok(aborted instanceof DOMException && aborted.name === 'AbortError')
})

test('a business error keeps its code', async () => {
  serve(() => Response.json({ code: 'LOCAL_DATA_UNAVAILABLE' }, { status: 503 }))
  assert.deepEqual(noticeOf(await failure(() => api('/ping'))), { code: 'LOCAL_DATA_UNAVAILABLE', params: undefined })
})

test('a stream reports that it is open only once the service has accepted it', async () => {
  let opened = 0
  serve(() => new Response(new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode(': keep-alive\n\n')); stream.close() } })))
  await streamRun('/runs/1', 0, new AbortController().signal, () => {}, () => { opened++ })
  assert.equal(opened, 1)
  serve(() => new Response('{}', { status: 503 }))
  await failure(() => streamRun('/runs/1', 0, new AbortController().signal, () => {}, () => { opened++ }))
  assert.equal(opened, 1)
})
