import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { APP_OPTIONS, configureApp } from './app.setup';
import { JsonLogger, log } from './common/logger';
import { ConfigError, loadConfig } from './config/config';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      // Plain text on purpose: this is read by a person in `rexo logs api`.
      process.stderr.write(`${err.message}\n`);
      process.exit(78);
    }
    throw err;
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), {
    ...APP_OPTIONS,
    logger: new JsonLogger(),
  });
  configureApp(app, config);
  await app.listen(config.port, '0.0.0.0');
  log('info', 'Rexo API is listening.', { port: config.port, version: config.version, hostname: config.hostname });
}

main().catch((err: unknown) => {
  const error = err instanceof Error ? err : new Error(String(err));
  process.stderr.write(`Rexo API could not start: ${error.message}\n`);
  process.exit(1);
});
