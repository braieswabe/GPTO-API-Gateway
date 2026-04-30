import { parseRequest, sendError, sendJson, sendNoContent } from '../src/http.js';
import { route } from '../src/routes.js';
import { loadEnv } from '../src/env.js';

loadEnv();

export default async function handler(req, res) {
  try {
    const request = await parseRequest(req);
    if (request.url.pathname.startsWith('/api/')) {
      request.url.pathname = request.url.pathname.slice(4) || '/';
    }
    if (request.method === 'OPTIONS') {
      sendNoContent(res, 204, request);
      return;
    }
    const result = await route(request);
    sendJson(res, result.status, result.body, request);
  } catch (error) {
    console.error(error);
    sendError(res, error, req);
  }
}
