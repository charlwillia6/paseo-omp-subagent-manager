import { register } from "node:module";

// Test-environment only: the installed @getpaseo/plugin dist calls z.json()
// (zod v4-only) while local node_modules has zod 3.25. The daemon supplies
// its own zod v4 at runtime. Redirect @getpaseo/plugin to a stub that
// implements the three define* helpers the server imports, so handler
// logic can be tested without the real plugin runtime.
register("./loader.mjs", import.meta.url);
