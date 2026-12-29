import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { useRedisIoAdapter } from '@/database/redis-io.adapter';

// Точка входа. Аналог в Express:
//   const app = express(); app.use(express.json()); app.listen(3000);
async function bootstrap() {
  // rawBody: the signature of a Stripe webhook is checked against the body EXACTLY as it arrived,
  // so Nest keeps the original bytes in request.rawBody next to the parsed JSON.
  const app = await NestFactory.create(AppModule, { rawBody: true });
  configureApp(app); // prefix, versioning, validation: shared with the e2e tests
  await useRedisIoAdapter(app); // sockets of every copy of the app reach each other (lesson 24)

  // При остановке (Ctrl+C, docker stop) Nest корректно закроет соединения с БД.
  app.enableShutdownHooks();

  // OpenAPI docs: built AFTER the prefix and versioning, so the paths include /api/v1.
  // UI at /api/docs, raw spec at /api/docs-json. Real requests against the real database!
  // Not in production (lesson 27): the route is never registered, so /api/docs answers 404.
  const isDev = app.get(ConfigService).getOrThrow<string>('app.nodeEnv') !== 'production';
  if (isDev) {
    const docsConfig = new DocumentBuilder()
      .setTitle('Carambol API')
      .setDescription('Admin panel API for billiard clubs')
      .setVersion('1')
      .addBearerAuth()
      .build();
    SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, docsConfig), {
      swaggerOptions: { persistAuthorization: true }, // keep the token after a page reload
    });
  }
  const port = app.get(ConfigService).getOrThrow<number>('app.port');
  await app.listen(port);
  Logger.log(`API is running on http://localhost:${port}/api`, 'Bootstrap');
}

void bootstrap();
