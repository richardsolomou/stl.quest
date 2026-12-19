import { useEffect, useRef } from 'react'
import { createFileRoute, notFound } from '@tanstack/react-router'
import { PublicRequestForm } from '../client/components/PublicRequestForm'
import { publicRequestFormQuery } from '../client/queries'
import { EMBED_HEIGHT_MESSAGE } from '../core/requestForm'

export const Route = createFileRoute('/r/$slug')({
  // `?embed=1` from the snippet another site frames the form with; Start reads the 1 back as a number.
  validateSearch: (input: Record<string, unknown>): { embed?: true } => (String(input.embed) === '1' ? { embed: true } : {}),
  loader: async ({ context, params }) => {
    const form = await context.queryClient.ensureQueryData(publicRequestFormQuery(params.slug))
    if (!form) throw notFound()
    return { form }
  },
  head: ({ loaderData }) => (loaderData ? { meta: [{ title: `${loaderData.form.workspaceName} · STL Quest` }] } : {}),
  component: PublicRequestFormPage,
})

function PublicRequestFormPage() {
  const { slug } = Route.useParams()
  const { embed } = Route.useSearch()
  const { form } = Route.useLoaderData()
  const page = <PublicRequestForm workspaceSlug={slug} form={form} />
  if (embed) return <EmbeddedForm>{page}</EmbeddedForm>
  return (
    <main className="grid min-h-dvh place-items-center p-4 sm:p-6">
      <div className="w-full max-w-[520px] min-w-0">{page}</div>
    </main>
  )
}

/**
 * The form inside another site's frame: no page around it, a transparent background, and its height posted to the host
 * page each time it changes, for the snippet's script to size the frame to.
 */
function EmbeddedForm({ children }: { children: React.ReactNode }) {
  const main = useRef<HTMLElement>(null)
  useEffect(() => {
    const root = document.documentElement
    root.dataset.embed = ''
    const element = main.current
    if (!element || window.parent === window) return () => delete root.dataset.embed
    // Only a height leaves the frame, so any host page may read it.
    const observer = new ResizeObserver(() =>
      window.parent.postMessage({ type: EMBED_HEIGHT_MESSAGE, height: Math.ceil(element.getBoundingClientRect().height) }, '*'),
    )
    observer.observe(element)
    return () => {
      observer.disconnect()
      delete root.dataset.embed
    }
  }, [])
  return (
    <main ref={main} className="w-full min-w-0 p-1">
      {children}
    </main>
  )
}
