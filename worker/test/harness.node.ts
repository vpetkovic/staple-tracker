import { NodeSqlite } from "../src/adapters/node-sqlite.js";

export const db = new NodeSqlite(":memory:");
