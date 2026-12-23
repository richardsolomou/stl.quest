import { describe, expect, it } from 'vitest'
import type { CaptureResult, Properties } from 'posthog-js'
import {
  dropDuplicateServerFunctionException,
  dropExpectedStorageProblems,
  dropOpaqueScriptError,
  dropTrackingPages,
  reportViewedProperties,
  requestViewedProperties,
  tagDeploymentType,
} from './telemetry'

const exceptionEvent = (...values: string[]) =>
  ({
    uuid: 'test',
    event: '$exception',
    properties: { $exception_list: values.map((value) => ({ type: 'Error', value, mechanism: { handled: false } })) },
  }) as unknown as CaptureResult

it('tags a browser event with the kind of installation', () => {
  const event = { uuid: 'test', event: '$pageview', properties: { $current_url: '/' } } as unknown as CaptureResult
  expect(tagDeploymentType('hosted')(event)?.properties).toEqual({ $current_url: '/', deployment_type: 'hosted' })
})

describe('dropExpectedStorageProblems', () => {
  it('drops the folder picker rejection the operator already saw in the dialog', () => {
    expect(dropExpectedStorageProblems(exceptionEvent('folder is not readable'))).toBeNull()
  })

  it('drops a destination rejection along with the storage path in its detail', () => {
    expect(
      dropExpectedStorageProblems(
        exceptionEvent("storage is not reachable or not writable: ENOENT: no such file or directory, mkdir '/prints'"),
      ),
    ).toBeNull()
  })

  it('keeps a genuine browser fault', () => {
    const event = exceptionEvent('Failed to fetch')
    expect(dropExpectedStorageProblems(event)).toBe(event)
  })

  it('keeps a group where only part of the chain is an expected problem', () => {
    const event = exceptionEvent('folder is not readable', 'Cannot read properties of undefined')
    expect(dropExpectedStorageProblems(event)).toBe(event)
  })

  it('keeps an exception with no readable list', () => {
    const event = { uuid: 'test', event: '$exception', properties: {} } as unknown as CaptureResult
    expect(dropExpectedStorageProblems(event)).toBe(event)
  })

  it('leaves every other event alone', () => {
    const event = { uuid: 'test', event: '$pageview', properties: {} } as unknown as CaptureResult
    expect(dropExpectedStorageProblems(event)).toBe(event)
    expect(dropExpectedStorageProblems(null)).toBeNull()
  })
})

function capturedExceptionEvent(properties: Properties): CaptureResult {
  return { uuid: '019ff1ca-7fbf-794c-b8b8-cb1ff90fb0df', event: '$exception', properties }
}

describe('dropDuplicateServerFunctionException', () => {
  it('drops a server-function rejection reconstructed in the browser', () => {
    const event = capturedExceptionEvent({
      $exception_list: [
        {
          type: 'Error',
          value: 'server failed',
          stacktrace: { frames: [{ function: 'Object.deserialize', source: '/assets/fns-C0TfxVDL.js' }] },
        },
      ],
    })

    expect(dropDuplicateServerFunctionException(event)).toBeNull()
  })

  it('keeps an unrelated browser exception', () => {
    const event = capturedExceptionEvent({
      $exception_list: [
        {
          type: 'Error',
          value: 'client failed',
          stacktrace: { frames: [{ function: 'Object.deserialize', source: '/assets/app.js' }] },
        },
      ],
    })

    expect(dropDuplicateServerFunctionException(event)).toBe(event)
  })

  it('keeps non-exception events', () => {
    const event: CaptureResult = { uuid: '019ff1ca-7fbf-794c-b8b8-cb1ff90fb0df', event: '$pageview', properties: {} }

    expect(dropDuplicateServerFunctionException(event)).toBe(event)
  })
})

describe('dropOpaqueScriptError', () => {
  it('drops the bare cross-origin error that an injected browser script raises', () => {
    expect(dropOpaqueScriptError(exceptionEvent('Script error.'))).toBeNull()
    expect(dropOpaqueScriptError(exceptionEvent('Script error'))).toBeNull()
  })

  it('keeps a script error that carries stack frames', () => {
    const event = capturedExceptionEvent({
      $exception_list: [
        { type: 'Error', value: 'Script error.', stacktrace: { frames: [{ function: 'render', source: '/assets/app.js' }] } },
      ],
    })
    expect(dropOpaqueScriptError(event)).toBe(event)
  })

  it('keeps an error whose message only mentions a script error', () => {
    const event = exceptionEvent('Script error. while loading the viewer')
    expect(dropOpaqueScriptError(event)).toBe(event)
  })

  it('keeps a group where only part of the chain is opaque', () => {
    const event = exceptionEvent('Script error.', 'Cannot read properties of undefined')
    expect(dropOpaqueScriptError(event)).toBe(event)
  })

  it('leaves every other event alone', () => {
    const event: CaptureResult = { uuid: '019ff1ca-7fbf-794c-b8b8-cb1ff90fb0df', event: '$pageview', properties: {} }
    expect(dropOpaqueScriptError(event)).toBe(event)
    expect(dropOpaqueScriptError(null)).toBeNull()
  })
})

describe('requestViewedProperties', () => {
  it('describes an owner viewing their own queued print', () => {
    expect(requestViewedProperties({ printType: 'resin', mine: true, counts: { todo: 2, done: 0 } }, false)).toEqual({
      print_type: 'resin',
      viewer_relation: 'owner',
      active_statuses: ['todo'],
      has_started: false,
    })
  })

  it('marks a print as started once any copy has left the queue', () => {
    expect(requestViewedProperties({ mine: true, counts: { todo: 1, up_next: 1 } }, false).has_started).toBe(true)
  })

  it("names an admin viewing someone else's print the operator", () => {
    expect(requestViewedProperties({ mine: false, counts: { todo: 1 } }, true).viewer_relation).toBe('operator')
  })

  it("names a member viewing someone else's print another requester", () => {
    expect(requestViewedProperties({ mine: false, counts: { todo: 1 } }, false).viewer_relation).toBe('other_requester')
  })

  it('reports no stages when the print is not loaded', () => {
    expect(requestViewedProperties(undefined, false).active_statuses).toEqual([])
  })
})

describe('reportViewedProperties', () => {
  it('sends the period preset and nothing else', () => {
    expect(reportViewedProperties('30-days')).toEqual({ period: '30-days' })
    expect(reportViewedProperties('custom')).toEqual({ period: 'custom' })
  })
})

describe('dropTrackingPages', () => {
  const pageview = (url: string) => ({ uuid: 'test', event: '$pageview', properties: { $current_url: url } }) as unknown as CaptureResult

  it('drops anything captured on a tracking page, whose URL is the link itself', () => {
    expect(dropTrackingPages(pageview('https://print.example/track/abc'))).toBeNull()
  })

  it('drops anything captured on a confirmation page, whose URL holds its token too', () => {
    expect(dropTrackingPages(pageview('https://print.example/confirm/abc'))).toBeNull()
  })

  it("drops anything captured on an unsubscribe page, whose URL can stop a contact's emails", () => {
    expect(dropTrackingPages(pageview('https://print.example/unsubscribe/abc.def'))).toBeNull()
  })

  it("drops anything captured on the app's sign-in return, whose URL holds a completion code", () => {
    expect(
      dropTrackingPages(pageview(`https://print.example/native-auth/return?attempt=${'a'.repeat(32)}&code=${'k'.repeat(43)}`)),
    ).toBeNull()
  })

  it('drops anything captured on the retired page an older shell opened, whose next can hold an invitation', () => {
    expect(dropTrackingPages(pageview('https://print.example/native-auth?next=%2Finvite%2Fabc'))).toBeNull()
  })

  it('keeps events from the rest of the app', () => {
    const event = pageview('https://print.example/requests/track')
    expect(dropTrackingPages(event)).toBe(event)
  })
})
