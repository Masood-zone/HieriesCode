export function dbPool(config) {
  const idleTimeoutMs = 30000;
  const connectTimeoutMs = 2000;
  return { url: config.dbUrl, idleTimeoutMs, connectTimeoutMs };
}
