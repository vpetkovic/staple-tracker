export function register({ serve }) {
  serve({
    async "command.run"(_command, { call }) {
      const { items } = await call("task.list", { categories: ["done"], limit: 20 });
      const bullets = items.map(task => "- " + task.title).join("\n");
      return { output: "Release notes\n" + (bullets || "- Nothing finished yet") };
    },
  });
}
