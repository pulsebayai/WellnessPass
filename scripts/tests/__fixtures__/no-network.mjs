// Test preload (node --import): records and blocks every outbound network attempt, so a test can prove that a
// script refused before touching the network. Each attempt appends one line to $NO_NETWORK_MARKER and throws.
import fs from 'node:fs';
import net from 'node:net';

const marker = process.env.NO_NETWORK_MARKER;
const record = (what) => {
  if (marker) fs.appendFileSync(marker, `${what}\n`);
};

globalThis.fetch = async (input) => {
  record(`fetch ${typeof input === 'string' ? input : (input?.url ?? String(input))}`);
  throw new Error('no-network.mjs: network blocked in this test');
};

net.Socket.prototype.connect = function () {
  record('socket.connect');
  this.destroy(new Error('no-network.mjs: network blocked in this test'));
  return this;
};
