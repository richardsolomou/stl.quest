import { useQuery } from '@tanstack/react-query'
import { useI18n } from '../i18n'
import { requestReferencesQuery } from '../queries'
import { useWorkspaceSlug } from '../workspace'

/**
 * Says, in an admin's delete confirmation, how many online store products lose their model when these whole requests
 * go. It shows nothing while counting or when the count fails, since deleting unlinks them either way.
 */
export function RequestStoreProducts({ ids }: { ids: string[] }) {
  const references = useQuery({ ...requestReferencesQuery(useWorkspaceSlug(), ids), enabled: ids.length > 0 })
  return <StoreProductsNotice count={references.data?.storeProducts ?? 0} />
}

export function StoreProductsNotice({ count }: { count: number }) {
  const copy = useI18n().t.requests.modal
  if (!count) return null
  return (
    <p className="text-sm text-muted-foreground" data-testid="request-store-products">
      {copy.deleteStoreProducts(count)}
    </p>
  )
}
