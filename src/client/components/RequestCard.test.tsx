import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { PublicPrintRequest } from '../../core/types'
import { RequestCard, type RequestCardVariant } from './RequestCard'

const request = {
  id: 'request-id',
  name: 'Hull',
  quantity: 1,
  printType: 'filament',
  material: { id: 'red' },
  requesterId: 'user-id',
  groups: [] as PublicPrintRequest['groups'],
  canEdit: true,
} as PublicPrintRequest

function card(variant: RequestCardVariant, material?: { name: string; hex?: string }) {
  return renderToStaticMarkup(
    <RequestCard
      request={request}
      variant={variant}
      material={material}
      reorderableRequestIds={new Set()}
      status="queued"
      count={1}
      canDrag={false}
      canDragTags={false}
      reorderEnabled={false}
      settling={false}
      onOpen={() => {}}
    />,
  )
}

describe('RequestCard', () => {
  // No print type or printer shows, so the swatch is all the meta line holds.
  it.each<RequestCardVariant>(['row', 'ticket'])('marks the material on a %s card with a swatch of its colour', (variant) => {
    const html = card(variant, { name: 'Lipstick Red', hex: '#c4112f' })

    expect(html).toContain('title="Made in Lipstick Red"')
    expect(html).toContain('Made in Lipstick Red, ')
  })

  it.each<RequestCardVariant>(['row', 'ticket'])('shows no swatch on a %s card for a material without a colour', (variant) => {
    expect(card(variant, { name: 'Lipstick Red' })).not.toContain('Made in')
    expect(card(variant)).not.toContain('Made in')
  })
})
