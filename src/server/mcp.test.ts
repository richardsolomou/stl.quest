import { describe, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import { MCP_TOOLS, mcpTool } from './mcp'

// The typecheck runs these: a tool whose `run` disagrees with its schemas does not compile.
describe('MCP tools', () => {
  it('take the input their schema parses and answer the output their schema describes', () => {
    const lookup = { title: 'Look up', description: 'Looks up a thing.', scope: 'read' as const }
    const input = z.object({ id: z.string(), archived: z.boolean().default(false) })
    const output = z.object({ found: z.boolean() })

    mcpTool({ ...lookup, input, output, run: async (_context, { id, archived }) => ({ found: id.length > 0 && !archived }) })
    mcpTool({
      ...lookup,
      input,
      output,
      // @ts-expect-error The schema sends `id`, not `requestId`.
      run: async (_context, { requestId }: { requestId: string }) => ({ found: requestId.length > 0 }),
    })
    mcpTool({
      ...lookup,
      input,
      output,
      // @ts-expect-error The answer lacks `found`.
      run: async () => ({ id: 'thing' }),
    })

    expectTypeOf(MCP_TOOLS.move_copies.run).parameter(1).toEqualTypeOf<z.output<typeof MCP_TOOLS.move_copies.input>>()
  })
})
