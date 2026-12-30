export function register({ serve, PluginError }) {
  serve({
    async "event.deliver"({ event }, { config, signal }) {
      const token = process.env[config.token];
      const address = process.env[config.url];
      if (!token || !address) throw new PluginError("auth", "Set both webhook variables.");
      const url = URL.parse(address);
      const local = url?.protocol === "http:" && url.hostname === "127.0.0.1";
      if (!url || url.username || url.password || (!local && url.protocol !== "https:"))
        throw new PluginError("invalid_params", "Use HTTPS or a local receiver on 127.0.0.1.");

      try {
        const response = await fetch(url, {
          method: "POST", signal, redirect: "error",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + token,
            "Idempotency-Key": event.key,
          },
          body: JSON.stringify(event),
        });
        await response.body?.cancel();
        if (response.ok) return null;
      } catch {
        // URLs, headers and response text can contain secrets.
      }
      throw new PluginError("unavailable", "Webhook did not acknowledge delivery.");
    },
  });
}
