import './env';

import http from 'http';
import app from './app';
import { PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient();

const PORT = Number(process.env.PORT) || 5008;
const SECONDARY_PORT = PORT === 5008 ? 5000 : 5008;

let primaryServer: http.Server | null = null;
let secondaryServer: http.Server | null = null;

function createServerListener(port: number): Promise<{ started: boolean; server: http.Server; errorCode?: string }> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(app);
    srv.once('listening', () => resolve({ started: true, server: srv }));
    srv.once('error', (err: any) => {
      if (err?.code === 'EADDRINUSE') {
        resolve({ started: false, server: srv, errorCode: 'EADDRINUSE' });
      } else {
        reject(err);
      }
    });
    srv.listen(port, '0.0.0.0');
  });
}

async function shutdown(signal: string) {
  console.log(`\n🛑 Received ${signal}, closing servers gracefully...`);
  const closes: Promise<void>[] = [];
  if (primaryServer?.listening) {
    closes.push(new Promise(res => primaryServer!.close(() => res())));
  }
  if (secondaryServer?.listening) {
    closes.push(new Promise(res => secondaryServer!.close(() => res())));
  }
  await Promise.allSettled(closes);
  await prisma.$disconnect().catch(() => {});
  process.exit(0);
}

process.once('SIGINT', () => { void shutdown('SIGINT'); });
process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
process.once('SIGUSR2', () => { void shutdown('SIGUSR2'); });

async function bootstrap() {
  try {
    const primaryRes = await createServerListener(PORT);
    if (!primaryRes.started) {
      console.error(
        `❌ Port ${PORT} is already in use (another backend instance is already running). Stop the other terminal/process or use the already-running server.`
      );
      process.exit(1);
    }

    primaryServer = primaryRes.server;
    console.log(`🚀 Primary server running on port ${PORT}`);
    primaryServer.on('error', (err: any) => {
      console.error(`❌ Primary server runtime error on port ${PORT}:`, err);
    });

    // Dual-port listener: also listen on secondary port (5000/5008) for backward compatibility
    if (SECONDARY_PORT !== PORT) {
      try {
        const secRes = await createServerListener(SECONDARY_PORT);
        if (secRes.started) {
          secondaryServer = secRes.server;
          console.log(`⚡ Secondary compatibility listener running on port ${SECONDARY_PORT}`);
        } else {
          console.log(`ℹ️ Secondary port ${SECONDARY_PORT} already in use, primary port ${PORT} active.`);
        }
      } catch (secErr: any) {
        console.warn(`⚠️ Could not bind secondary port ${SECONDARY_PORT}:`, secErr?.message || secErr);
      }
    }

    // Test DB Connection
    try {
      await prisma.$connect();
      console.log('✅ Database connected successfully');
    } catch (dbError) {
      console.error('⚠️ Database connection warning:', dbError);
    }
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
}

bootstrap();
