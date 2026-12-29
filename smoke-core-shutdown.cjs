'use strict';

const fs = require('node:fs');

function childHasExited(child) {
  return !child || child.exitCode !== null || child.signalCode !== null;
}

function waitForChildExit(child, childError) {
  if (childHasExited(child) || childError) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      child.removeListener?.('exit', settle);
      child.removeListener?.('error', settle);
      resolve();
    };

    child.once('exit', settle);
    child.once('error', settle);
    if (childHasExited(child)) settle();
  });
}

async function cleanupSmoke({ child, childError, sockets, userData }) {
  for (const socket of sockets || []) {
    try {
      socket?.close?.();
    } catch {
      // Closing one debugging socket must not prevent the child cleanup.
    }
  }

  const childExit = waitForChildExit(child, childError);
  if (child && !childHasExited(child) && !childError) {
    try {
      child.kill();
    } catch {
      // The process may have exited between the state check and kill().
    }
  }
  await childExit;

  if (userData) {
    await fs.promises.rm(userData, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}

module.exports = { childHasExited, cleanupSmoke, waitForChildExit };
