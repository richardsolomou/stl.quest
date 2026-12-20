import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RequestRefusal } from '../../core/error'
import { DialogProblem } from './DialogProblem'

const CONNECTION_HINT = 'Check your connection and try again.'

function problem(error: unknown) {
  return renderToStaticMarkup(<DialogProblem title="The save did not finish" faultHint={CONNECTION_HINT} error={error} />)
}

describe('DialogProblem', () => {
  it('shows a refusal in the server’s words alone', () => {
    const html = problem(new RequestRefusal('The quantity cannot go below the 2 copies already started.', 409))
    expect(html).toContain('The quantity cannot go below the 2 copies already started.')
    expect(html).not.toContain(CONNECTION_HINT)
  })

  it('suggests checking the connection when the request never reached the server', () => {
    const html = problem(new TypeError('Failed to fetch'))
    expect(html).toContain(CONNECTION_HINT)
    expect(html).toContain('Failed to fetch')
  })

  it('suggests checking the connection when the server failed', () => {
    expect(problem(new Error('upstream unavailable'))).toContain(CONNECTION_HINT)
  })

  it('keeps a hint that applies to every failure', () => {
    const html = renderToStaticMarkup(
      <DialogProblem title="Not saved" hint="Your edits are still here." error={new RequestRefusal('Name taken', 409)} />,
    )
    expect(html).toContain('Your edits are still here.')
  })

  it('renders nothing without a failure', () => {
    expect(problem(undefined)).toBe('')
  })
})
