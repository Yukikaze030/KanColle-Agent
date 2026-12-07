#!/usr/bin/env node
// Node 22 flags node:sqlite as experimental on import; that notice would end up in every query's
// output, so drop it before loading anything that imports node:sqlite.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const message = typeof warning === "string" ? warning : warning.message;
  if (/SQLite/i.test(message)) return;
  (emitWarning as (...args: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

const { main } = await import("./main.js");
process.exitCode = await main(process.argv.slice(2));

export {};
