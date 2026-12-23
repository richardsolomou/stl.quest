import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { apiScopeAllows, type ApiTokenScope } from '../core/apiTokens'
import { apiJson, apiProblem, apiRoute, type ApiContext } from './api'
import * as operations from './apiOperations'
import { serverMessages } from './locale'
import { withServerSpan } from './optionalTelemetry'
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

type Tool<Input extends z.ZodObject = z.ZodObject, Output extends z.ZodObject = z.ZodObject> = {
  title: string
  description: string
  scope: ApiTokenScope
  input: Input
  output: Output
  run: (context: ApiContext, input: z.output<Input>) => Promise<z.output<Output>>
}

/** A tool whose `run` takes what its `input` schema parses and answers what its `output` schema describes. */
export function mcpTool<Input extends z.ZodObject, Output extends z.ZodObject>(tool: Tool<Input, Output>) {
  return tool
}

const requestIdSchema = z.string().min(1).max(100).describe('A request’s `id`, as `list_requests` shows it.')

/** The tools, by the name an agent calls them by. */
export const MCP_TOOLS = {
  list_requests: mcpTool({
    title: 'List requests',
    description:
      'The workspace’s print requests, newest first, a page at a time; `total` counts every match. Filter by a board stage, or list archived requests instead.',
    scope: 'read',
    input: apiRequestListQuerySchema.extend({ archived: z.boolean().default(false).describe('List only archived requests.') }),
    output: apiRequestPageSchema,
    run: operations.listRequests,
  }),
  get_request: mcpTool({
    title: 'Read a request',
    description: 'One request, with its copies in every board stage, its printer, its material, and its estimate.',
    scope: 'read',
    input: z.object({ id: requestIdSchema }),
    output: apiRequestSchema,
    run: (context, { id }) => operations.getRequest(context, id),
  }),
  create_request: mcpTool({
    title: 'Create a request from a link',
    description: 'Adds a request to the queue from a link to the model, for a workspace member or for a contact without an account.',
    scope: 'write',
    input: apiLinkRequestInputSchema,
    output: apiRequestSchema,
    run: operations.createLinkedRequest,
  }),
  move_copies: mcpTool({
    title: 'Move copies',
    description: 'Moves some of a request’s copies from one board stage to another, as dragging them on the board does.',
    scope: 'write',
    input: apiCopyMoveInputSchema.extend({ id: requestIdSchema }),
    output: apiRequestSchema,
    run: (context, { id, ...move }) => operations.moveCopies(context, id, move),
  }),
  quote_request: mcpTool({
    title: 'Price a request',
    description:
      'What a request costs to make and its suggested price with the workspace’s pricing, for one copy and for every copy. Changes nothing.',
    scope: 'read',
    input: apiRequestQuoteInputSchema,
    output: apiQuoteSchema,
    run: (context, { requestId }) => operations.quoteRequest(context, requestId),
  }),
  list_printers: mcpTool({
    title: 'List printers',
    description: 'The workspace’s printers in use, with their print type and build volume.',
    scope: 'read',
    input: z.object({}),
    output: z.object({ data: z.array(apiPrinterSchema) }),
    run: operations.listPrinters,
  }),
  list_materials: mcpTool({
    title: 'List materials',
    description: 'The workspace’s filaments and resins in use. The first of a print type is the one a request uses when it names none.',
    scope: 'read',
    input: z.object({}),
    output: z.object({ data: z.array(apiMaterialSchema) }),
    run: operations.listMaterials,
  }),
}

/** A 4xx answer tells the agent what to change, so it is no fault of the tool. */
const toolFailure = (error: unknown): { outcome: 'refused' | 'error'; expected: boolean } =>
  error instanceof Response && error.status < 500 ? { outcome: 'refused', expected: true } : { outcome: 'error', expected: false }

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
      async (input: z.output<typeof tool.input>): Promise<CallToolResult> => {
        const startedAt = performance.now()
        const called = (outcome: 'success' | 'refused' | 'error') =>
          context.service.mcpToolCalled(context.identity, name, { outcome, durationMs: performance.now() - startedAt })
        try {
          const result = await withServerSpan('mcp.tool', () => tool.run(context, input), {
            attributes: { tool: name },
            failure: toolFailure,
          })
          called('success')
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
        } catch (error) {
          called(toolFailure(error).outcome)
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
