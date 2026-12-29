import type { Server } from 'http';
import type { Server as HttpsServer, ServerOptions as HttpsServerOptions } from 'https';

export type ServerFn = (server: Server | HttpsServer) => void;

export interface Options {
  port?: number;
  public?: string;
  https?: HttpsServerOptions;
  beforeListen?: ServerFn;
  afterListen?: ServerFn;
}
