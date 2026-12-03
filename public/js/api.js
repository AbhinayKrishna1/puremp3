export async function requestJSON(path, body, fetcher = globalThis.fetch) {
  const response = await fetcher(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

export async function activateLicense(key, fetcher) {
  const data = await requestJSON('/api/pro/activate', { license_key: key }, fetcher);
  if (data.ok !== true || typeof data.token !== 'string' || !Number.isFinite(data.expires_at)
      || data.expires_at * 1000 <= Date.now()) {
    throw new Error('The server returned an invalid license response.');
  }
  return data;
}

export async function verifyLicense(token, fetcher) {
  const data = await requestJSON('/api/pro/verify', { token }, fetcher);
  return data.valid === true && Number.isFinite(data.expires_at) && data.expires_at * 1000 > Date.now()
    ? data : null;
}
