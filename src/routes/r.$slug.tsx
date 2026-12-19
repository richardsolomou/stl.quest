import { createFileRoute, notFound } from '@tanstack/react-router'
import { PublicRequestForm } from '../client/components/PublicRequestForm'
import { publicRequestFormQuery } from '../client/queries'

export const Route = createFileRoute('/r/$slug')({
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
  const { form } = Route.useLoaderData()
  return (
    <main className="grid min-h-dvh place-items-center p-4 sm:p-6">
      <div className="w-full max-w-[520px] min-w-0">
        <PublicRequestForm workspaceSlug={slug} form={form} />
      </div>
    </main>
  )
}
