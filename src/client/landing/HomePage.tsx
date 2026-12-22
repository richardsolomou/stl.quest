import { usePostHog } from '@posthog/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import {
  Box,
  Check,
  CircleAlert,
  ClipboardCheck,
  Cloud,
  Cog,
  Coins,
  Copy,
  CreditCard,
  Cylinder,
  Droplet,
  Gauge,
  HardDrive,
  Layers,
  Package,
  PackageMinus,
  Printer,
  Scale,
  Server,
  Store,
  Timer,
  Truck,
  WashingMachine,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { writeClipboard } from '@/client/components/useCopied'
import { ButtonLink, Button } from '@/components/ui/button'
import { LATEST_DOCUMENTATION_URL } from '@/client/sourceCode'
import { MODEL_FORMATS } from '@/core/assetKeys'
import { storagePlans } from '@/core/plans'
import { workflow, type StatusId } from '@/core/workflow'
import { cn } from '@/lib/utils'
import { STORE_BADGE_CREDITS, StoreBadges } from '@/client/components/StoreBadges'
import { androidBeta } from '@/contracts/appLinks'
import { CopyDemo } from './CopyDemo'
import { NasMark } from './NasMarks'
import { Shot } from './Shot'
import { ExternalLinkIcon, SiteBar, SiteFooter, column, useTrackLink } from './SiteChrome'
import { HungTicket, Perforation } from './Ticket'
import { NAS_CATALOGUES, OUTSIDE_THE_PRODUCT, SELF_HOSTING_GUIDE_URL, SIGN_UP_PATH, STORAGE_PROVIDERS } from './site'

const dockerCommand = [
  'docker run -d \\',
  '  -p 30455:3000 \\',
  '  -v /path/to/data:/data \\',
  '  -v /path/to/prints:/prints \\',
  '  ghcr.io/richardsolomou/stl.quest:latest',
].join('\n')

const sections = [
  ['#board', 'How it works', 'how_it_works'],
  ['#features', 'Features', 'features'],
  ['#run', 'Plans', 'run_it'],
] as const

/** What happens in each stage, keyed by the workflow's own stage IDs so the legend follows the board's order and names. */
const stageNotes: Record<StatusId, string> = {
  todo: 'Requests wait in a fair order: round robin between requesters, oldest first, requester priority, or yours.',
  up_next: 'Tickets hang in firing order, each naming the printer it goes to.',
  in_progress: 'Grouped by printer. An idle printer is flagged with the next job that fits it.',
  post_processing: 'Washing, curing, and support removal: whatever happens after the plate.',
  done: 'Grouped by who is collecting, so a pickup is one glance.',
}

const copyLabels = {
  idle: 'Copy the Docker command',
  copied: 'Docker command copied',
  failed: 'Could not copy the Docker command',
}

/** The Docker command on an ink plate, the one thing on the page a machine reads. */
function CommandBlock() {
  const posthog = usePostHog()
  const [feedback, setFeedback] = useState<keyof typeof copyLabels>('idle')

  async function copy() {
    const { copied, method } = await writeClipboard(dockerCommand)
    posthog?.capture('docker_command_copy_completed', { success: copied, method })
    setFeedback(copied ? 'copied' : 'failed')
    setTimeout(() => setFeedback('idle'), 2000)
  }

  return (
    <div className="on-shell relative min-w-0 rounded-md bg-shell">
      <pre className="overflow-x-auto p-3 font-mono text-[0.75rem] leading-relaxed">
        <code>{dockerCommand}</code>
      </pre>
      <Button className="absolute top-1.5 right-1.5" variant="ghost" size="icon" onClick={copy} aria-label={copyLabels[feedback]}>
        {feedback === 'copied' && <Check className="text-success" />}
        {feedback === 'failed' && <CircleAlert className="text-destructive" />}
        {feedback === 'idle' && <Copy />}
      </Button>
    </div>
  )
}

/** A section's display heading and its short lede, set big enough to carry the page without a margin column. */
function SectionHead({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <header className="max-w-[44rem]">
      <h2
        id={`${id}-title`}
        className="font-heading text-[2rem] leading-[0.95] font-bold tracking-[-0.01em] text-balance uppercase sm:text-[2.6rem]"
      >
        {title}
      </h2>
      <p className="mt-3 text-base leading-normal text-muted-foreground sm:text-lg">{children}</p>
    </header>
  )
}

/** One tile of the feature grid: a heading, what it does, and its evidence. */
function Feature({ title, className, children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <article className={cn('flex min-w-0 flex-col rounded-lg border border-border bg-card p-5 sm:p-6', className)}>
      <h3 className="font-heading text-[1.35rem] leading-none font-bold text-balance uppercase sm:text-[1.55rem]">{title}</h3>
      {children}
    </article>
  )
}

/** A small steel tile holding a point's icon. Decorative: the heading beside it carries the meaning. */
function IconTile({ icon: Icon, className }: { icon: LucideIcon; className?: string }) {
  return (
    <span className={cn('grid size-8 shrink-0 place-items-center rounded-[3px] bg-muted text-foreground', className)} aria-hidden>
      <Icon className="size-4" />
    </span>
  )
}

function Point({ title, icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) {
  return (
    <li className="flex gap-3 border-t border-border pt-3">
      <IconTile icon={icon} />
      <div className="min-w-0">
        <h4 className="font-semibold">{title}</h4>
        <p className="mt-1 text-[0.95rem] leading-relaxed text-muted-foreground">{children}</p>
      </div>
    </li>
  )
}

/** A heading in the files section, led by its icon. */
function SpecHead({ icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <h3 className="flex items-center gap-3 font-semibold">
      <IconTile icon={icon} />
      {children}
    </h3>
  )
}

const gigabytes = new Intl.NumberFormat('en', { style: 'unit', unit: 'gigabyte' })

function DemoCaption({ children }: { children: ReactNode }) {
  return <figcaption className="mt-2 font-mono text-[11px] text-muted-foreground uppercase">{children}</figcaption>
}

/** A dashed tag, the calculator's "typical" mark, saying a feature waits until it is turned on. */
function OptionalTag() {
  return (
    <span className="inline-flex w-fit rounded-[3px] border border-dashed border-foreground/40 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground uppercase">
      Off until you turn it on
    </span>
  )
}

const catalogues = [
  ['Printers', Printer, 'Resin and filament machines with their print type, build volume, and a photo.'],
  ['Filaments', Cylinder, 'Every product and colour in SpoolmanDB, picked as a swatch.'],
  ['Resins', Droplet, 'Manufacturer resins with their type and density.'],
  ['Equipment', WashingMachine, 'Wash, cure, drying, and other kit, with its power draw.'],
  [
    'Wear parts',
    Cog,
    'Tanks, films, screens, nozzles, plates, filters, belts, and cutters for each printer model, with sourced lifespans.',
  ],
  ['Supplies', Package, 'Wash fluids, gloves, glue, desiccant, and lubricant, with the ones your equipment’s maker names first.'],
  ['Electricity', Zap, 'Household prices by country, so running costs start from a real figure.'],
] as const

/** An icon for each job STL Quest leaves to other tools, keyed by the job's name in `OUTSIDE_THE_PRODUCT`. */
const outsideIcons: Record<(typeof OUTSIDE_THE_PRODUCT)[number]['job'], LucideIcon> = {
  Slicing: Layers,
  'Printer control': Printer,
  Payments: CreditCard,
  Shipping: Truck,
  Marketplace: Store,
}

export function HomePage() {
  const trackLink = useTrackLink()
  const first = workflow.statuses[0].label
  const last = workflow.statuses.at(-1)!.label
  const [truenas, unraid] = NAS_CATALOGUES

  return (
    <>
      <SiteBar sections={sections} />

      <main id="main">
        {/* The pass seen from the floor: an ink band whose board breaks out over its rail into the steel below. */}
        <section aria-labelledby="top-title" className="on-shell relative border-b-[0.375rem] border-rail bg-shell pt-10 sm:pt-16">
          <div className={column}>
            <p className="font-mono text-[11px] tracking-[0.06em] text-muted-foreground uppercase">
              Free and open source · AGPL-3.0 · One printer to a print farm
            </p>
            <h1
              id="top-title"
              className="mt-4 max-w-[18ch] font-heading text-[2.5rem] leading-[0.9] font-bold tracking-[-0.015em] text-balance uppercase sm:text-[3.75rem] xl:text-[4.5rem]"
            >
              The <span className="whitespace-nowrap">3D-print</span> queue you run yourself
            </h1>
            <p className="mt-5 max-w-[38rem] text-base leading-normal text-muted-foreground sm:text-lg">
              Take requests from the people you print for, decide what prints next and on which printer, and follow every copy from {first}{' '}
              to {last}.
            </p>
            <p className="mt-6 flex gap-1" aria-hidden="true">
              {workflow.statuses.map(({ id }) => (
                <span key={id} data-stage={id} className="h-1.5 w-8 rounded-[2px] bg-(--stage)" />
              ))}
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <ButtonLink size="xl" href={SIGN_UP_PATH} onClick={() => trackLink('create_workspace', 'hero')}>
                Create a free workspace
              </ButtonLink>
              <ButtonLink size="xl" variant="outline" href="#docker" onClick={() => trackLink('docker_command', 'hero')}>
                Run it yourself
              </ButtonLink>
            </div>
          </div>

          <figure className={cn(column, 'relative z-10 mt-10 -mb-20 sm:mt-12 sm:-mb-32 lg:-mb-44')}>
            <div className="overflow-hidden rounded-lg border border-foreground/15 shadow-[0_30px_80px_-20px_rgb(0_0_0/0.7)] max-sm:hidden">
              <Shot
                name="board"
                wide
                priority
                width={2000}
                height={1250}
                sizes="(min-width: 1296px) 72rem, 100vw"
                alt="The STL Quest board for a print farm in five columns: the queue, up next in firing order, printers idle and busy, finishing, and prints ready for pickup."
              />
            </div>
            <div className="mx-auto w-[15rem] overflow-hidden rounded-[1.4rem] border-[5px] border-shell shadow-2xl ring-1 ring-foreground/15 sm:absolute sm:-right-2 sm:-bottom-10 sm:w-[11rem] lg:-right-8 lg:w-[14rem]">
              <Shot
                name="phone"
                priority
                width={600}
                height={1299}
                sizes="15rem"
                alt="The same board on a phone: a stage bar to jump between lanes, and the next ticket to fire."
              />
            </div>
          </figure>
        </section>

        <section id="start" aria-labelledby="start-title" className="pt-28 pb-14 sm:pt-44 sm:pb-20 lg:pt-56">
          <div className={column}>
            <p className="font-mono text-[11px] text-muted-foreground uppercase">A demo print farm · 27 printers · on desktop and phone</p>
            <h2 id="start-title" className="mt-10 font-heading text-[1.75rem] leading-none font-bold uppercase sm:text-[2rem]">
              Three ways in
            </h2>
          </div>
          <div
            className={cn(
              column,
              'mt-8 grid grid-cols-[minmax(0,1fr)] items-stretch gap-x-6 gap-y-10 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1fr)]',
            )}
          >
            <HungTicket bar="up_next">
              <h3 className="font-heading text-[1.35rem] leading-none font-bold uppercase">Start in your browser</h3>
              <p className="mt-3 text-[0.95rem] leading-relaxed text-ticket-muted">
                A free workspace at stl.quest with storage for your models included. Nothing to install.
              </p>
              <div className="mt-auto pt-5">
                <Perforation />
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <p className="font-mono text-[11px] text-ticket-muted uppercase">Free · AGPL-3.0</p>
                <ButtonLink size="lg" href={SIGN_UP_PATH} onClick={() => trackLink('create_workspace', 'start')}>
                  Create a free workspace
                </ButtonLink>
              </div>
            </HungTicket>

            <HungTicket bar="ink" id="docker" style={{ '--settle-delay': '90ms' } as CSSProperties}>
              <h3 className="font-heading text-[1.35rem] leading-none font-bold uppercase">Run it yourself</h3>
              <p className="mt-3 mb-4 text-[0.95rem] leading-relaxed text-ticket-muted">
                One container on your own hardware. SQLite by default, PostgreSQL when you want it.
              </p>
              <CommandBlock />
              <Perforation className="mt-5" />
              <ul className="mt-4 flex flex-wrap gap-2">
                <li>
                  <ButtonLink
                    variant="outline"
                    href={SELF_HOSTING_GUIDE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => trackLink('self_hosting_guide', 'start')}
                  >
                    Self-hosting guide <ExternalLinkIcon />
                  </ButtonLink>
                </li>
                {[truenas, unraid].map(([platform, name, href]) => (
                  <li key={platform}>
                    <ButtonLink
                      variant="outline"
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => trackLink(`${platform}_catalogue`, 'start')}
                    >
                      <NasMark className="size-3.5" platform={platform} />
                      {name}
                      <span className="sr-only"> app catalogue</span>
                    </ButtonLink>
                  </li>
                ))}
              </ul>
            </HungTicket>

            <HungTicket bar="ink" id="apps" className="md:col-span-2 xl:col-span-1" style={{ '--settle-delay': '180ms' } as CSSProperties}>
              <h3 className="font-heading text-[1.35rem] leading-none font-bold uppercase">Take it with you</h3>
              <p className="mt-3 text-[0.95rem] leading-relaxed text-ticket-muted">
                Your stl.quest workspace as an app for iPhone and iPad{androidBeta ? ', with Android in beta' : ''}: the board, your
                requests, and quotes, signed in to the same account.
              </p>
              <div className="mt-auto pt-5">
                <Perforation />
              </div>
              <StoreBadges location="landing_hero" className="mt-4" />
            </HungTicket>
          </div>
        </section>

        <section id="board" aria-labelledby="board-title" className="border-t border-border py-14 sm:py-20">
          <div className={column}>
            <SectionHead id="board" title="One board, five stages">
              Every stage has its own column, read left to right. A request for six is six copies, and each copy moves on its own: press the
              button and watch one ride the rail.
            </SectionHead>
            <ol className="mt-10 grid gap-x-3 gap-y-6 sm:grid-cols-2 lg:grid-cols-5">
              {workflow.statuses.map(({ id, label }) => (
                <li key={id} data-stage={id} className="border-t-[6px] border-(--stage) pt-3">
                  <h3 className="font-heading text-[1.2rem] leading-none font-bold uppercase">{label}</h3>
                  <p className="mt-2 text-[0.9rem] leading-relaxed text-muted-foreground">{stageNotes[id]}</p>
                </li>
              ))}
            </ol>
            <div id="copies" className="mt-8">
              <CopyDemo />
              <p className="mt-3 text-[0.95rem] leading-relaxed text-muted-foreground">
                Requesters see the same cells under My requests, so nobody has to ask whether theirs is done.
              </p>
            </div>
          </div>
        </section>

        <section id="features" aria-labelledby="features-title" className="border-t border-border bg-muted/40 py-14 sm:py-20">
          <div className={column}>
            <SectionHead id="features" title="Everything around the queue">
              The spreadsheets you keep next to the queue, built in: catalogues, quotes from real costs, and what every print used.
            </SectionHead>

            <div className="mt-10 grid gap-4 lg:grid-cols-6">
              <Feature title="Quote it before you print it" className="lg:col-span-4">
                <div id="costs" className="mt-4 grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,16rem)]">
                  <div>
                    <p className="text-[0.95rem] leading-relaxed text-muted-foreground">
                      Enter your slicer&rsquo;s totals and get a suggested price built from what your printer, material, wear parts,
                      electricity, and time cost.
                    </p>
                    <ul className="mt-5 space-y-4">
                      <Point title="Rough quote in seconds" icon={Timer}>
                        Material and print time from the slicer, plates and hands-on minutes from you. Every rate shows what it costs per
                        hour, plate, or millilitre.
                      </Point>
                      <Point title="A batch at once" icon={Layers}>
                        Select prints on the board and choose Estimate price to quote them together, each on its assigned printer.
                      </Point>
                      <Point title="Compare printers" icon={Scale}>
                        See the same job priced across every printer that could run it.
                      </Point>
                    </ul>
                  </div>
                  <figure>
                    <div className="overflow-hidden rounded-lg border border-border">
                      <Shot
                        name="quote"
                        width={800}
                        height={1123}
                        sizes="16rem"
                        alt="A rough quote: the suggested price, what it costs to make and the profit a 66.67% markup adds, and the cost basis of the printer, its wear parts, the resin, and wash and cure."
                      />
                    </div>
                    <DemoCaption>A typical resin job on the demo print farm</DemoCaption>
                  </figure>
                </div>
              </Feature>

              <Feature title="Take requests from anyone" className="lg:col-span-2">
                <p className="mt-4 text-[0.95rem] leading-relaxed text-muted-foreground">
                  Open a public request form on its own link or embedded on your website. Visitors upload a model, see an estimate if you
                  show prices, and the request lands in your queue.
                </p>
                <p className="mt-4 text-[0.95rem] leading-relaxed text-muted-foreground">
                  An optional slicer worker can price that estimate from a real slice once its figures prove as close as geometry on your
                  recorded plates. It only estimates: it never slices what you print.
                </p>
                <figure id="request-form" className="mt-6">
                  <div className="overflow-hidden rounded-lg border border-border">
                    <Shot
                      name="form"
                      width={800}
                      height={1157}
                      sizes="(min-width: 1024px) 20rem, 100vw"
                      alt="The public request form for Northside Print Works: an uploaded model measured at 40 × 30 × 20 mm, Formlabs Grey V5 resin, one copy, and an estimate of €9.56."
                    />
                  </div>
                  <DemoCaption>What a visitor sees after uploading a model</DemoCaption>
                </figure>
              </Feature>

              <Feature title="Pick it from a catalogue" className="lg:col-span-6">
                <div id="catalogues" className="mt-4 grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
                  <div>
                    <p className="max-w-[40rem] text-[0.95rem] leading-relaxed text-muted-foreground">
                      Printers, materials, and equipment come from catalogues that ship with the app, so you choose a product instead of
                      typing its specs. The only figures you type are the prices you paid.
                    </p>
                    <ul className="mt-5 grid gap-x-6 gap-y-4 sm:grid-cols-2">
                      {catalogues.map(([name, icon, description]) => (
                        <Point key={name} title={name} icon={icon}>
                          {description}
                        </Point>
                      ))}
                    </ul>
                  </div>
                  <figure>
                    <div className="overflow-hidden rounded-lg border border-border">
                      <Shot
                        name="filament"
                        width={900}
                        height={634}
                        sizes="(min-width: 1280px) 24rem, 100vw"
                        alt="Adding Prusament PLA from the filament catalogue: the product with its material and density, and a grid of its colour swatches."
                      />
                    </div>
                    <DemoCaption>A filament from the catalogue, picked by its colour</DemoCaption>
                  </figure>
                </div>
              </Feature>

              <Feature title="Know what it used" className="lg:col-span-6">
                <div id="usage" className="mt-4 grid items-start gap-6 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
                  <div>
                    <OptionalTag />
                    <p className="mt-4 text-[0.95rem] leading-relaxed text-muted-foreground">
                      Turn on usage and stock tracking and the board asks what each print used as it moves on, so stock, maintenance, and
                      spend count themselves.
                    </p>
                    <ul className="mt-5 space-y-4">
                      <Point title="Asked at the step" icon={ClipboardCheck}>
                        Moving prints into Printing or Finishing opens a short sheet: what did you use? Prefilled, skippable, undoable.
                      </Point>
                      <Point title="Stock and reorder levels" icon={PackageMinus}>
                        Resin, filament, and supplies count down as they are used.
                      </Point>
                      <Point title="Wear and lifespan" icon={Gauge}>
                        Tanks, films, and nozzles show how close they are to due, with Replaced beside them, and each printer its print
                        hours against its lifespan.
                      </Point>
                      <Point title="Spend" icon={Coins}>
                        What prints cost at the prices you paid then, including failed runs and waste.
                      </Point>
                    </ul>
                  </div>
                  <figure>
                    <div className="overflow-hidden rounded-lg border border-border">
                      <Shot
                        name="spend"
                        width={1400}
                        height={631}
                        sizes="(min-width: 1280px) 46rem, 100vw"
                        alt="Spend for the month: the total spent, prints, failed runs, and wasted stock, with a chart of spend per day."
                      />
                    </div>
                    <DemoCaption>A month of spend on the demo print farm</DemoCaption>
                  </figure>
                </div>
              </Feature>
            </div>
          </div>
        </section>

        <section id="run" aria-labelledby="run-title" className="border-t border-border py-14 sm:py-20">
          <div className={column}>
            <SectionHead id="run" title="Your files stay yours">
              STL Quest keeps the queue: who asked for what, which printer it is on, and how far along it is. Model files live where you
              choose.
            </SectionHead>
            <div className="mt-10 grid items-start gap-x-10 gap-y-10 md:grid-cols-2">
              <div>
                <SpecHead icon={Cloud}>Hosted storage plans</SpecHead>
                <table className="mt-3 w-full text-[0.95rem]">
                  <caption className="sr-only">Hosted storage plans</caption>
                  <tbody className="divide-y divide-border border-y border-border">
                    {Object.values(storagePlans).map((plan) => (
                      <tr key={plan.name}>
                        <th scope="row" className="py-2.5 text-left font-semibold">
                          {plan.name}
                        </th>
                        <td className="py-2.5 font-mono text-[0.8rem] text-muted-foreground">{gigabytes.format(plan.quotaBytes / 1e9)}</td>
                        <td className="py-2.5 text-right font-mono text-[0.8rem]">${plan.monthlyPrice}/month</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-3 text-[0.95rem] leading-relaxed text-muted-foreground">
                  Storage for model files, shared across the workspaces you own. A workspace can connect storage you manage instead.
                </p>
              </div>
              <div>
                <SpecHead icon={Server}>On your own server</SpecHead>
                <p className="mt-3 text-[0.95rem] leading-relaxed text-muted-foreground">
                  No plans: files live wherever you put them. One Docker container, with the{' '}
                  <a
                    className="text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground"
                    href="#docker"
                  >
                    command above
                  </a>
                  , Docker Compose, or an app in the {truenas[1]} and {unraid[1]} catalogues. SQLite or PostgreSQL.
                </p>
                <ButtonLink
                  className="mt-4"
                  variant="outline"
                  href={`${LATEST_DOCUMENTATION_URL}/deployment.md`}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => trackLink('deployment_guide', 'run_it')}
                >
                  Deployment guide <ExternalLinkIcon />
                </ButtonLink>
              </div>
              <div>
                <SpecHead icon={HardDrive}>Storage</SpecHead>
                <ul className="mt-3 flex flex-wrap gap-1.5">
                  {STORAGE_PROVIDERS.map((provider) => (
                    <li key={provider} className="rounded-[3px] border border-border bg-card px-2 py-1 font-mono text-xs">
                      {provider}
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-[0.95rem] leading-relaxed text-muted-foreground">
                  Switching providers migrates the files you already have.
                </p>
              </div>
              <div>
                <SpecHead icon={Box}>Models</SpecHead>
                <ul className="mt-3 flex flex-wrap gap-1.5">
                  {MODEL_FORMATS.map((format) => (
                    <li key={format} className="rounded-[3px] border border-border bg-card px-2 py-1 font-mono text-xs uppercase">
                      {format}
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-[0.95rem] leading-relaxed text-muted-foreground">
                  Interactive 3D previews and thumbnails, an STL for the slicer from every STEP file, or a saved link to the model page
                  instead of a file.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section id="boundary" aria-labelledby="boundary-title" className="border-t border-border py-14 sm:py-20">
          <div className={column}>
            <SectionHead id="boundary" title="What it leaves to other tools">
              STL Quest runs the queue. The jobs around it stay with the tools that already do them well.
            </SectionHead>
            <ul className="mt-10 grid gap-3 sm:grid-cols-2 xl:grid-cols-5 [&>li:last-child]:max-xl:sm:col-span-2">
              {OUTSIDE_THE_PRODUCT.map(({ job, instead }) => (
                <li key={job} className="rounded-[3px] border border-dashed border-foreground/30 px-4 py-3">
                  <IconTile
                    icon={outsideIcons[job]}
                    className="mb-3 bg-transparent text-muted-foreground border border-dashed border-foreground/30"
                  />
                  <h3 className="font-heading text-lg leading-none font-bold text-muted-foreground uppercase">{job}</h3>
                  <p className="mt-2 text-[0.9rem] leading-relaxed text-muted-foreground">{instead}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section aria-labelledby="close-title" className="on-shell border-t-[0.375rem] border-rail bg-shell py-14 sm:py-20">
          <div className={cn(column, 'grid items-end gap-10 lg:grid-cols-[minmax(0,1fr)_auto]')}>
            <div>
              <h2
                id="close-title"
                className="font-heading text-[2.2rem] leading-[0.9] font-bold tracking-[-0.01em] text-balance uppercase sm:text-[3.25rem]"
              >
                One printer or a whole farm
              </h2>
              <p className="mt-4 max-w-[36rem] text-base leading-normal text-muted-foreground sm:text-lg">
                The board stays one screen at either end: a handful of requests on one printer, or hundreds of copies across a fleet.
              </p>
            </div>
            <div className="grid gap-5">
              <div className="flex flex-wrap gap-3">
                <ButtonLink size="xl" href={SIGN_UP_PATH} onClick={() => trackLink('create_workspace', 'close')}>
                  Create a free workspace
                </ButtonLink>
                <ButtonLink size="xl" variant="outline" href="#docker" onClick={() => trackLink('docker_command', 'close')}>
                  Run it yourself
                </ButtonLink>
              </div>
              <StoreBadges location="landing_close" />
            </div>
          </div>
        </section>
      </main>

      <p className={cn(column, 'pt-6 text-[11px] leading-snug text-muted-foreground')}>{STORE_BADGE_CREDITS}</p>
      <SiteFooter />
    </>
  )
}
