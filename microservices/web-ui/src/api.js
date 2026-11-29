// Small HTTP client used by the gateway to talk to the backend services.
const SERVICES = {
  auth: process.env.AUTH_SERVICE_URL || 'http://localhost:4001',
  catalog: process.env.CATALOG_SERVICE_URL || 'http://localhost:4002',
  loans: process.env.LOAN_SERVICE_URL || 'http://localhost:4003',
};

class ServiceUnavailable extends Error {
  constructor(service) { super(`${service} service is unavailable`); this.service = service; }
}

/**
 * Call a service. Returns { status, data }. Throws ServiceUnavailable when the
 * service cannot be reached (network error / timeout) so pages can degrade gracefully.
 */
async function call(service, path, { method = 'GET', body, token } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  let res;
  try {
    res = await fetch(SERVICES[service] + path, {
      method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000),
    });
  } catch (_) {
    throw new ServiceUnavailable(service);
  }
  if (res.status >= 502 && res.status <= 504) throw new ServiceUnavailable(service);
  let data = {};
  try { data = await res.json(); } catch (_) { /* empty body */ }
  return { status: res.status, data };
}

module.exports = { call, SERVICES, ServiceUnavailable };
