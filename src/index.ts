import { Elysia } from 'elysia';
import { swagger } from '@elysiajs/swagger';
import { cors } from '@elysiajs/cors';
import { authRoutes } from './modules/auth/routes';
import { fileRoutes } from './modules/files/routes';
import { uploadRoutes } from './modules/uploads/routes';
import { userRoutes } from './modules/users/routes';

if (!process.env.TG_API_ID || !process.env.TG_API_HASH) {
  console.error('CRITICAL ERROR: TG_API_ID or TG_API_HASH is missing from the .env file.');
  process.exit(1); // Kill the server immediately
}

const corsOrigins = process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(',').map((s) => s.trim())
  : ['http://localhost:5173', 'http://localhost:3000'];

const app = new Elysia()
  .use(
    cors({
      origin: corsOrigins,
      credentials: true,
    }),
  )
  .use(
    swagger({
      path: '/swagger',
      documentation: {
        info: {
          title: 'Sanchay API',
          description: 'Cloud Storage using Telegram',
          version: '1.0.0',
        },
        components: {
          securitySchemes: {
            bearerAuth: {
              type: 'http',
              scheme: 'bearer',
              bearerFormat: 'JWT',
            },
          },
        },
        security: [{ bearerAuth: [] }],
      },
    }),
  )
  .use(authRoutes)
  .use(fileRoutes)
  .use(uploadRoutes)
  .use(userRoutes)
  .get('/api/ping', () => {
    return { status: 'ok', timestamp: new Date().toISOString() };
  })

  .listen(process.env.PORT || 8080);

console.log(`Sanchay backend is running at http://${app.server?.hostname}:${app.server?.port}`);
