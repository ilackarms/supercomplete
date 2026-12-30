/** Reads the settings from the environment. */
export function loadConfig(env = process.env) {
  return {
    port: wholeNumber(env, "PORT", 8080),
    maxBytes: wholeNumber(env, "MAX_BYTES", 65536),
  };
}

function wholeNumber(env, name, fallback) {
  const text = env[name];
  if (text === undefined || text === "") return fallback;
  if (!/^\d+$/.test(text)) throw new Error(`${name} must be a whole number. It is "${text}".`);
  return Number(text);
}
