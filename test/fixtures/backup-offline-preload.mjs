import net from "node:net";
globalThis.fetch = net.Socket.prototype.connect = () => process.exit(97);
