# MCP server examples

HieriesChat reads MCP servers from `.mcp.json` in a project and from `~/.hierieschat/mcp.json` for you.
You can also add them in **Settings → MCP servers**.

`mcp.example.json` is a starting point: a filesystem server limited to the folder you give it
(here `.`, the project). Copy it to `.mcp.json` and change the last argument to the folder you want
the server to read and write. It is not enabled by default.
