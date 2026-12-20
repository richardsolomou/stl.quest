import { createFileRoute } from '@tanstack/react-router'
import { apiHandlers } from '../../server/apiV1'
import { mcpEndpoint } from '../../server/mcp'

// Stateless streamable HTTP: every message is a POST. There is no event stream to open with GET and no session to end
// with DELETE, so both answer 405 as the MCP transport allows.
export const Route = createFileRoute('/api/mcp')({
  server: { handlers: apiHandlers({ POST: mcpEndpoint }) },
})
