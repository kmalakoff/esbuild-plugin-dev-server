import type { Plugin, PluginBuild } from 'esbuild';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'http';
import { createServer as createHttpsServer } from 'https';
import staticHandler from 'serve-handler';
import type { Options } from '../types.ts';
import client from './client.ts';
import editorMiddleware from './editor-middleware.ts';
import socketServer from './socket-server.ts';

export default (options: Options = {}): Plugin => {
  const port = options.port || process.env.PORT || 3000;
  const publicFolder = options.public || './public';

  return {
    name: 'dev-server',
    async setup(build: PluginBuild): Promise<void> {
      // augment build options
      build.initialOptions.banner = build.initialOptions.banner || {};
      build.initialOptions.banner.js = `${build.initialOptions.banner.js || ''};${client()}`;

      const handler = (req: IncomingMessage, res: ServerResponse) => {
        editorMiddleware(req, res, () => {
          staticHandler(req, res, {
            public: publicFolder,
            rewrites: [{ source: '**', destination: '/index.html' }],
          });
        });
      };
      // invalid https options throw here, so setup fails instead of serving plain HTTP
      const server = options.https ? createHttpsServer(options.https, handler) : createHttpServer(handler);

      build.onEnd(socketServer(server));
      if (options.beforeListen) options.beforeListen(server);
      await server.listen(port);
      if (options.afterListen) options.afterListen(server);
    },
  };
};
