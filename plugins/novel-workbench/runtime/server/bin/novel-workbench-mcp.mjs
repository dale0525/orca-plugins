#!/usr/bin/env node
// Workspace-relative launcher for Orca's contributes.mcpServers. Orca starts a
// command MCP server with the agent's workspace as cwd, so this path is stable
// while a plugin-relative `mcp/server.mjs` would not be.
import '../../../mcp/server.mjs'
