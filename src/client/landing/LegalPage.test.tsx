import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { LegalPage, type Policy } from './LegalPage'

vi.mock('@posthog/react', () => ({ usePostHog: () => undefined }))

const text = (policy: Policy) => renderToStaticMarkup(<LegalPage policy={policy} />).replace(/<[^>]+>/g, ' ')

describe('LegalPage', () => {
  it('explains self-service deletion, its preflight, and what goes with the account', () => {
    const page = text('deletion')

    expect(page).toContain('Effective 19 December 2026')
    expect(page).toContain('choose Delete account at the bottom of the page')
    expect(page).toContain('Workspaces other people use')
    expect(page).toContain('it is cancelled at once and not charged again')
    expect(page).toContain('with their files, wherever that workspace stores them')
    expect(page).toContain('A workspace you used alone that kept its files in storage you connected')
    expect(page).toContain('ask for account deletion through the contact details below')
  })

  it('points the privacy policy to account deletion under its new date', () => {
    const page = text('privacy')

    expect(page).toContain('Effective 19 December 2026')
    expect(page).toContain('delete your account from Account settings (stl.quest/delete-account explains how)')
  })

  it('keeps the terms under their own date', () => {
    expect(text('terms')).toContain('Effective 29 July 2026')
  })
})
