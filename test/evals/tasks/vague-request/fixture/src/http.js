export function httpClient(config) {
  const timeoutMs = 5000;
  return { baseUrl: config.apiUrl, timeoutMs, retries: config.retries };
}
