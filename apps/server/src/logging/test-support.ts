import { configureLogger } from './logger.js';

// Tests that cause failures on purpose make the server log them. Those lines are held back so they do not bury
// real output, and a test process that fails prints them, so no diagnostic is lost when something is wrong.
const held: string[] = [];

export function holdLogs(): void {
  configureLogger('warn', (line) => { held.push(line); });
}

holdLogs();
process.on('exit', (code) => { if (code !== 0 && held.length > 0) process.stderr.write(held.join('')); });
