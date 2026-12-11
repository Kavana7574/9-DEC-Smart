import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { apiRouter } from './server/api.ts';
import { checkpointDatabase } from './server/db.ts';
import { attachRealtimeServer } from './server/realtime.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  attachRealtimeServer(httpServer);
  const PORT = Number(process.env.PORT) || 3000;

  // Mount API router
  app.use('/api', apiRouter);

  // Serve face-api neural network weight files reliably in dev & production
  app.use('/models', express.static(path.join(__dirname, 'public', 'models'), { maxAge: '7d' }));
  app.use('/models', (_req, res) => {
    res.status(404).json({ error: 'Face model asset not found.' });
  });

  let viteInstance: any = null;
  let frontendReady: Promise<void>;

  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.join(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(__dirname, 'dist', 'index.html'));
    });
    frontendReady = Promise.resolve();
  } else {
    // Initialize Vite middleware asynchronously while port 3000 binds immediately
    frontendReady = (async () => {
      const { createServer: createViteServer } = await import('vite');
      viteInstance = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
          watch: process.env.DISABLE_HMR === 'true' ? null : {},
        },
        appType: 'spa',
      });
    })();

    // Ensure requests arriving during initial Vite setup wait cleanly instead of 404ing
    app.use(async (req, res, next) => {
      try {
        await frontendReady;
        if (viteInstance) {
          return viteInstance.middlewares(req, res, next);
        }
        next();
      } catch (err) {
        next(err);
      }
    });
  }

  httpServer.on('error', (err: any) => {
    console.error('SMARTLAB server error:', err);
    process.exit(1);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`SMARTLAB server running on http://0.0.0.0:${PORT}`);
  });

  await frontendReady;

  const gracefulShutdown = async () => {
    try {
      checkpointDatabase();
      if (viteInstance) {
        await viteInstance.close();
      }
    } catch {}
    httpServer.closeAllConnections?.();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 300).unref();
  };

  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

export default startServer;
