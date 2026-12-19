import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { apiScopeAllows, type ApiTokenScope } from '../core/apiTokens'
import { apiJson, apiProblem, apiRoute, type ApiContext } from './api'
import * as operations from './apiOperations'
import { serverMessages } from './locale'
import {
  apiCopyMoveInputSchema,
  apiLinkRequestInputSchema,
  apiMaterialSchema,
  apiPrinterSchema,
  apiQuoteSchema,
  apiRequestListQuerySchema,
  apiRequestPageSchema,
  apiRequestQuoteInputSchema,
  apiRequestSchema,
} from './apiSchemas'

// The MCP server: the public API's operations as tools, over streamable HTTP at /api/mcp. It is stateless, so each POST
// builds a server for its token, answers with JSON, and keeps nothing; there are no sessions to resume or to clean up.
// The tools call the same operations as the REST endpoints and describe themselves with the same schemas.

type Tool = {
  title: string
  description: string
  scope: ApiTokenScope
  input: z.ZodObject
  output: z.ZodObject
  run: (context: ApiContext, input: never) => Promise<object>
}

const requestIdSchema = z.string().min(1).max(100).describe('A request’s `id`, as `list_requests` shows it.')

/** The tools, by the name an agent calls them by. */
export const MCP_TOOLS = {
  list_requests: {
    title: 'List requests',
    description:
      'The workspace’s print requests, newest first, a page at a time; `total` counts every match. Filter by a board stage, or list archived requests instead.',
    scope: 'read',
    input: apiRequestListQuerySchema.extend({ archived: z.boolean().default(false).describe('List only archived requests.') }),
    output: apiRequestPageSchema,
    run: operations.listRequests,
  },
  get_request: {
    title: 'Read a request',
    description: 'One request, with its copies in every board stage, its printer, its material, and its estimate.',
    scope: 'read',
    input: z.object({ id: requestIdSchema }),
    output: apiRequestSchema,
    run: (context, { id }: { id: string }) => operations.getRequest(context, id),
  },
  create_request: {
    title: 'Create a request from a link',
    description: 'Adds a request to the queue from a link to the model, for a workspace member or for a contact without an account.',
    scope: 'write',
    input: apiLinkRequestInputSchema,
    output: apiRequestSchema,
    run: operations.createLinkedRequest,
  },
  move_copies: {
    title: 'Move copies',
    description: 'Moves some of a request’s copies from one board stage to another, as dragging them on the board does.',
    scope: 'write',
    input: apiCopyMoveInputSchema.extend({ id: requestIdSchema }),
    output: apiRequestSchema,
    run: (context, { id, ...move }: z.output<typeof apiCopyMoveInputSchema> & { id: string }) => operations.moveCopies(context, id, move),
  },
  quote_request: {
    title: 'Price a request',
    description:
      'What a request costs to make and its suggested price with the workspace’s pricing, for one copy and for every copy. Changes nothing.',
    scope: 'read',
    input: apiRequestQuoteInputSchema,
    output: apiQuoteSchema,
    run: (context, { requestId }: { requestId: string }) => operations.quoteRequest(context, requestId),
  },
  list_printers: {
    title: 'List printers',
    description: 'The workspace’s printers in use, with their print type and build volume.',
    scope: 'read',
    input: z.object({}),
    output: z.object({ data: z.array(apiPrinterSchema) }),
    run: operations.listPrinters,
  },
  list_materials: {
    title: 'List materials',
    description: 'The workspace’s filaments and resins in use. The first of a print type is the one a request uses when it names none.',
    scope: 'read',
    input: z.object({}),
    output: z.object({ data: z.array(apiMaterialSchema) }),
    run: operations.listMaterials,
  },
} satisfies Record<string, Tool>

export type McpToolName = keyof typeof MCP_TOOLS

/** A server with the tools the token may call; a read-only token is never offered one that changes things. */
function mcpServer(context: ApiContext) {
  const server = new McpServer({
    name: 'stl-quest',
    title: 'STL Quest',
    version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'development',
  })
  for (const [name, tool] of Object.entries(MCP_TOOLS) as [McpToolName, Tool][]) {
    if (!apiScopeAllows(context.token.scope, tool.scope)) continue
    server.registerTool(
      name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        outputSchema: tool.output,
        annotations: { readOnlyHint: tool.scope === 'read', destructiveHint: false, openWorldHint: false },
      },
      async (input: object): Promise<CallToolResult> => {
        try {
          const result = await tool.run(context, input as never)
          context.service.mcpToolCalled(context.identity, name)
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result as Record<string, unknown> }
        } catch (error) {
          // The same error shape and codes as the REST endpoints, as a tool error the agent can read and act on.
          const problem = await apiProblem(error)
          return { isError: true, content: [{ type: 'text', text: await problem.text() }] }
        }
      },
    )
  }
  return server
}

/** POST /api/mcp: one stateless streamable HTTP exchange, authenticated and rate limited as every API call is. */
export const mcpEndpoint = apiRoute('POST /api/mcp', 'read', async (context, { request }) => {
  // Read as every JSON body is, so it stops at 64 KB. One message per POST keeps the rate limit counting each tool call:
  // a JSON-RPC batch would run up to 100 of them for one request.
  const message = await apiJson(request, z.unknown())
  if (Array.isArray(message))
    throw new Response(serverMessages().server.api.invalidBody('send one JSON-RPC message per request'), { status: 400 })
  const server = mcpServer(context)
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  try {
    await server.connect(transport)
    return await transport.handleRequest(request, { parsedBody: message })
  } finally {
    await server.close()
  }
})
