#!/usr/bin/env node
import './core/bootstrap.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerIncidentTools } from './tools/incident.js';
import { registerReportTool } from './tools/report.js';
import { registerBitbucketTools } from './tools/bitbucket.js';
import { registerSplunkTools } from './tools/splunk.js';
import { registerCurlTool } from './tools/curl.js';

const server = new McpServer({
  name: 'incops-mcp',
  version: '0.1.0',
});

registerIncidentTools(server);
registerReportTool(server);
registerBitbucketTools(server);
registerSplunkTools(server);
registerCurlTool(server);

const transport = new StdioServerTransport();
await server.connect(transport);
