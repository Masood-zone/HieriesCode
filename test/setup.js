// Loaded before every test file: the bundled MCP server must never start npx during tests.
process.env.HIERIES_BUNDLED_MCP = '0';
