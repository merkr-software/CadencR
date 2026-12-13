import { setupServer } from "msw/node";
import * as msw from "msw";
import { apiFallback, registerMswServer } from "./api-network";

export { API_BASE_URL, assertNoApiFallbacks } from "./api-network";

// Handlers installed with server.use() take precedence over this fallback.
export const server = setupServer(apiFallback(msw));
registerMswServer(server);
