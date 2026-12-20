import { describe, expect, it } from 'vitest'
import { messagesFor } from '.'

/** Every string under `value`, calling each message function with sample arguments. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (typeof value === 'function') return strings((value as (...args: unknown[]) => unknown)(2, 'x'))
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings)
  return []
}

describe('German store strings', () => {
  it('address the reader as “Sie”, like the rest of the German locale', () => {
    const de = messagesFor('de')
    // Its pronouns, and the informal imperatives these strings used, such as „wähle“ where „wählen Sie“ belongs.
    const informal = /\b(du|dich|dir|dein\w*|wähle|gib|sende|warte|verbinde|lege|prüfe|schalte|erstelle|installiere|kopiere|lass)\b/i

    expect(
      [...strings(de.settings.onlineStores), ...strings(de.server.stores), de.requests.modal.deleteStoreProducts(2)].filter((text) =>
        informal.test(text),
      ),
    ).toEqual([])
  })
})
