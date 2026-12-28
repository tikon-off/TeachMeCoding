import { parsePreviewOrigin } from '@remind-me-how-to-code/contracts';

// The server never listens beyond this address; there is no network mode.
export const listenHost = '127.0.0.1';

export function serverConfig(environment: NodeJS.ProcessEnv = process.env) {
  const value = environment.PORT ?? '4310';
  const port = Number(value);
  if (!/^[1-9]\d*$/.test(value) || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  const webPort = environment.RMHTC_WEB_PORT;
  if (webPort !== undefined && (!/^[1-9]\d*$/.test(webPort) || Number(webPort) > 65535)) throw new Error('RMHTC_WEB_PORT must be an integer between 1 and 65535.');
  const previewOrigin = parsePreviewOrigin(environment.RMHTC_PREVIEW_ORIGIN);
  return { port, development: environment.NODE_ENV === 'development', ...(webPort === undefined ? {} : { webPort: Number(webPort) }), ...(previewOrigin === undefined ? {} : { previewOrigin }) };
}
