import { importDeployment } from "./operator/import.js";
import { repo, backup, restore } from "./operator/index.js";
import { type ServerConfig, StartupError } from "./config.js";

export type OperatorCommand = (config: ServerConfig, args: string[]) => void | Promise<void>;

/** An operator command owns its database and lock lifetime. Only the server runs the scheduler. */
const commands = new Map<string, OperatorCommand>([
  ["import", importDeployment],
  ["repo", repo],
  ["backup", backup],
  ["restore", restore],
]);

export async function runCommand(config: ServerConfig, args: string[]): Promise<void> {
  const command = commands.get(args[0]!);
  if (!command) throw new StartupError("Unknown operator command. Run without arguments to start the sync service.");
  await command(config, args.slice(1));
}
